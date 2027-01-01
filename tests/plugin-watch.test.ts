import assert from "node:assert/strict";
import test from "node:test";

import { createPluginWatch, STOPPED_AFTER_MS, type ListedPlugin, type PluginWatchPort, type SeenPlugins } from "../server/plugin-watch.ts";
import { stoppedHeadline, stoppedLabel, stoppedNotice } from "../shared/stopped.ts";

const plugin = (id: string, status = "running", extra: Partial<ListedPlugin> = {}): ListedPlugin => ({ id, name: `Name ${id}`, enabled: true, status, ...extra });

function world(plugins: ListedPlugin[], saved: SeenPlugins = {}) {
  const w = {
    at: 1_000_000, plugins, saved, lists: 0, told: [] as string[][], changes: 0, listError: null as Error | null, logs: null as Array<{ message: string }> | null,
    timers: new Set<{ at: number; run: () => void }>(), change: () => {}, released: false,
    reload: async (id: string): Promise<ListedPlugin> => { w.set(id, "running"); return plugin(id); },
    set(id: string, status: string, extra: Partial<ListedPlugin> = {}) { w.plugins = w.plugins.map((p) => (p.id === id ? { ...p, status, ...extra } : p)); },
    async pass(ms: number) {
      const end = w.at + ms;
      for (;;) {
        const next = [...w.timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        w.at = next.at; w.timers.delete(next); next.run();
        await watch.refreshed();
      }
      w.at = end;
    },
  };
  const port: PluginWatchPort = {
    list: async () => { w.lists += 1; if (w.listError) throw w.listError; return w.plugins; },
    logs: async (id) => w.logs ?? [{ message: `first ${id}` }, { message: `last ${id}\n\n` }, { message: "[paseo] Plugin ready" }],
    reload: (id) => w.reload(id),
    observe: (run) => { w.change = run; return () => { w.released = true; }; },
    tell: async (stopped) => { w.told.push(stopped.map((p) => p.id)); },
    load: async () => structuredClone(w.saved),
    save: async (seen) => { w.saved = structuredClone(seen); },
    changed: () => { w.changes += 1; },
    now: () => w.at,
    setTimer: (run, ms) => { const t = { at: w.at + ms, run }; w.timers.add(t); return { cancel: () => w.timers.delete(t) }; },
  };
  const inner = createPluginWatch(port);
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const watch = Object.assign(inner, { refreshed: flush });
  return { w, watch, changed: async () => { w.change(); await flush(); } };
}

test("plugin-stopped-no-polling: a healthy Paseo costs one list read, one per change, and no timer", async () => {
  const { w, watch, changed } = world([plugin("a"), plugin("b")]);
  await watch.ready;
  assert.equal(w.lists, 1);
  assert.equal(w.timers.size, 0);
  await w.pass(24 * 3_600_000);
  assert.equal(w.lists, 1);
  await changed();
  assert.equal(w.lists, 2);
  assert.equal(w.timers.size, 0);
});

test("reported after five minutes, once, and no timer is left", async () => {
  const { w, watch, changed } = world([plugin("a")]);
  await watch.ready;
  w.set("a", "failed"); await changed();
  await w.pass(STOPPED_AFTER_MS - 1);
  assert.deepEqual(watch.stopped(), []);
  assert.deepEqual(w.told, []);
  assert.equal(w.timers.size, 1);
  await w.pass(1);
  assert.deepEqual(watch.stopped().map((p) => p.id), ["a"]);
  assert.deepEqual(w.told, [["a"]]);
  assert.equal(w.changes, 1);
  assert.equal(w.timers.size, 0);
  await changed(); await w.pass(3_600_000);
  assert.equal(w.told.length, 1);
});

test("silent while Paseo may still be trying: nothing at four minutes, said at five", async () => {
  const { w, watch } = world([plugin("a", "failed")]);
  await watch.ready;
  await w.pass(4 * 60_000);
  assert.deepEqual(w.told, []);
  assert.deepEqual(watch.stopped(), []);
  await w.pass(60_000);
  assert.deepEqual(w.told, [["a"]]);
});

test("back within five minutes: nothing is said, and the next failure starts a new count", async () => {
  const { w, watch, changed } = world([plugin("a", "failed")]);
  await watch.ready;
  await w.pass(STOPPED_AFTER_MS - 1);
  w.set("a", "running"); await changed();
  assert.equal(w.timers.size, 0);
  w.set("a", "failed"); await changed();
  await w.pass(STOPPED_AFTER_MS - 1);
  assert.deepEqual(w.told, []);
  await w.pass(1);
  assert.deepEqual(w.told, [["a"]]);
});

test("recovered, disabled and removed plugins leave the row", async () => {
  const { w, watch, changed } = world(["a", "b", "c"].map((id) => plugin(id, "failed")));
  await watch.ready; await w.pass(STOPPED_AFTER_MS);
  assert.equal(watch.stopped().length, 3);
  w.set("a", "running"); await changed();
  assert.deepEqual(watch.stopped().map((p) => p.id), ["b", "c"]);
  w.set("b", "disabled", { enabled: false }); await changed();
  w.plugins = w.plugins.filter((p) => p.id !== "c"); await changed();
  assert.deepEqual(watch.stopped(), []);
  assert.deepEqual(w.saved, {});
});

test("plugins that die together share one notification", async () => {
  const { w, watch, changed } = world(["a", "b", "c"].map((id) => plugin(id)));
  await watch.ready;
  for (const id of ["a", "b", "c"]) { w.set(id, "failed"); await changed(); w.at += 900; }
  await w.pass(STOPPED_AFTER_MS);
  assert.deepEqual(w.told, [["a", "b", "c"]]);
});

test("a restart of Vitals keeps since and doesn't tell twice", async () => {
  const first = world([plugin("a", "failed"), plugin("b")]);
  await first.watch.ready; await first.w.pass(STOPPED_AFTER_MS);
  const since = first.watch.stopped()[0]!.since;
  first.watch.stop();
  assert.equal(first.w.released, true);
  const second = world([plugin("a", "failed"), plugin("b")], first.w.saved);
  second.w.at = first.w.at + 60_000;
  await second.watch.ready;
  assert.deepEqual(second.watch.stopped(), [{ id: "a", name: "Name a", since }]);
  assert.deepEqual(second.w.told, []);
  assert.equal(second.w.timers.size, 0);
});

test("a restart inside the five minutes still tells, on time", async () => {
  const at = 1_000_000;
  const { w, watch } = world([plugin("a", "failed")], { a: { since: at - STOPPED_AFTER_MS + 10_000, told: false } });
  await watch.ready;
  await w.pass(10_000);
  assert.deepEqual(w.told, [["a"]]);
});

test("an unreadable list keeps what was reported and is retried with growing waits", async () => {
  const { w, watch, changed } = world([plugin("a", "failed")]);
  await watch.ready; await w.pass(STOPPED_AFTER_MS);
  w.listError = new Error("offline"); w.lists = 0; await changed();
  assert.equal(watch.stopped().length, 1);
  await w.pass(3_600_000);
  assert.ok(w.lists < 20, `${w.lists} reads in an hour`);
  w.listError = null; w.set("a", "running"); await w.pass(300_000);
  assert.deepEqual(watch.stopped(), []);
  assert.equal(w.timers.size, 0);
});

test("reload: clears on success, gives the reason on failure, refuses a plugin that isn't stopped", async () => {
  const { w, watch } = world([plugin("a", "failed"), plugin("b")]);
  await watch.ready; await w.pass(STOPPED_AFTER_MS);
  assert.equal((await watch.reload("b")).ok, false);
  const works = w.reload;
  w.reload = async () => { throw new Error("entry failed"); };
  assert.deepEqual(await watch.reload("a"), { ok: false, error: "entry failed" });
  // Paseo's own wrapping says nothing to the reader.
  w.reload = async () => { throw new Error("Request failed: the file is locked"); };
  assert.deepEqual(await watch.reload("a"), { ok: false, error: "the file is locked" });
  w.reload = async (id) => plugin(id, "failed", { error: "exited" });
  assert.deepEqual(await watch.reload("a"), { ok: false, error: "exited" });
  assert.equal(watch.stopped().length, 1);
  assert.equal(w.told.length, 1);
  w.reload = works;
  assert.deepEqual(await watch.reload("a"), { ok: true, error: null });
  assert.deepEqual(watch.stopped(), []);
});

test("details give the plugin's own last log line, not Paseo's", async () => {
  const { w, watch, changed } = world([plugin("a", "failed")]);
  await watch.ready; await w.pass(STOPPED_AFTER_MS);
  assert.equal((await watch.details())[0]!.log, "last a");
  // Only Paseo's own lines: its reason says more.
  w.logs = [{ message: "[paseo] Loading plugin" }, { message: "[paseo] Plugin ready" }];
  w.set("a", "failed", { error: "Plugin process exited: a" }); await changed();
  assert.equal((await watch.details())[0]!.log, "Plugin process exited: a");
});

test("the notice: one plugin by name, several by count, never a log line", () => {
  const p = (name: string) => ({ id: name, name, since: 5 });
  assert.equal(stoppedNotice([]), null);
  assert.equal(stoppedNotice([p("Team Notes")])!.title, "Team Notes stopped");
  const many = stoppedNotice(["A", "B", "C", "D"].map(p))!;
  assert.equal(many.title, "4 plugins stopped");
  assert.match(many.body, /^A, B, C and 1 more\./);
});

test("a tap leads to the stopped plugins, with params of its own per stop", () => {
  const open = (since: number) => stoppedNotice([{ id: "a", name: "A", since }])!.open;
  assert.deepEqual(open(5), { type: "screen", screenId: "dashboard", params: { section: "stopped-plugins", at: "5" } });
  assert.notDeepEqual(open(5), open(6));
});

test("the sidebar chip: one name when there's room, otherwise and from two on the count", () => {
  const one = [{ name: "Team Notes" }];
  assert.equal(stoppedLabel(one, null, 320), "Team Notes stopped");
  assert.equal(stoppedLabel(one, null, 240), "1 plugin stopped");
  assert.equal(stoppedLabel(one, null, null), "1 plugin stopped");
  assert.equal(stoppedLabel([{ name: "A Plugin With Quite A Long Name" }], null, 320), "1 plugin stopped");
  assert.equal(stoppedLabel([...one, { name: "B" }], null, 900), "2 plugins stopped");
  assert.equal(stoppedLabel(one, "RAM 95%", 320), "RAM 95% · 1 stopped");
  assert.equal(stoppedLabel(one, "RAM 95%", 400), "RAM 95% · 1 plugin stopped");
});

test("the page's first sentence", () => {
  assert.equal(stoppedHeadline(0, "Running fine"), "Running fine");
  assert.equal(stoppedHeadline(0, null), null);
  assert.equal(stoppedHeadline(1, null), "A plugin stopped");
  assert.equal(stoppedHeadline(3, null), "3 plugins stopped");
  assert.equal(stoppedHeadline(1, "RAM is running low"), "RAM is running low, and a plugin stopped");
  assert.equal(stoppedHeadline(2, "RAM is running low"), "RAM is running low, and 2 plugins stopped");
});

test("a list read in the middle of a reload that fails keeps the stop: same time, no second notification", async () => {
  const { w, watch, changed } = world([plugin("a", "failed")]);
  await watch.ready; await w.pass(STOPPED_AFTER_MS);
  const before = watch.stopped();
  for (const passing of ["starting", "running"]) {
    w.reload = async (id) => {
      w.set(id, passing); await changed();
      assert.deepEqual(watch.stopped(), before, `shown while it reloads (${passing})`);
      w.set(id, "failed"); await changed();
      throw new Error("entry failed");
    };
    assert.deepEqual(await watch.reload("a"), { ok: false, error: "entry failed" });
    assert.deepEqual(watch.stopped(), before);
  }
  await w.pass(STOPPED_AFTER_MS * 3);
  assert.deepEqual(w.told, [["a"]]);
});

test("a reload Paseo calls a success, of a plugin that is gone again at once, is a failure", async () => {
  const { w, watch } = world([plugin("a", "failed")]);
  await watch.ready; await w.pass(STOPPED_AFTER_MS);
  const before = watch.stopped();
  w.reload = async (id) => plugin(id);
  assert.equal((await watch.reload("a")).ok, false);
  assert.deepEqual(watch.stopped(), before);
  assert.equal(w.told.length, 1);
});

test("a successful reload clears the row even when the list can't be read right after", async () => {
  const { w, watch } = world([plugin("a", "failed")]);
  await watch.ready; await w.pass(STOPPED_AFTER_MS);
  w.reload = async (id) => { w.listError = new Error("offline"); return plugin(id); };
  assert.deepEqual(await watch.reload("a"), { ok: true, error: null });
  assert.deepEqual(watch.stopped(), []);
});

test("a reload from outside that fails restarts the five minutes at most", async () => {
  const { w, watch, changed } = world([plugin("a", "failed")]);
  await watch.ready; await w.pass(STOPPED_AFTER_MS);
  w.set("a", "running"); await changed(); w.set("a", "failed"); await changed();
  assert.deepEqual(watch.stopped(), []);
  await w.pass(STOPPED_AFTER_MS);
  assert.equal(watch.stopped().length, 1);
  assert.equal(w.told.length, 2);
});
