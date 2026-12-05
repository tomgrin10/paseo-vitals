import assert from "node:assert/strict";
import test from "node:test";

import { PULSE_HISTORY, PULSE_IDLE_MS, PULSE_INTERVAL_MS, createPulse } from "../server/pulse.ts";
import { treeOf } from "../server/collect.ts";

function fakeClock() {
  let now = 1_000_000;
  let fn: (() => void) | null = null;
  return {
    clock: { now: () => now, setInterval: (f: () => void) => { fn = f; return 1; }, clearInterval: () => { fn = null; } },
    advance: async (ms: number) => { now += ms; fn?.(); await new Promise((resolve) => setImmediate(resolve)); },
    active: () => fn !== null,
  };
}

function fakeSource() {
  let ticks = 0;
  const calls = { cpu: 0, memory: 0, disk: 0 };
  return {
    calls,
    source: {
      async cpu() { calls.cpu += 1; ticks += 100; return { totalTicks: ticks, idleTicks: ticks * 0.75 }; },
      async memory() { calls.memory += 1; return { totalBytes: 100, usedBytes: 40, availableBytes: 60, freeBytes: 50, cacheBytes: 10, anonymousBytes: 30, swapTotalBytes: 10, swapUsedBytes: 5 }; },
      async disk() { calls.disk += 1; return { path: "/", totalBytes: 100, usedBytes: 50, availableBytes: 50, usedPercent: 50 }; },
    },
  };
}

test("the pulse sampler starts on the first read and nothing runs before it", async () => {
  const time = fakeClock();
  const { source, calls } = fakeSource();
  const pulse = createPulse(source, time.clock);
  assert.equal(time.active(), false);
  assert.equal(calls.cpu, 0);
  const first = await pulse.read();
  assert.equal(time.active(), true);
  assert.equal(first.cpuPercent, null, "one CPU sample is a baseline, not a reading");
  await time.advance(PULSE_INTERVAL_MS);
  const second = await pulse.read();
  assert.equal(second.cpuPercent, 25);
  assert.equal(second.history.length, 2);
  assert.equal(second.history[1]!.memoryPercent, 40);
  assert.equal(second.history[1]!.swapPercent, 50);
});

test("the pulse and history preserve kernel pressure through warning-to-normal transitions", async () => {
  const time = fakeClock();
  const { source } = fakeSource();
  let pressureLevel = 2;
  const pulse = createPulse({ ...source, memory: async () => ({ ...await source.memory(), pressureLevel }) }, time.clock);
  const warning = await pulse.read();
  assert.equal(warning.memory.pressureLevel, 2);
  assert.equal(warning.history[0]!.pressureLevel, 2);
  pressureLevel = 1;
  await time.advance(PULSE_INTERVAL_MS);
  const normal = await pulse.read();
  assert.equal(normal.memory.pressureLevel, 1);
  assert.deepEqual(normal.history.map(sample => sample.pressureLevel), [2, 1]);
  pulse.stop();
});

test("history is capped and disk is read at most every 30 seconds", async () => {
  const time = fakeClock();
  const { source, calls } = fakeSource();
  const pulse = createPulse(source, time.clock);
  await pulse.read();
  for (let i = 0; i < PULSE_HISTORY + 10; i += 1) {
    await time.advance(PULSE_INTERVAL_MS);
    if (i % 6 === 0) await pulse.read();
  }
  const out = await pulse.read();
  assert.equal(out.history.length, PULSE_HISTORY);
  assert.ok(calls.disk <= Math.ceil(((PULSE_HISTORY + 11) * PULSE_INTERVAL_MS) / 30_000) + 1);
});

test("the sampler stops and forgets a minute after the last read", async () => {
  const time = fakeClock();
  const { source, calls } = fakeSource();
  const pulse = createPulse(source, time.clock);
  await pulse.read();
  await time.advance(PULSE_IDLE_MS + 1);
  assert.equal(time.active(), false);
  const before = calls.cpu;
  await time.advance(PULSE_INTERVAL_MS);
  assert.equal(calls.cpu, before);
  const again = await pulse.read();
  assert.equal(again.history.length, 1);
  pulse.stop();
  assert.equal(time.active(), false);
});

test("an agent's processes come back as a tree, biggest branches first, capped", () => {
  const rows = [
    { pid: 10, ppid: 1, name: "claude", rssBytes: 500, cpuPercent: 3 },
    { pid: 11, ppid: 10, name: "node", rssBytes: 100, cpuPercent: 1 },
    { pid: 12, ppid: 10, name: "bash", rssBytes: 300, cpuPercent: 0 },
    { pid: 13, ppid: 12, name: "npm", rssBytes: 50, cpuPercent: null },
    { pid: 20, ppid: 2, name: "mcp", rssBytes: 900, cpuPercent: 0 },
  ];
  const { processes, hiddenCount } = treeOf(rows);
  assert.deepEqual(processes.map((p) => [p.name, p.depth]), [["mcp", 0], ["claude", 0], ["bash", 1], ["npm", 2], ["node", 1]]);
  assert.equal(hiddenCount, 0);
  const capped = treeOf(rows, 2);
  assert.equal(capped.processes.length, 2);
  assert.equal(capped.hiddenCount, 3);
});

test("a subscriber gets a reading now and one per sample, and keeps the sampler alive", async () => {
  const time = fakeClock();
  const { source } = fakeSource();
  const pulse = createPulse(source, time.clock);
  const seen: number[] = [];
  const release = pulse.watch((next) => seen.push(next.history.length));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(time.active(), true, "subscribing starts the sampler");
  assert.deepEqual(seen, [1], "a reading at once");
  await time.advance(PULSE_INTERVAL_MS);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, [1, 2], "one push per sample");
  for (let i = 0; i < 20; i += 1) await time.advance(PULSE_INTERVAL_MS);
  assert.equal(time.active(), true, "no idle stop while subscribed, however long");
  release();
  assert.equal(time.active(), false, "the last release stops it at once");
  assert.equal(pulse.watching, 0);
});

test("releasing the stream leaves a recent RPC reader its minute", async () => {
  const time = fakeClock();
  const { source } = fakeSource();
  const pulse = createPulse(source, time.clock);
  const release = pulse.watch(() => undefined);
  await pulse.read();
  release();
  assert.equal(time.active(), true, "an RPC read a moment ago still wants samples");
  await time.advance(PULSE_IDLE_MS + PULSE_INTERVAL_MS);
  assert.equal(time.active(), false, "then it idles out as before");
});
