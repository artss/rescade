import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { currentCompletions, startCompletion } from "@codemirror/autocomplete";
import { forEachDiagnostic } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { App, createQueryClient } from "../src/App.js";
import { ReloadBanner } from "../src/components/Layout.js";
import { SnapshotTree } from "../src/components/SnapshotTree.js";
import { formatTime } from "../src/format.js";
import { keys } from "../src/queries.js";
import { setToken } from "../src/token.js";
import type { DaemonStatus, RunRecord, Snapshot, SnapshotDir } from "../src/types.js";

const wait = { timeout: 5000 };

function renderApp(url = "/", token: string | null = inject("token")) {
  history.replaceState(null, "", url);
  if (token !== null) setToken(token);
  return render(<App client={createQueryClient()} />);
}

/** Calls the daemon directly, as another client would. */
async function api<T>(method: "GET" | "POST", p: string): Promise<T> {
  const res = await fetch(`/api${p}`, { method, headers: { authorization: `Bearer ${inject("token")}` } });
  return (await res.json()) as T;
}

describe("signing in", () => {
  it("asks for the token and tells when the daemon rejects it", async () => {
    renderApp("/runs", null);
    expect(screen.getByRole("heading", { level: 1, name: "rescade" })).toBeDefined();
    fireEvent.change(screen.getByLabelText("API token"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("The daemon rejected the token.", {}, wait)).toBeDefined();

    fireEvent.change(screen.getByLabelText("API token"), { target: { value: inject("token") } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    // the logo in the header leads home
    fireEvent.click(await screen.findByRole("link", { name: "rescade" }, wait));
    expect(location.pathname).toBe("/");
    expect(await screen.findByRole("heading", { name: "daily" }, wait)).toBeDefined();
    expect(sessionStorage.getItem("rescade.token")).toBe(inject("token"));
    expect(localStorage.getItem("rescade.token")).toBeNull();
  });
});

describe("cascades and runs", () => {
  it("starts a cascade and follows the run to the end with its log", async () => {
    renderApp("/");
    expect(await screen.findByText("Forget old snapshots", {}, wait)).toBeDefined();
    expect(await screen.findByText("live", {}, wait)).toBeDefined();
    expect(screen.queryByRole("list", { name: "Steps of home" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Steps of home" }));
    fireEvent.click(screen.getByRole("button", { name: "Steps of daily" }));
    const home = screen.getByRole("list", { name: "Steps of home" });
    expect(within(home).getByText("Paths").nextElementSibling?.textContent).toBe("/home");
    expect(within(screen.getByRole("list", { name: "Steps of daily" })).getByText("7 daily")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Run daily" }));

    await waitFor(() => expect(location.pathname).toMatch(/^\/runs\/\d+$/), wait);
    const id = Number(location.pathname.split("/").at(-1));
    expect(await screen.findByRole("heading", { name: `Run ${id} of daily` }, wait)).toBeDefined();
    await waitFor(() => expect(within(screen.getByRole("heading", { level: 1 }).parentElement!).getByText("success")), wait);
    // the step that succeeded is folded, a click shows its log and folds it again
    const step = await screen.findByRole("button", { name: /retain a/, expanded: false }, wait);
    expect(screen.queryByTestId("log-0")).toBeNull();
    fireEvent.click(step);
    expect(step.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(screen.getByTestId("log-0").textContent).toContain("Applying Policy: keep 7 daily snapshots"), wait);
    fireEvent.click(step);
    expect(screen.queryByTestId("log-0")).toBeNull();
  });

  it("groups cascades under headings that collapse, ungrouped ones stay as they are", async () => {
    renderApp("/");
    const group = await screen.findByRole("region", { name: "regular" }, wait);
    expect(within(group).getByRole("heading", { name: "daily" })).toBeDefined();
    expect(within(group).getByRole("heading", { name: "home" })).toBeDefined();
    expect(within(group).queryByRole("heading", { name: "slow" })).toBeNull();
    const toggle = within(group).getByRole("button", { name: /regular/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("heading", { name: "daily" })).toBeNull();
    expect(screen.getByRole("heading", { name: "slow" })).toBeDefined();

    fireEvent.click(toggle);
    expect(screen.getByRole("heading", { name: "daily" })).toBeDefined();
  });

  it("remembers collapsed groups across reloads, separately for each list", async () => {
    const first = renderApp("/");
    fireEvent.click(await screen.findByRole("button", { name: /regular/ }, wait));
    expect(JSON.parse(localStorage.getItem("rescade.collapsed.cascades")!)).toEqual(["regular"]);
    first.unmount();

    const second = renderApp("/");
    const toggle = await screen.findByRole("button", { name: /regular/ }, wait);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("heading", { name: "daily" })).toBeNull();
    fireEvent.click(toggle);
    expect(localStorage.getItem("rescade.collapsed.cascades")).toBeNull();
    second.unmount();

    localStorage.setItem("rescade.collapsed.cascades", "not json");
    renderApp("/");
    expect((await screen.findByRole("button", { name: /regular/ }, wait)).getAttribute("aria-expanded")).toBe("true");
  });

  it("lists runs of a cascade and opens one", async () => {
    const run = await api<RunRecord>("POST", "/cascades/daily/run");
    renderApp("/");
    fireEvent.click(await screen.findByRole("link", { name: "daily" }, wait));
    expect(location.pathname + location.search).toBe("/runs?cascade=daily");
    const link = await screen.findByRole("link", { name: String(run.id) }, wait);
    expect((screen.getByLabelText("Cascade") as HTMLSelectElement).value).toBe("daily");
    fireEvent.click(link);
    expect(await screen.findByRole("heading", { name: `Run ${run.id} of daily` }, wait)).toBeDefined();
  });

  it("leads back from a page past the end of the history", async () => {
    await api<RunRecord>("POST", "/cascades/daily/run");
    renderApp("/runs?cascade=daily&page=99");
    expect(await screen.findByText("No runs on this page.", {}, wait)).toBeDefined();
    const pages = screen.getByRole("navigation", { name: "Pages" });
    expect(within(pages).getByText(/in all, page 99 of 1/)).toBeDefined();
    expect((within(pages).getByRole("button", { name: "Older" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(pages).getByRole("button", { name: "Newer" }));
    await waitFor(() => expect(location.pathname + location.search).toBe("/runs?cascade=daily"), wait);
    expect(await screen.findAllByRole("link", { name: /^\d+$/ }, wait)).not.toHaveLength(0);
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
  });

  it("shows the live log and who holds a repo, and cancels the run", async () => {
    const run = await api<RunRecord>("POST", "/cascades/slow/run");
    try {
      const view = renderApp("/repos");
      await waitFor(() => expect(screen.getByRole("link", { name: `run ${run.id}` })), wait);
      expect(within(screen.getByRole("region", { name: "offsite" })).getByRole("link", { name: "b" })).toBeDefined();
      view.unmount();

      const cascades = renderApp("/");
      const running = await screen.findByRole("link", { name: "Running slow" }, wait);
      expect(running.getAttribute("href")).toBe(`/runs/${run.id}`);
      expect(screen.queryByRole("button", { name: "Run slow" })).toBeNull();
      cascades.unmount();

      renderApp(`/runs/${run.id}`);
      // the running step is open with its live log
      await waitFor(() => expect(screen.getByTestId("log-0").textContent).toContain("holding"), wait);
      expect(screen.getByRole("button", { name: /1\./ }).getAttribute("aria-expanded")).toBe("true");
      // declining the confirmation leaves the run alone
      const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
      vi.stubGlobal("confirm", confirm);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(confirm).toHaveBeenCalledWith(`Cancel run ${run.id}? The current step will be stopped.`);
      expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      vi.unstubAllGlobals();
      await waitFor(() => expect(within(screen.getByRole("heading", { level: 1 }).parentElement!).getByText("cancelled")), wait);
      expect(screen.queryByRole("button", { name: /Cancel/ })).toBeNull();

      // the cancelled run is started again from its step
      await writeFile(path.join(inject("fakeDir"), "release"), "");
      fireEvent.click(screen.getByRole("button", { name: "Rerun from failed" }));
      await waitFor(() => expect(location.pathname).not.toBe(`/runs/${run.id}`), wait);
      const rerun = await api<RunRecord>("GET", location.pathname);
      expect(rerun).toMatchObject({ cascade: "slow", rerunOf: run.id, fromStep: 0 });
      expect(await screen.findByRole("heading", { name: `Run ${rerun.id} of slow` }, wait)).toBeDefined();
      expect(screen.getByRole("link", { name: `run ${run.id}` }).getAttribute("href")).toBe(`/runs/${run.id}`);
      await waitFor(() => expect(within(screen.getByRole("heading", { level: 1 }).parentElement!).getByText("success")), wait);
      expect(screen.queryByRole("button", { name: "Rerun from failed" })).toBeNull();
    } finally {
      await writeFile(path.join(inject("fakeDir"), "release"), "");
    }
  });
});

describe("cascade card after a failed run", () => {
  const release = () => path.join(inject("fakeDir"), "release");
  /** Waits until the daemon has the run finished. */
  const settled = (id: number) =>
    waitFor(async () => expect((await api<RunRecord>("GET", `/runs/${id}`)).status).not.toMatch(/^(queued|running)$/), wait);

  it("offers a rerun from the failed step and a run from the start", async () => {
    await rm(release(), { force: true });
    try {
      const first = await api<RunRecord>("POST", "/cascades/slow/run");
      await api("POST", `/runs/${first.id}/cancel`);
      await settled(first.id);

      // a run from the start is a plain new run
      const view = renderApp("/");
      expect(await screen.findByRole("button", { name: "Rerun slow from failed" }, wait)).toBeDefined();
      expect(screen.queryByRole("button", { name: "Run slow" })).toBeNull();
      expect(screen.getByRole("button", { name: "Run daily" })).toBeDefined();
      fireEvent.click(screen.getByRole("button", { name: "Run slow from start" }));
      await waitFor(() => expect(location.pathname).toMatch(/^\/runs\/\d+$/), wait);
      const second = await api<RunRecord>("GET", location.pathname);
      expect(second.id).not.toBe(first.id);
      expect(second.rerunOf).toBeUndefined();
      await api("POST", `/runs/${second.id}/cancel`);
      await settled(second.id);
      view.unmount();

      // the rerun starts again from the failed step of the last run
      renderApp("/");
      await writeFile(release(), "");
      fireEvent.click(await screen.findByRole("button", { name: "Rerun slow from failed" }, wait));
      await waitFor(() => expect(location.pathname).not.toBe("/"), wait);
      const third = await api<RunRecord>("GET", location.pathname);
      expect(third).toMatchObject({ cascade: "slow", rerunOf: second.id, fromStep: 0 });
      await settled(third.id);
      expect(await screen.findByRole("heading", { name: `Run ${third.id} of slow` }, wait)).toBeDefined();
    } finally {
      await writeFile(release(), "");
    }
  });

  it("offers a plain run after a successful one", async () => {
    renderApp("/");
    expect(await screen.findByRole("button", { name: "Run slow" }, wait)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Rerun slow from failed" })).toBeNull();
  });
});

describe("snapshots", () => {
  it("lists the snapshots of a repo, opens one as a tree and restores what is checked", async () => {
    const id = "d".repeat(64);
    const node = (p: string, type: string, size?: number) => ({
      name: p.split("/").at(-1),
      type,
      path: p,
      size,
      permissions: type === "symlink" ? "Lrwxrwxrwx" : "-rw-r--r--",
      uid: 1000,
      gid: 100,
      mtime: "2026-10-31T08:00:00Z",
    });
    const dir = path.join(inject("fakeDir"), "snapshots");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, encodeURIComponent("/r/b") + ".json"),
      JSON.stringify({
        snapshots: [{ time: "2026-11-01T10:00:00Z", paths: ["/home"], hostname: "nas", username: "root", tags: ["weekly"], id, short_id: id.slice(0, 8) }],
        nodes: {
          [id]: [
            node("/home", "dir"),
            node("/home/u", "dir"),
            node("/home/u/notes.txt", "file", 2048),
            node("/home/u/link", "symlink"),
            node("/home/v", "dir"),
          ],
        },
      }),
    );

    renderApp("/repos");
    fireEvent.click(await screen.findByRole("link", { name: "b" }, wait));
    expect(location.pathname).toBe("/repos/b");
    expect(await screen.findByText("weekly", {}, wait)).toBeDefined();
    expect(screen.getByText("Chunker polynomial")).toBeDefined();
    fireEvent.click(screen.getByRole("link", { name: "dddddddd" }));

    // folded at first; a directory is listed when opened
    const tree = await screen.findByRole("tree", { name: "Files" }, wait);
    const home = await within(tree).findByRole("treeitem", { name: "home" }, wait);
    expect(home.getAttribute("aria-expanded")).toBe("false");
    expect(within(tree).queryByRole("treeitem", { name: "u" })).toBeNull();
    fireEvent.click(home);
    fireEvent.click(await within(tree).findByRole("treeitem", { name: "u" }, wait));
    const notes = await within(tree).findByRole("treeitem", { name: "notes.txt" }, wait);
    expect(within(notes).getByText("2.0 KiB")).toBeDefined();
    expect(within(notes).getByText("1000:100")).toBeDefined();
    expect(within(notes).getByText("-rw-r--r--")).toBeDefined();
    expect(within(notes).getByText(formatTime(Date.parse("2026-10-31T08:00:00Z")))).toBeDefined();
    expect(within(within(tree).getByRole("treeitem", { name: "link" })).getByRole("img", { name: "symlink" })).toBeDefined();
    expect(within(notes).queryByRole("img", { name: "symlink" })).toBeNull();
    expect(screen.getByRole("link", { name: "b" }).getAttribute("href")).toBe("/repos/b");

    // nothing is checked, so there is nothing to restore
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    const checkbox = (p: string) => screen.getByRole("checkbox", { name: `Restore ${p}` });
    const box = (p: string) => checkbox(p).getAttribute("aria-checked");
    expect(box("/home/u")).toBe("false");
    fireEvent.click(checkbox("/home/u"));
    expect(box("/home/u/notes.txt")).toBe("true");
    expect(box("/home")).toBe("mixed");
    // checking a box does not open or close the directory
    expect(within(tree).getByRole("treeitem", { name: "u" }).getAttribute("aria-expanded")).toBe("true");
    const target = path.join(inject("fakeDir"), "restore", "dddddddd");
    expect(screen.getByText(target)).toBeDefined();
    expect(screen.getByText("1 path")).toBeDefined();

    // unchecking a file of the checked directory leaves the rest of it
    fireEvent.click(checkbox("/home/u/notes.txt"));
    expect(box("/home/u")).toBe("mixed");
    expect(box("/home/u/link")).toBe("true");
    fireEvent.click(checkbox("/home/v"));
    expect(screen.getByText("2 paths")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(location.pathname).toMatch(/^\/runs\/\d+$/), wait);
    const run = await api<RunRecord>("GET", location.pathname);
    expect(run.restore).toMatchObject({ repo: "b", snapshot: id, paths: ["/home/u/link", "/home/v"], target });
  });

  it("links the snapshot of a backup step to the snapshot", async () => {
    const run = await api<RunRecord>("POST", "/cascades/home/run");
    renderApp(`/runs/${run.id}`);
    fireEvent.click(await screen.findByRole("button", { name: /backup/, expanded: false }, { timeout: 5000 }));
    const link = await screen.findByRole("link", { name: /^[0-9a-f]{8}$/ }, { timeout: 5000 });
    fireEvent.click(link);
    await waitFor(() => expect(location.pathname).toMatch(/^\/repos\/a\/snapshots\/[0-9a-f]{64}$/), wait);
    expect(await screen.findByText("Empty directory.", {}, wait)).toBeDefined();
    expect(screen.queryByRole("treeitem")).toBeNull();
  });

  it("does not offer to restore when the daemon has no restore directory", async () => {
    const qc = createQueryClient();
    const id = "f".repeat(64);
    const snapshot: Snapshot = { id, shortId: id.slice(0, 8), time: 0, hostname: "nas", username: "root", paths: ["/etc"], tags: [] };
    const root: SnapshotDir = { snapshot, path: "/", entries: [{ name: "etc", type: "dir", path: "/etc" }], truncated: false };
    qc.setQueryData(keys.status, { version: "0.1.0", startedAt: 0, config: { path: "/c", loadedAt: 0, editable: false } } satisfies DaemonStatus);
    qc.setQueryData(keys.snapshotDir("a", id, "/"), root);
    render(
      <QueryClientProvider client={qc}>
        <SnapshotTree repo="a" snapshot={snapshot} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("checkbox", { name: "Restore /etc" }, wait));
    expect((screen.getByRole("button", { name: "Restore" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Restore is off/)).toBeDefined();

    // while a directory is listed, a spinner stands in place of its checkbox; the daemon knows no such snapshot
    fireEvent.click(screen.getByRole("treeitem", { name: "etc" }));
    await waitFor(() => {
      expect(screen.getByRole("img", { name: "Loading /etc" })).toBeDefined();
      expect(screen.queryByRole("checkbox", { name: "Restore /etc" })).toBeNull();
    }, wait);
    expect(await screen.findByRole("button", { name: "Retry" }, wait)).toBeDefined();
    expect(screen.getByRole("checkbox", { name: "Restore /etc" })).toBeDefined();
  });

  it("says when there is no such repo", async () => {
    renderApp("/repos/nope");
    expect(await screen.findByText("No such repo.", {}, wait)).toBeDefined();
  });

  it("shows what restic said when a snapshot cannot be read", async () => {
    renderApp(`/repos/a/snapshots/${"e".repeat(64)}`);
    expect((await screen.findByRole("alert", {}, wait)).textContent).toMatch(/no matching ID found/);
  });
});

describe("daemon status", () => {
  it("reloads the config on the daemon", async () => {
    renderApp("/");
    const before = (await api<DaemonStatus>("GET", "/status")).config.lastReload?.at ?? 0;
    fireEvent.click(await screen.findByRole("button", { name: "Menu" }, wait));
    fireEvent.click(screen.getByRole("menuitem", { name: "Reload config" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(await screen.findByText("config reloaded", {}, wait)).toBeDefined();
    const after = (await api<DaemonStatus>("GET", "/status")).config.lastReload;
    expect(after).toMatchObject({ ok: true, errors: [] });
    expect(after!.at).toBeGreaterThanOrEqual(before);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps reload and sign out in the header menu, the version and GitHub in the footer", async () => {
    renderApp("/");
    const footer = await screen.findByRole("contentinfo", {}, wait);
    const version = (await api<DaemonStatus>("GET", "/status")).version;
    expect(await within(footer).findByText(`rescaded ${version}`, {}, wait)).toBeDefined();
    expect(within(footer).getByRole("link", { name: "GitHub" }).getAttribute("href")).toBe("https://github.com/artss/rescade");

    const toggle = screen.getByRole("button", { name: "Menu" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(toggle);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(await screen.findByLabelText("API token", {}, wait)).toBeDefined();
    expect(sessionStorage.getItem("rescade.token")).toBeNull();
  });

  it("warns when a config reload failed and the old config stays", () => {
    const qc = createQueryClient();
    const status: DaemonStatus = {
      version: "0.1.0",
      startedAt: 0,
      config: { path: "/etc/rescade/config", loadedAt: 0, lastReload: { at: 1, ok: false, errors: ["a.yaml:3:1: error: bad"] }, editable: false },
    };
    qc.setQueryData(keys.status, status);
    render(
      <QueryClientProvider client={qc}>
        <ReloadBanner />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("alert").textContent).toContain("stays in use (/etc/rescade/config)");
    expect(screen.getByText("a.yaml:3:1: error: bad")).toBeDefined();

    qc.setQueryData(keys.status, { ...status, config: { ...status.config, lastReload: { at: 2, ok: true, errors: [] } } });
    return waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

describe("config page", () => {
  const configDir = () => path.join(inject("fakeDir"), "config");
  /** The CodeMirror view of the file open in the editor. */
  const editor = async (name: string) => {
    const content = await screen.findByLabelText(`Content of ${name}`, {}, wait);
    return EditorView.findFromDOM(content)!;
  };
  const typeInto = (view: EditorView, text: string) =>
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
  const nameFile = (label: string, name: string) => {
    const input = screen.getByLabelText(label);
    fireEvent.change(input, { target: { value: name } });
    fireEvent.submit(input.closest("form")!);
  };
  // what a failed test leaves would break the reload of the tests after it
  afterEach(async () => {
    for (const name of await readdir(configDir())) if (name.startsWith("zz-")) await rm(path.join(configDir(), name));
    await api("POST", "/reload");
  });
  // the file buttons; rename and delete have labels
  const files = () =>
    within(screen.getByRole("list", { name: "Config files" }))
      .getAllByRole("button")
      .filter((b) => !b.hasAttribute("aria-label"))
      .map((b) => b.textContent);

  it("adds a file, saves it with errors, renames and deletes it, reloading the config each time", async () => {
    renderApp("/config");
    expect((await screen.findByRole("link", { name: "Config" }, wait)).getAttribute("aria-current")).toBe("page");
    expect((await editor("rescade.yaml")).state.doc.toString()).toContain("cascades:");

    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    nameFile("Name of the new file", "zz-scratch.yaml");
    await waitFor(() => expect(location.search).toBe("?file=zz-scratch.yaml"), wait);
    expect(await screen.findByText("Config reloaded.", {}, wait)).toBeDefined();
    const view = await editor("zz-scratch.yaml");
    expect(view.state.doc.toString()).toBe("");

    typeInto(view, "cascades:\n  zz:\n    steps:\n      - check: { repo: nope }\n");
    expect(screen.getByRole("img", { name: "unsaved changes" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("The config has errors; the config loaded before stays in use.", {}, wait)).toBeDefined();
    expect(screen.queryByRole("img", { name: "unsaved changes" })).toBeNull();
    expect(await readFile(path.join(configDir(), "zz-scratch.yaml"), "utf8")).toContain("repo: nope");
    const problem = within(screen.getByRole("list", { name: "Config problems" })).getByRole("button", { name: /^zz-scratch\.yaml:4:\d+: error: .*"nope"/ });
    fireEvent.click(problem);
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(4);
    // the old config stays in use: the cascade did not come
    expect((await api<Array<{ name: string }>>("GET", "/cascades")).map((c) => c.name)).not.toContain("zz");

    fireEvent.click(screen.getByRole("button", { name: "Rename zz-scratch.yaml" }));
    nameFile("New name of zz-scratch.yaml", "zz-renamed.yaml");
    await waitFor(() => expect(location.search).toBe("?file=zz-renamed.yaml"), wait);
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete zz-renamed.yaml" })).toBeDefined(), wait);

    // happy-dom has no confirm()
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    fireEvent.click(screen.getByRole("button", { name: "Delete zz-renamed.yaml" }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Delete zz-renamed.yaml?"));
    vi.unstubAllGlobals();
    expect(await screen.findByText("Config reloaded.", {}, wait)).toBeDefined();
    await waitFor(() => expect(files()).toEqual(["rescade.yaml"]), wait);
    expect(screen.getByRole("button", { name: "rescade.yaml" }).getAttribute("aria-current")).toBe("true");
    expect(location.search).toBe("");
  });

  it("marks what the schema finds while typing, then what the daemon finds, without writing anything", async () => {
    const file = path.join(configDir(), "zz-live.yaml");
    await writeFile(file, "# live\n");
    renderApp("/config?file=zz-live.yaml");
    const view = await editor("zz-live.yaml");
    await waitFor(() => expect(view.state.doc.toString()).toBe("# live\n"), wait);
    const markers = () => {
      const found: string[] = [];
      forEachDiagnostic(view.state, (d, from) => found.push(`${d.source}:${view.state.doc.lineAt(from).number}: ${d.message}`));
      return found;
    };
    typeInto(view, "cascades:\n  c:\n    on-busy: later\n    steps:\n      - check: { repo: nope }\n");
    // the schema knows the values of on-busy, not the repos
    await waitFor(() => expect(markers()).toEqual(["schema:3: expected one of: wait, skip"]), wait);
    // the daemon's marker takes the place of the schema's
    await waitFor(() => expect(markers()).toEqual([expect.stringMatching(/^rescaded:3: .*"wait"\|"skip"/)]), wait);
    // the schema does not know the repos, the daemon does
    act(() => {
      const line = view.state.doc.line(3);
      view.dispatch({ changes: { from: line.from, to: line.to, insert: "    on-busy: wait" } });
    });
    await waitFor(() => expect(markers()).toEqual([expect.stringMatching(/^rescaded:5: .*"nope"/)]), wait);
    const list = screen.getByRole("list", { name: "Config problems" });
    expect(within(list).getByRole("button", { name: /^zz-live\.yaml:5:\d+: error: .*"nope"/ })).toBeDefined();
    expect(screen.getByText("Problems, unsaved changes included:")).toBeDefined();
    expect(await readFile(file, "utf8")).toBe("# live\n");

    // completion of the keys a cascade can have
    act(() => {
      const insert = "  d:\n    on";
      view.dispatch({ changes: { from: view.state.doc.length, insert }, selection: { anchor: view.state.doc.length + insert.length } });
      startCompletion(view);
    });
    await waitFor(() => expect(currentCompletions(view.state).map((c) => c.label)).toContain("on-busy"), wait);

    // names of repos come from the other files too: these are in rescade.yaml
    act(() => {
      const insert = "-busy: wait\n    steps:\n      - copy: { from: ";
      view.dispatch({ changes: { from: view.state.doc.length, insert }, selection: { anchor: view.state.doc.length + insert.length } });
      startCompletion(view);
    });
    await waitFor(() => expect(currentCompletions(view.state).map((c) => c.label)).toEqual(["a", "b"]), wait);
  }, 20_000);

  it("refuses to save over a change made on disk meanwhile, and reverts to what is there", async () => {
    const file = path.join(configDir(), "zz-conflict.yaml");
    await writeFile(file, "# first\n");
    try {
      renderApp("/config?file=zz-conflict.yaml");
      const view = await editor("zz-conflict.yaml");
      await waitFor(() => expect(view.state.doc.toString()).toBe("# first\n"), wait);
      await writeFile(file, "# changed elsewhere\n");
      typeInto(view, "# mine\n");
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(await screen.findByText(/"zz-conflict.yaml" was changed by someone else/, {}, wait)).toBeDefined();
      fireEvent.click(screen.getByRole("button", { name: "Revert" }));
      await waitFor(async () => expect((await editor("zz-conflict.yaml")).state.doc.toString()).toBe("# changed elsewhere\n"), wait);
    } finally {
      await rm(file);
    }
  });
});
