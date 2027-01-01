import assert from "node:assert/strict";
import test from "node:test";

import { handleStopped, watchPlugins } from "../server/stopped-plugins.ts";
import { createPulse } from "../server/pulse.ts";

const gone = { id: "team-notes", name: "Team Notes", since: 5 };
function handlers(watch: Parameters<typeof handleStopped>[1]) {
  const map = new Map<string, (input: unknown, context: unknown) => Promise<unknown>>();
  handleStopped({ handle: (contract: { name: string }, run: never) => map.set(contract.name, run) } as never, watch);
  return (name: string, input: unknown, permissions?: string[]) => map.get(name)!(input, permissions ? { account: { permissions } } : {});
}

test("only a caller who may manage this Paseo sees log lines or reloads", async () => {
  const reloaded: string[] = [];
  const call = handlers({ stopped: () => [gone], details: async () => [{ ...gone, log: "boom" }], reload: async (id) => { reloaded.push(id); return { ok: true, error: null }; } });
  for (const permissions of [undefined, [], ["daemon.read", "workspace.read"]]) {
    assert.deepEqual(await call("vitals.stopped", {}, permissions), { canReload: false, plugins: [{ ...gone, log: null }] });
    assert.equal((await call("vitals.reload-plugin", { id: gone.id }, permissions) as { ok: boolean }).ok, false);
  }
  assert.deepEqual(reloaded, []);
  assert.deepEqual(await call("vitals.stopped", {}, ["daemon.manage"]), { canReload: true, plugins: [{ ...gone, log: "boom" }] });
  assert.deepEqual(await call("vitals.reload-plugin", { id: gone.id }, ["daemon.manage"]), { ok: true, error: null });
  assert.deepEqual(reloaded, [gone.id]);
});

test("a Paseo before 0.23 gets no watcher, and the reads still answer", async () => {
  assert.equal(watchPlugins({} as never, () => {}), null);
  assert.equal(watchPlugins({ notifications: {} } as never, () => {}), null);
  assert.deepEqual(await handlers(null)("vitals.stopped", {}, ["daemon.manage"]), { canReload: true, plugins: [] });
});

test("a reading names stopped plugins, and says nothing about them when there are none", async () => {
  const memory = { totalBytes: 8, usedBytes: 4, availableBytes: 4, freeBytes: 4, cacheBytes: 0, anonymousBytes: 0, swapTotalBytes: 0, swapUsedBytes: 0 };
  const disk = { path: "/", totalBytes: 10, usedBytes: 5, availableBytes: 5, usedPercent: 50 };
  let now: typeof gone[] = [];
  const pulse = createPulse({ cpu: async () => ({ totalTicks: 1, idleTicks: 1 }), memory: async () => memory, disk: async () => disk } as never, { now: () => 1, setInterval: () => 1, clearInterval() {} }, { stoppedPlugins: () => now });
  assert.equal("stopped" in await pulse.read(), false);
  now = [gone];
  assert.deepEqual((await pulse.read()).stopped, [gone]);
  pulse.stop();
});
