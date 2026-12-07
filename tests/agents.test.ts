import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

import { observeAgents } from "../client/agents.ts";
import { pressureHeadline, pressureLabel } from "../shared/pressure.ts";
import { pillPressure } from "../shared/attention.ts";

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const agent = (id: string) => ({ id, workspaceId: "workspace-a", status: "idle" });

function fixture() {
  const calls = { lists: 0, legacy: 0, legacyClosed: 0, released: 0, removed: 0 };
  const requests: { signal: AbortSignal; resolve: (listing: unknown) => void }[] = [];
  const snapshots: ((listing: unknown) => void)[] = [];
  const client = {
    paseo: { agents: {
      subscribe() { calls.legacy++; return () => { calls.legacyClosed++; }; },
      list({ signal }: { signal: AbortSignal }) {
        calls.lists++;
        return new Promise(resolve => { requests.push({ signal, resolve }); });
      },
    } },
    addComposerPill() { return { update() {}, remove() { calls.removed++; } }; },
  };
  const directory = observeAgents(client as unknown as Parameters<typeof observeAgents>[0]);
  const complete = (index: number, ids: string[]) => requests[index]!.resolve({
    entries: ids.map(id => ({ agent: agent(id) })),
    subscription: {
      subscribe(observer: { snapshot: (listing: unknown) => void }) { snapshots.push(observer.snapshot); return () => {}; },
      async release() { calls.released++; },
    },
  });
  return { client, directory, calls, requests, snapshots, complete };
}

test("the directory is lazy, shared while needed, and releases its observation on disable", async () => {
  const f = fixture();
  assert.equal(f.calls.lists, 0);
  assert.equal(f.calls.legacy, 0);
  f.directory.setEnabled(true);
  f.directory.setEnabled(true);
  assert.equal(f.calls.lists, 1, "one observation, not one per composer");
  f.complete(0, ["idle-a", "idle-b"]);
  await flush();
  assert.equal(f.directory.current().size, 2, "idle agents outside a small first page must still receive warnings");
  f.snapshots[0]!({ entries: [{ agent: agent("idle-b") }] });
  assert.deepEqual([...f.directory.current().keys()], ["idle-b"], "a restored snapshot removes stale agents");
  f.directory.setEnabled(false);
  await flush();
  assert.equal(f.requests[0]!.signal.aborted, true);
  assert.equal(f.calls.released, 1);
  assert.equal(f.directory.current().size, 0);
  await f.directory.dispose();
});

test("a stopped bootstrap cannot repopulate a newly enabled directory", async () => {
  const f = fixture();
  f.directory.setEnabled(true);
  f.directory.setEnabled(false);
  f.directory.setEnabled(true);
  f.complete(1, ["current"]);
  await flush();
  f.complete(0, ["stale"]);
  await flush();
  assert.deepEqual([...f.directory.current().keys()], ["current"]);
  assert.equal(f.calls.released, 1, "the late observation is released too");
  await f.directory.dispose();
  await f.directory.dispose();
  assert.equal(f.calls.released, 2);
  f.directory.setEnabled(true);
  assert.equal(f.calls.lists, 2, "disposed directories never reopen");
});

test("the actual pill controller opens no agent traffic while healthy or disabled", async () => {
  const source = ts.transpileModule(readFileSync(new URL("../client/pill.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const module = { exports: {} as { contributePressurePill: Function } };
  new Function("require", "module", "exports", source)((id: string) => id === "../shared/pressure" ? { pressureLabel, pressureHeadline } : id === "../shared/attention" ? { pillPressure } : id === "./canvas" ? { phoneCanvas: () => () => null } : {}, module, module.exports);
  const f = fixture();
  let enabled = false;
  let level = "ok";
  let changed = () => {};
  let inbox: string[] | undefined;
  const live = {
    pulse: () => (inbox ? { inbox } : null),
    pressure: () => level === "ok" ? { level, items: [] } : { level, items: [{ resource: "ram", percent: 95, level }] },
    subscribe(listener: () => void) { changed = listener; return () => {}; },
  };
  const pills = module.exports.contributePressurePill(f.client, live, f.directory, () => enabled);
  level = "critical"; changed();
  assert.equal(f.calls.lists, 0, "disabled warnings do not fetch agents even under pressure");
  enabled = true; level = "ok"; changed();
  assert.equal(f.calls.lists, 0, "healthy hosts do not fetch agents");
  level = "warning"; changed();
  assert.equal(f.calls.lists, 1);
  f.complete(0, ["idle-a", "idle-b"]);
  await flush();
  enabled = false; pills.sync();
  await flush();
  assert.equal(f.calls.removed, 2, "disable removes warnings from idle composers too");
  assert.equal(f.calls.released, 1);
  level = "critical"; changed();
  assert.equal(f.calls.lists, 1);
  pills.dispose();
  // Follow-up took RAM (the reading's inbox): no pill and no agent traffic, even enabled and critical.
  const taken = module.exports.contributePressurePill(f.client, live, f.directory, () => true);
  inbox = ["ram"]; level = "critical"; changed();
  await flush();
  assert.equal(f.calls.lists, 1, "a pressure Follow-up shows in Needs you puts no pill on any composer");
  taken.dispose();
  await f.directory.dispose();
});
