import { mdiContentSave, mdiDeleteOutline, mdiFileDocumentOutline, mdiPencilOutline, mdiPlus, mdiUndo } from "@mdi/js";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useLocation, useSearch } from "wouter";
import { checkConfig, useConfigChange, useConfigFile, useConfigFiles, useConfigSchema, useConfigTexts, type ConfigAction } from "../queries.js";
import type { ConfigChange, ConfigDiagnostic, ReloadResult } from "../types.js";
import { Button } from "../components/Button.js";
import { ErrorBox } from "../components/ErrorBox.js";
import { Icon } from "../components/Icon.js";
import { Loading } from "../components/Loading.js";
import { YamlEditor, type Jump } from "../components/YamlEditor.js";
import { mergeNames, namesIn } from "../yamlSchema.js";

/** A file as opened in the editor: its text there and what is on disk (`saved`, `version`). */
interface Draft {
  version: string;
  saved: string;
  text: string;
  /** Changes when the file is loaded from disk again, which makes the editor anew. */
  key: number;
}

type Drafts = Record<string, Draft>;

// unsaved changes outlive a visit to another page of the app; closing the tab asks first
let keptDrafts: Drafts = {};
let draftKeys = 0;

/** The daemon checks the unsaved changes this long after the typing stops. */
const CHECK_DELAY_MS = 600;

/** What the daemon found last, by a check of the unsaved changes or by the reload after a save. */
interface Problems {
  source: "check" | "save";
  ok: boolean;
  diagnostics: ConfigDiagnostic[];
}

const isDirty = (d: Draft | undefined) => d !== undefined && d.text !== d.saved;

/** Asks before the tab is closed or reloaded with unsaved changes. */
function useLeaveWarning(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [on]);
}

/**
 * The config files of the daemon: a list on the left (add, rename, delete), the selected file in a YAML editor on the
 * right. Every change is written at once and followed by a reload of the config on the daemon. While typing, the
 * schema marks what does not fit and the daemon checks the unsaved changes after a pause; problems show below the
 * editor and as markers in the text.
 */
