import { indentWithTab } from "@codemirror/commands";
import { yaml } from "@codemirror/lang-yaml";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { EditorState, Prec, type Text } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { useEffect, useRef } from "react";
import type { ConfigDiagnostic } from "../types.js";

export interface Jump {
  line: number;
  col: number;
  /** Changes on every request, so the same place can be jumped to again. */
  seq: number;
}

const sizing = EditorView.theme({
  "&": { height: "100%", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
});

/** The offset of a 1-based line and column, kept inside the document. */
function offset(doc: Text, line = 1, col = 1): number {
  const l = doc.line(Math.min(Math.max(line, 1), doc.lines));
  return Math.min(l.from + Math.max(col, 1) - 1, l.to);
}

function markers(doc: Text, list: ConfigDiagnostic[]): Diagnostic[] {
  return list.map((d) => {
    const from = offset(doc, d.line, d.col);
    // to the end of the line: a column alone marks nothing visible
    return { from, to: doc.lineAt(from).to, severity: d.severity, message: d.message };
  });
}

/**
 * A CodeMirror editor for YAML. The editor is made anew when `docKey` changes (another file, or the file loaded
 * again from disk); in between it keeps its own text, undo history and cursor, and tells changes through `onChange`.
 * `diagnostics` are shown as markers in the text and the gutter; Ctrl/Cmd+S calls `onSave`.
 */
export function YamlEditor({
  docKey,
  doc,
  label,
  diagnostics,
  jump,
  onChange,
  onSave,
}: {
  docKey: string;
  doc: string;
  label: string;
  diagnostics: ConfigDiagnostic[];
  jump?: Jump;
  onChange: (text: string) => void;
  onSave: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef({ doc, onChange, onSave });
  latest.current = { doc, onChange, onSave };

  useEffect(() => {
    const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: latest.current.doc,
        extensions: [
          basicSetup,
          yaml(),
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
            if (u.docChanged) latest.current.onChange(u.state.doc.toString());
          }),
          EditorView.contentAttributes.of({ "aria-label": label }),
          sizing,
          dark ? oneDark : [],
        ],
      }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
    // the label belongs to the file, which comes with a new docKey
  }, [docKey]);

  useEffect(() => {
    const v = view.current;
    if (v) v.dispatch(setDiagnostics(v.state, markers(v.state.doc, diagnostics)));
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
