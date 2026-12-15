import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCascade, type Config } from "../src/index.js";
import { removedIds, snapshotSource } from "../src/run/retain.js";
import { baseConfig, FAKE_RESTIC, FakeState, repo } from "./helpers/fake.js";

let fake: FakeState;
beforeEach(async () => {
  fake = await FakeState.create();
  fake.writeRepo("/r/k", "pw-k");
});
afterEach(async () => {
  await fake.remove();
});

/** A snapshot of the fake: `n` orders them in time, the id says what it is. */
const snap = (id: string, n: number, paths: string[], tags?: string[]) => ({
  id: id.padEnd(64, "0"),
  short_id: id.slice(0, 8),
  time: new Date(Date.UTC(2026, 0, 1, n)).toISOString(),
  hostname: "fake",
  paths,
  ...(tags === undefined ? {} : { tags }),
});

async function retain() {
  const config: Config = baseConfig({ c: { schedule: [], onBusy: "skip", steps: [{ type: "retain", repo: "k" }] } });
  config.repos.k = repo("/r/k", { retention: { last: 1 } });
  const logs: string[] = [];
  const result = await runCascade(config, "c", {
    restic: FAKE_RESTIC,
    env: fake.env(),
    onEvent: (e) => e.kind === "log" && logs.push(`${e.stream}: ${e.line}`),
  });
  const left = fake.readSnapshots("/r/k").map((s) => String(s.id).replace(/0+$/, ""));
  return { result, logs, left };
}

describe("retain", () => {
  it("keeps by source for tagged snapshots, whatever their paths, and by host and paths for the others", async () => {
    fake.writeSnapshots("/r/k", [
      // a source that changed its paths (another database added): still one history
      snap("a1", 1, ["/db/app.sql"], ["source:db", "type:postgres"]),
      snap("a2", 2, ["/var/lib/rescade/staging/k/db"], ["source:db", "type:postgres", "weekly"]),
      snap("b1", 3, ["/home"], ["source:home", "type:files"]),
      snap("b2", 4, ["/home"], ["source:home", "type:files"]),
      // from before the tags: /etc on its own, /home next to the tagged snapshots of the same paths
      snap("c1", 5, ["/etc"]),
      snap("c2", 6, ["/etc"], ["auto"]),
      snap("d1", 0, ["/home"]),
    ]);
    const { result, logs, left } = await retain();
    expect(result.status).toBe("success");
    expect(left.sort()).toEqual(["a2", "b2", "c2"]);
    const forget = fake.calls().filter((c) => c.cmd === "forget").map((c) => c.args.join(" "));
    expect(forget).toEqual([
      "--tag source:db --group-by host --keep-last 1",
      "--tag source:home --group-by host --keep-last 1",
      "--dry-run --json --keep-last 1",
      `-- ${"d1".padEnd(64, "0")} ${"c1".padEnd(64, "0")}`,
    ]);
    expect(logs).toContain("info: 3 snapshots without a source tag: applying the policy grouped by host and paths");
    expect(logs).toContain("info: removing 2 of them");
  });

  it("does not ask about untagged snapshots when there are none, and has nothing to do in an empty repo", async () => {
    fake.writeSnapshots("/r/k", [snap("a1", 1, ["/x"], ["source:s"]), snap("a2", 2, ["/x"], ["source:s"])]);
    expect((await retain()).left).toEqual(["a2"]);
    expect(fake.calls().filter((c) => c.cmd === "forget")).toHaveLength(1);

    fake.writeSnapshots("/r/k", []);
    const empty = await retain();
    expect(empty.result.status).toBe("success");
    expect(fake.calls().filter((c) => c.cmd === "forget")).toHaveLength(1);
  });

  it("fails when forget fails", async () => {
    fake.writeSnapshots("/r/k", [snap("a1", 1, ["/x"], ["source:s"])]);
    const config: Config = baseConfig({ c: { schedule: [], onBusy: "skip", steps: [{ type: "retain", repo: "k" }] } });
    config.repos.k = repo("/r/k", { retention: { last: 1 } });
    const result = await runCascade(config, "c", { restic: FAKE_RESTIC, env: fake.env({ FAKE_RESTIC_EXIT_FORGET: "11" }) });
    expect(result.steps[0]).toMatchObject({ status: "failed", reason: "restic forget failed (exit code 11): Fatal: fake failure in forget" });
  });

  it("reads tags and the dry run's answer", () => {
    expect(snapshotSource(["auto", "source:db", "type:postgres"])).toBe("db");
    expect(snapshotSource(["auto"])).toBeUndefined();
    expect(snapshotSource(null)).toBeUndefined();
    expect(removedIds('[{"keep":[{"id":"a"}],"remove":null},{"keep":[],"remove":[{"id":"b"},{"id":"c"}]}]')).toEqual(["b", "c"]);
    expect(removedIds("null")).toEqual([]);
  });
});