export function ConfigPage() {
  const [, navigate] = useLocation();
  const files = useConfigFiles();
  const wanted = new URLSearchParams(useSearch()).get("file") ?? undefined;
  const list = files.data?.files ?? [];
  const selected = wanted ?? list[0]?.name;
  const file = useConfigFile(files.data ? selected : undefined);
  const change = useConfigChange();
  const [drafts, setDrafts] = useState<Drafts>(keptDrafts);
  const schema = useConfigSchema().data;
  const [saved, setSaved] = useState<ReloadResult>();
  const [problems, setProblems] = useState<Problems>();
  const [jump, setJump] = useState<Jump & { file: string }>();
  const [naming, setNaming] = useState<{ from?: string } | null>(null);

  useEffect(() => {
    keptDrafts = drafts;
  }, [drafts]);
  useLeaveWarning(Object.values(drafts).some(isDirty));

  // a file without unsaved changes shows what is on disk
  useEffect(() => {
    const disk = file.data;
    if (!disk) return;
    setDrafts((all) => {
      const d = all[disk.name];
      if (d && (isDirty(d) || d.version === disk.version)) return all;
      return { ...all, [disk.name]: { version: disk.version, saved: disk.content, text: disk.content, key: ++draftKeys } };
    });
  }, [file.data]);

  // the daemon checks all unsaved changes together: an edit may need one in another file
  const unsaved = useMemo(
    () => JSON.stringify(Object.fromEntries(Object.entries(drafts).flatMap(([name, d]) => (isDirty(d) ? [[name, d.text]] : [])))),
    [drafts],
  );
  const latestUnsaved = useRef(unsaved);
  latestUnsaved.current = unsaved;
  const listed = files.data !== undefined;
  useEffect(() => {
    if (!listed) return;
    const ac = new AbortController();
    const t = setTimeout(() => {
      checkConfig(JSON.parse(unsaved) as Record<string, string>, ac.signal).then(
        (r) => {
          if (latestUnsaved.current === unsaved) setProblems({ source: "check", ...r });
        },
        () => {}, // what was shown stays; the save tells for sure
      );
    }, CHECK_DELAY_MS);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [unsaved, listed]);

  // names of repos, sets and cascades in the other files, for completion; the editor adds those of its own text
  const others = list.map((f) => f.name).filter((n) => n !== selected);
  const onDisk = useConfigTexts(others);
  const otherTexts = JSON.stringify(others.map((n) => drafts[n]?.text ?? onDisk[n] ?? ""));
  const names = useMemo(() => mergeNames(...(JSON.parse(otherTexts) as string[]).map(namesIn)), [otherTexts]);

  // the same array while nothing changes: the editor moves its markers along with edits until new ones come
  const markers = useMemo(() => problems?.diagnostics.filter((d) => d.file === selected), [problems, selected]);

  const open = (name: string) => navigate(`/config?file=${encodeURIComponent(name)}`);
  const draft = selected === undefined ? undefined : drafts[selected];

  const act = (action: ConfigAction, then?: (r: ConfigChange) => void) =>
    change.mutate(action, {
      onSuccess: (r) => {
        setSaved(r.reload);
        setProblems({ source: "save", ok: r.reload.ok, diagnostics: r.reload.diagnostics });
        then?.(r);
      },
    });

  const save = () => {
    if (selected === undefined || !draft || change.isPending) return;
    const content = draft.text;
    act({ kind: "write", name: selected, content, version: draft.version }, (r) => {
      const version = r.file!.version;
      setDrafts((all) => {
        const d = all[selected];
        return d ? { ...all, [selected]: { ...d, version, saved: content } } : all;
      });
    });
  };

  /** Drops the unsaved changes and reads the file again (what came last stays until the new answer). */
  const revert = () => {
    const disk = file.data;
    if (selected === undefined || !disk) return;
    setDrafts((all) => ({ ...all, [selected]: { version: disk.version, saved: disk.content, text: disk.content, key: ++draftKeys } }));
    void file.refetch();
  };

  const remove = (name: string) => {
    const unsaved = isDirty(drafts[name]) ? " Its unsaved changes are lost too." : "";
    if (!window.confirm(`Delete ${name}? The config is reloaded without it.${unsaved}`)) return;
    act({ kind: "delete", name }, () => {
      setDrafts(({ [name]: _, ...rest }) => rest);
      if (name === selected) navigate("/config");
    });
  };

  const submitName = (to: string) => {
    if (!naming) return;
    const from = naming.from;
    if (from === undefined) {
      act({ kind: "write", name: to, content: "" }, () => {
        setNaming(null);
        open(to);
      });
    } else if (to === from) {
      setNaming(null);
    } else {
      act({ kind: "rename", name: from, to }, () => {
        setDrafts(({ [from]: moved, ...rest }) => (moved ? { ...rest, [to]: moved } : rest));
        setNaming(null);
        if (from === selected) open(to);
      });
    }
  };

  const goTo = (d: ConfigDiagnostic) => {
    if (d.file === undefined) return;
    setJump({ file: d.file, line: d.line ?? 1, col: d.col ?? 1, seq: Date.now() });
    if (d.file !== selected) open(d.file);
  };

  if (files.error) return <ErrorBox error={files.error} />;
  if (!files.data) return <Loading />;
  const directory = files.data.directory;
  const missing = selected !== undefined && !list.some((f) => f.name === selected);

  return (
    <div className="flex flex-col gap-4 md:flex-row">
      <aside className="w-full shrink-0 space-y-2 md:w-56">
        <div className="flex items-center justify-between">
          <h1 className="text-sm font-semibold">Config files</h1>
          <button
            type="button"
            className="flex rounded p-1 text-zinc-600 hover:bg-zinc-200 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800"
            title={directory ? "New file" : "The config is a single file"}
            aria-label="New file"
            disabled={!directory || change.isPending}
            onClick={() => setNaming({})}
          >
            <Icon path={mdiPlus} />
          </button>
        </div>
        <ul aria-label="Config files" className="space-y-0.5">
          {list.map((f) =>
            naming?.from === f.name ? (
              <li key={f.name}>
                <NameInput initial={f.name} label={`New name of ${f.name}`} busy={change.isPending} onSubmit={submitName} onCancel={() => setNaming(null)} />
              </li>
            ) : (
              <li key={f.name} className="group flex items-center gap-1">
                <button
                  type="button"
                  aria-current={f.name === selected ? "true" : undefined}
                  className={`flex min-w-0 flex-1 items-center gap-1.5 rounded px-2 py-1 text-left font-mono text-sm ${f.name === selected ? "bg-zinc-200 font-medium dark:bg-zinc-800" : "text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900"}`}
                  onClick={() => open(f.name)}
                >
                  <Icon path={mdiFileDocumentOutline} className="size-4 text-zinc-400" />
                  <span className="truncate">{f.name}</span>
                  {isDirty(drafts[f.name]) && (
                    <span className="ml-auto h-2 w-2 shrink-0 rounded-full bg-amber-500" role="img" aria-label="unsaved changes" title="Unsaved changes" />
                  )}
                </button>
                {directory && (
                  <>
                    <IconButton icon={mdiPencilOutline} label={`Rename ${f.name}`} disabled={change.isPending} onClick={() => setNaming({ from: f.name })} />
                    <IconButton icon={mdiDeleteOutline} label={`Delete ${f.name}`} disabled={change.isPending} onClick={() => remove(f.name)} />
                  </>
                )}
              </li>
            ),
          )}
          {naming && naming.from === undefined && (
            <li>
              <NameInput initial=".yaml" label="Name of the new file" busy={change.isPending} onSubmit={submitName} onCancel={() => setNaming(null)} />
            </li>
          )}
        </ul>
        {list.length === 0 && !naming && <p className="text-sm text-zinc-500">No config files.</p>}
        {!directory && <p className="text-xs text-zinc-500">The config is a single file: it can be edited, but not renamed or deleted.</p>}
      </aside>

      <section className="min-w-0 flex-1 space-y-3">
        {change.error && <ErrorBox error={change.error} />}
        {selected === undefined ? (
          <p className="text-sm text-zinc-500">Add a file to start.</p>
        ) : missing ? (
          <p className="text-sm text-zinc-500">No config file {selected}.</p>
        ) : file.error && !draft ? (
          <ErrorBox error={file.error} />
        ) : !draft ? (
          <Loading />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-mono text-sm font-semibold">{selected}</h2>
              {isDirty(draft) && <span className="text-xs text-amber-600 dark:text-amber-400">unsaved</span>}
              <div className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-sm text-zinc-600 hover:bg-zinc-200 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800"
                  disabled={!isDirty(draft) || change.isPending}
                  title="Drop the unsaved changes and read the file again"
                  onClick={revert}
                >
                  <Icon path={mdiUndo} />
                  Revert
                </button>
                <Button icon={mdiContentSave} disabled={!isDirty(draft) || change.isPending} title="Write the file and reload the config (Ctrl+S)" onClick={save}>
                  {change.isPending ? "Saving…" : "Save"}
                </Button>
              </div>
            </div>
            <div className="h-[65vh] overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
              <YamlEditor
                docKey={`${selected}:${draft.key}`}
                doc={draft.text}
                label={`Content of ${selected}`}
                {...(schema && { schema })}
                names={names}
                {...(markers && { diagnostics: markers })}
                {...(jump?.file === selected && { jump })}
                onChange={(text) => setDrafts((all) => (all[selected] ? { ...all, [selected]: { ...all[selected], text } } : all))}
                onSave={save}
              />
            </div>
          </>
        )}
        {saved && <SaveOutcome reload={saved} />}
        {problems && <ProblemList problems={problems} onPick={goTo} />}
      </section>
    </div>
  );
}

function SaveOutcome({ reload }: { reload: ReloadResult }) {
  const box = reload.ok
    ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
    : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200";
  return (
    <p role="status" className={`rounded border px-3 py-2 text-sm ${box}`}>
      {reload.ok ? "Config reloaded." : "The config has errors; the config loaded before stays in use."}
    </p>
  );
}

/** Problems of all files; those with a place open the file there. */
function ProblemList({ problems, onPick }: { problems: Problems; onPick: (d: ConfigDiagnostic) => void }) {
  if (problems.diagnostics.length === 0) {
    return <p className="text-sm text-zinc-500">{problems.source === "check" ? "No problems found." : "No problems."}</p>;
  }
  return (
    <div className="text-sm">
      <p className="text-zinc-500">{problems.source === "check" ? "Problems, unsaved changes included:" : "Problems:"}</p>
      <ul aria-label="Config problems" className="mt-1 space-y-0.5 font-mono text-xs">
        {problems.diagnostics.map((d, i) => {
          const where = d.file === undefined ? "" : `${d.file}${d.line === undefined ? "" : `:${d.line}:${d.col ?? 1}`}`;
          const color = d.severity === "error" ? "text-red-700 dark:text-red-400" : "text-amber-700 dark:text-amber-400";
          const text = `${d.severity}: ${d.message}`;
          return (
            <li key={i} className={color}>
              {where === "" ? (
                text
              ) : (
                <button type="button" className="text-left hover:underline" onClick={() => onPick(d)}>
                  {where}: {text}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function IconButton({ icon, label, disabled, onClick }: { icon: string; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="flex rounded p-1 text-zinc-500 opacity-60 hover:bg-zinc-200 hover:text-zinc-900 hover:opacity-100 focus:opacity-100 disabled:opacity-30 group-hover:opacity-100 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon path={icon} />
    </button>
  );
}

/** A file name typed in place: Enter takes it, Escape gives up. For a new file the cursor stands before ".yaml". */
function NameInput({
  initial,
  label,
  busy,
  onSubmit,
  onCancel,
}: {
  initial: string;
  label: string;
  busy: boolean;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    const stem = initial.replace(/\.ya?ml$/i, "").length;
    el.setSelectionRange(0, stem);
  }, [initial]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const name = value.trim();
    if (name !== "") onSubmit(name);
  };
  return (
    <form onSubmit={submit}>
      <input
        ref={input}
        aria-label={label}
        value={value}
        disabled={busy}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
        }}
        className="w-full rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-900"
      />
    </form>
  );
}
