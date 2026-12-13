import type { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { indentWithTab } from "@codemirror/commands";
import { yaml, yamlLanguage } from "@codemirror/lang-yaml";
import { forEachDiagnostic, lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { EditorState, Prec, type Text } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, hoverTooltip, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { useEffect, useRef } from "react";
import type { ConfigDiagnostic } from "../types.js";
import { describeAt, suggest, validate, type JsonSchema, type Names } from "../yamlSchema.js";

export interface Jump {
  line: number;
  col: number;
  /** Changes on every request, so the same place can be jumped to again. */
  seq: number;
}

/** Markers from the daemon's check, and from the schema while typing. */
const DAEMON = "rescaded";
const SCHEMA = "schema";
const SCHEMA_DELAY_MS = 250;

const look = EditorView.theme({
  "&": { height: "100%", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
  ".cm-tooltip.cm-schema-tip": { padding: "4px 8px", maxWidth: "28rem", fontSize: "12px" },
});

/** The offset of a 1-based line and column, kept inside the document. */
function offset(doc: Text, line = 1, col = 1): number {
  const l = doc.line(Math.min(Math.max(line, 1), doc.lines));
  return Math.min(l.from + Math.max(col, 1) - 1, l.to);
}

function daemonMarkers(doc: Text, list: ConfigDiagnostic[]): Diagnostic[] {
  return list.map((d) => {
    const from = offset(doc, d.line, d.col);
    // to the end of the line: a column alone marks nothing visible
    return { from, to: doc.lineAt(from).to, severity: d.severity, message: d.message, source: DAEMON };
  });
}

/**
 * Marks what the schema finds, keeping the daemon's markers (moved along with the edits since): the daemon checks
 * more, so on a line it marked the schema's own marker is left out.
 */
function lintBySchema(view: EditorView, schema: JsonSchema): void {
  const { doc } = view.state;
  const kept: Diagnostic[] = [];
  forEachDiagnostic(view.state, (d, from, to) => {
    if (d.source === DAEMON) kept.push({ ...d, from, to });
  });
  const lines = new Set(kept.map((d) => doc.lineAt(d.from).number));
  const found: Diagnostic[] = validate(doc.toString(), schema)
    .map((p) => ({ from: Math.min(p.from, doc.length), to: Math.min(p.to, doc.length), severity: "error" as const, message: p.message, source: SCHEMA }))
    .filter((d) => !lines.has(doc.lineAt(d.from).number));
  view.dispatch(setDiagnostics(view.state, [...kept, ...found]));
}

/**
 * A CodeMirror editor for YAML. The editor is made anew when `docKey` changes (another file, or the file loaded
 * again from disk); in between it keeps its own text, undo history and cursor, and tells changes through `onChange`.
 * With a `schema` it completes keys and values (names of repos, sets and cascades from the text and from `names`,
 * which are the other files'), describes keys on hover and marks what does not fit as you type.
 * `diagnostics` are the daemon's (undefined: none yet); they replace the schema's markers. Ctrl/Cmd+S calls `onSave`.
 */
export function YamlEditor({
  docKey,
  doc,
  label,
  schema,
  names,
  diagnostics,
  jump,
  onChange,
  onSave,
}: {
  docKey: string;
  doc: string;
  label: string;
  schema?: JsonSchema;
  names?: Names;
  diagnostics?: ConfigDiagnostic[];
  jump?: Jump;
  onChange: (text: string) => void;
  onSave: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef({ doc, schema, names, onChange, onSave });
  latest.current = { doc, schema, names, onChange, onSave };

  useEffect(() => {
    const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const complete = (ctx: CompletionContext): CompletionResult | null => {
      const s = latest.current.schema;
      const found = s && suggest(ctx.state.doc.toString(), ctx.pos, s, latest.current.names);
      if (!found) return null;
      return { from: found.from, options: found.options.map((o) => ({ label: o.label, apply: o.apply, type: o.type, ...(o.info !== undefined && { info: o.info }) })), validFor: /^[\w.-]*$/ };
    };
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: latest.current.doc,
        extensions: [
          basicSetup,
          yaml(),
          yamlLanguage.data.of({ autocomplete: complete }),
          hoverTooltip((view, pos) => {
            const s = latest.current.schema;
            const d = s && describeAt(view.state.doc.toString(), pos, s);
            if (!d) return null;
            return {
              pos: d.from,
              end: d.to,
              above: true,
              create: () => {
                const dom = document.createElement("div");
                dom.className = "cm-schema-tip";
                dom.textContent = d.text;
                return { dom };
              },
            };
          }),
          lintGutter(),
          Prec.high(
            keymap.of([
              {
                key: "Mod-s",
                preventDefault: true,
                run: () => {
                  latest.current.onSave();
                  return true;
                },
              },
              indentWithTab,
            ]),
          ),
          EditorView.updateListener.of((u) => {
            if (!u.docChanged) return;
            latest.current.onChange(u.state.doc.toString());
            clearTimeout(timer);
            timer = setTimeout(() => {
              const s = latest.current.schema;
              if (s) lintBySchema(u.view, s);
            }, SCHEMA_DELAY_MS);
          }),
          EditorView.contentAttributes.of({ "aria-label": label }),
          look,
          dark ? oneDark : [],
        ],
      }),
    });
    view.current = v;
    return () => {
      clearTimeout(timer);
      v.destroy();
      view.current = null;
    };
    // the label belongs to the file, which comes with a new docKey
  }, [docKey]);

  // the schema comes after the editor; what is already there is checked as soon as it is known
  useEffect(() => {
    if (view.current && schema) lintBySchema(view.current, schema);
  }, [schema, docKey]);

  useEffect(() => {
    const v = view.current;
    if (v && diagnostics) v.dispatch(setDiagnostics(v.state, daemonMarkers(v.state.doc, diagnostics)));
  }, [diagnostics, docKey]);

  useEffect(() => {
    const v = view.current;
    if (!v || !jump) return;
    const at = offset(v.state.doc, jump.line, jump.col);
    v.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
    v.focus();
  }, [jump, docKey]);

  return <div ref={host} className="h-full overflow-hidden" />;
}
