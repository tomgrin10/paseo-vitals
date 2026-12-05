/**
 * attention-works-without-follow-up: RAM or disk at 95% goes to Follow-up's Needs you, and only when Follow-up takes it
 * does the composer pill leave it there. Follow-up missing, too old for the RPC, or slow: the pill is exactly as before.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { pillPressure, vitalsAttentionItems } from "../shared/attention.ts";
import { pressureLabel, pressureOf } from "../shared/pressure.ts";
import { createPulse, PULSE_IDLE_MS, PULSE_INTERVAL_MS } from "../server/pulse.ts";
import { vitalsAttention, ATTENTION_TTL_MS } from "../server/follow-up.ts";
import { pluginCaller, type CallPlugin, type InvokePluginRpc } from "../server/call-plugin/index.ts";

const GB = 1024 ** 3;
const reading = (ramPercent: number, diskPercent: number, swap = 0) => ({
  memory: { totalBytes: 100 * GB, usedBytes: ramPercent * GB, availableBytes: (100 - ramPercent) * GB, swapTotalBytes: swap ? 10 * GB : 0, swapUsedBytes: swap * GB / 10 },
  disk: { path: "/", totalBytes: 100 * GB, usedBytes: diskPercent * GB, availableBytes: (100 - diskPercent) * GB, usedPercent: diskPercent },
});

type Kind = "present" | "absent" | "too-old" | "slow";
function followUp(kind: Kind, sent: Array<{ items: Array<{ key: string; title: string }> }>): CallPlugin {
  const invoke: InvokePluginRpc = async (plugin, method, input) => {
    sent.push(input as never);
    if (kind === "absent") throw new Error(`Plugin is not available: ${plugin}`);
    if (kind === "too-old") throw new Error(`Plugin ${plugin} does not contribute RPC ${method}`);
    if (kind === "slow") return new Promise((resolve) => setTimeout(() => resolve({ accepted: 0 }), 300));
    return { accepted: (input as { items: unknown[] }).items.length, expiresAt: "2026-01-01T00:02:00Z" };
  };
  const call = pluginCaller(invoke, { absentTtlMs: 0 });
  return (id, m, input) => call(id, m, input, { timeoutMs: 20 });
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

test("only RAM or disk at 95% is an item; running low (90%) stays on Vitals' own surfaces", () => {
  assert.deepEqual(vitalsAttentionItems(reading(92, 91)), []);
  assert.deepEqual(vitalsAttentionItems(reading(96, 97)).map((i) => [i.key, i.title]), [["ram", "RAM is almost out"], ["disk", "Disk is almost full"]]);
  assert.deepEqual(vitalsAttentionItems(reading(97, 98)), vitalsAttentionItems(reading(96, 97)), "a wobble changes nothing to send");
  assert.equal(vitalsAttentionItems(reading(96, 50))[0]!.severity, "critical");
});

test("pill and sidebar badge: without Follow-up the pressure is unchanged; taken resources leave it, swap goes with RAM", () => {
  const p = pressureOf(reading(96, 97, 96));
  assert.deepEqual(pillPressure(p, new Set()), p);
  assert.equal(pillPressure(p, new Set(["ram", "disk"])).level, "ok", "no pill");
  const onlyRam = pillPressure(p, new Set(["ram"]));
  assert.equal(pressureLabel(onlyRam), "Disk 97%");
});

test("with Follow-up: the item is sent, taken, carried on the reading; it clears when RAM recovers", async () => {
  const sent: Array<{ items: Array<{ key: string; title: string }> }> = [];
  let taken = 0;
  const a = vitalsAttention(() => { taken += 1; }, followUp("present", sent));
  a.observe(reading(50, 50));
  await settle();
  assert.equal(sent.length, 0, "a fine machine never connects");
  a.observe(reading(96, 50));
  await settle();
  assert.deepEqual(sent.at(-1)!.items.map((i) => i.key), ["ram"]);
  assert.deepEqual(a.inbox(), ["ram"]);
  assert.ok(taken > 0, "the pill is told at once");
  a.observe(reading(96, 50));
  await settle();
  assert.equal(sent.length, 1, "an unchanged reading sends nothing");
  a.observe(reading(80, 50));
  await settle();
  assert.deepEqual(sent.at(-1)!.items, []);
  assert.deepEqual(a.inbox(), []);
  a.stop();
});

for (const kind of ["absent", "too-old", "slow"] as const) {
  test(`Follow-up ${kind}: nothing is taken, so the pill shows RAM as before`, async () => {
    const sent: Array<{ items: Array<{ key: string; title: string }> }> = [];
    const a = vitalsAttention(() => {}, followUp(kind, sent));
    a.observe(reading(96, 50));
    await settle();
    assert.equal(sent.length, 1);
    assert.deepEqual(a.inbox(), []);
    assert.equal(pressureLabel(pillPressure(pressureOf(reading(96, 50)), new Set(a.inbox()))), "RAM 96%");
    a.stop();
  });
}

test("the pulse carries the inbox and calls the hooks; stopping sampling holds the reporter", async () => {
  let now = 1_000_000;
  let fn: (() => void) | null = null;
  const clock = { now: () => now, setInterval: (f: () => void) => { fn = f; return 1; }, clearInterval: () => { fn = null; } };
  const source = {
    async cpu() { return { totalTicks: 100, idleTicks: 50 }; },
    async memory() { return { totalBytes: 100, usedBytes: 97, availableBytes: 3, freeBytes: 1, cacheBytes: 1, anonymousBytes: 90, swapTotalBytes: 0, swapUsedBytes: 0 }; },
    async disk() { return { path: "/", totalBytes: 100, usedBytes: 50, availableBytes: 50, usedPercent: 50 }; },
  };
  const seen: number[] = [];
  let stopped = 0;
  const pulse = createPulse(source, clock, { observe: (p) => seen.push(p.memory.usedBytes), stopped: () => { stopped += 1; }, inbox: () => ["ram"] });
  const first = await pulse.read();
  assert.deepEqual(first.inbox, ["ram"]);
  assert.deepEqual(seen, [97]);
  now += PULSE_IDLE_MS + PULSE_INTERVAL_MS;
  (fn as (() => void) | null)?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopped, 1, "nobody looking: the reporter stops resending");
});

test("the TTL is short, so a row outlives what Vitals knows by two minutes at most", () => {
  assert.equal(ATTENTION_TTL_MS, 120_000);
});
