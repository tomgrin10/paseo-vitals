/**
 * The agent panel's tree reaches the client as a daemon push on a host with plugin subscriptions (Paseo 0.16+), with no
 * poll RPC, also after a plugin reload; a host without them, or one that refuses the stream, keeps the 5 s reads. Runs
 * the real server wiring (`serveAgentStream` on the real pulse sampler) and the real client feed over a fake host that
 * serves subscriptions the way Paseo does (ack, push, close on a worker restart).
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { watchAgentTree } from "../client/agent-feed.ts";
import { createAgentStreams, serveAgentStream } from "../server/agent-stream.ts";
import { createPulse } from "../server/pulse.ts";
import type { AgentTree } from "../shared/vitals.ts";

const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

const tree = (agentId: string, rssBytes: number): AgentTree => ({
  capturedAt: new Date().toISOString(), agentId, rssBytes, cpuPercent: 1, processCount: 1, shareOfUsedPercent: 1,
  processes: [{ pid: 4242, name: "node", depth: 0, rssBytes, cpuPercent: 1 }], hiddenCount: 0, warnings: [],
});

const source = {
  cpu: async () => ({ totalTicks: 100, idleTicks: 50 }),
  memory: async () => ({ totalBytes: 100, usedBytes: 50, availableBytes: 50, freeBytes: 40, cacheBytes: 10, anonymousBytes: 40, swapTotalBytes: 0, swapUsedBytes: 0 }),
  disk: async () => ({ path: "/", totalBytes: 100, usedBytes: 10, availableBytes: 90, usedPercent: 10 }),
};

function fakeHost(o: { subscriptions?: boolean; rpc: (input: { agentId: string }) => unknown }) {
  const handlers = new Map<string, (input: unknown, context: { push(event: unknown): Promise<void>; signal: AbortSignal }) => unknown>();
  const open = new Set<{ abort: AbortController; onClosed?: () => void }>();
  const rpcCalls: string[] = [];
  const server = { handle(contract: { name: string }, handler: never) { handlers.set(contract.name, handler); } };
  const client: Record<string, unknown> = {
    rpc: async (contract: { name: string }, input: { agentId: string }) => { rpcCalls.push(contract.name); return o.rpc(input); },
  };
  if (o.subscriptions !== false) client.subscribe = (contract: { name: string }, input: unknown, onEvent: (event: unknown) => void, options?: { onClosed?: () => void }) => {
    const abort = new AbortController();
    const entry = { abort, onClosed: options?.onClosed };
    const handler = handlers.get(contract.name);
    let ready: Promise<void>;
    if (handler === undefined) { ready = Promise.reject(new Error(`unknown subscription ${contract.name}`)); ready.catch(() => undefined); }
    else {
      open.add(entry);
      handler(input, { push: async (event) => { if (!abort.signal.aborted) onEvent(event); }, signal: abort.signal });
      ready = Promise.resolve();
    }
    return Object.assign(() => { open.delete(entry); abort.abort(); }, { ready });
  };
  return {
    server, client, rpcCalls,
    get open() { return open.size; },
    /** A plugin reload: every open subscription closes, and the new worker serves again. */
    restart(serve: () => void) {
      handlers.clear();
      for (const entry of [...open]) { open.delete(entry); entry.abort.abort(); entry.onClosed?.(); }
      serve();
    },
  };
}

test("agent panel: each sample is pushed with no poll RPC, also after a plugin reload", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  t.after(() => mock.timers.reset());
  let rss = 10;
  let collects = 0;
  const host = fakeHost({ rpc: ({ agentId }) => tree(agentId, rss) });
  let pulse = createPulse(source);
  const serve = () => {
    pulse = createPulse(source);
    const current = pulse;
    serveAgentStream(host.server as never, createAgentStreams((onSample) => current.watch(onSample), async (agentId) => { collects += 1; return tree(agentId, rss); }));
  };
  serve();
  const seen: number[] = [];
  const stop = watchAgentTree(host.client, "agent-a", { tree: (next) => seen.push(next.rssBytes), error: (cause) => assert.fail(String(cause)) });
  t.after(stop);
  await settle();
  assert.equal(host.open, 1, "subscribed");
  assert.ok(pulse.running, "the panel keeps the sampler running");
  const reads = host.rpcCalls.length;
  assert.ok(reads <= 1, "one read at most, before the stream is acknowledged");
  assert.equal(seen.at(-1), 10, "a tree at once");

  rss = 20;
  mock.timers.tick(5_000); // one pulse sample
  await settle();
  assert.equal(seen.at(-1), 20, "the next sample is pushed");
  for (let i = 0; i < 60; i++) { mock.timers.tick(5_000); await settle(); }
  assert.equal(host.rpcCalls.length, reads, "no poll while the stream is open");
  assert.ok(collects >= 60, "one collection per sample");

  host.restart(() => { pulse.stop(); serve(); });
  await settle();
  const afterClose = host.rpcCalls.length;
  assert.equal(afterClose, reads + 1, "one read when the stream drops");
  mock.timers.tick(1_000); // the first retry
  await settle();
  assert.equal(host.open, 1, "subscribed again to the new worker");
  rss = 30;
  mock.timers.tick(5_000);
  await settle();
  assert.equal(seen.at(-1), 30, "pushed after the reload too");
  for (let i = 0; i < 60; i++) { mock.timers.tick(5_000); await settle(); }
  assert.equal(host.rpcCalls.length, afterClose, "and still no poll");

  stop();
  await settle();
  assert.equal(host.open, 0, "closing the panel ends the subscription");
  assert.equal(pulse.running, false, "and stops the sampler");
});

test("agent panel: with no subscriptions, or a stream the host refuses, the 5 s reads still run", async (t) => {
  t.after(() => mock.timers.reset());
  for (const subscriptions of [false, true]) {
    mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    let rss = 10;
    // `true` with nothing served: a host whose worker doesn't know the stream refuses it.
    const host = fakeHost({ subscriptions, rpc: ({ agentId }) => tree(agentId, rss) });
    const seen: number[] = [];
    const stop = watchAgentTree(host.client, "agent-a", { tree: (next) => seen.push(next.rssBytes), error: () => undefined });
    await settle();
    const first = host.rpcCalls.length;
    rss = 40;
    mock.timers.tick(5_000);
    await settle();
    assert.equal(host.rpcCalls.length, first + 1, `read (subscriptions: ${subscriptions})`);
    assert.equal(seen.at(-1), 40);
    for (let i = 0; i < 12; i++) { mock.timers.tick(5_000); await settle(); }
    assert.ok(host.rpcCalls.length >= first + 13, "every 5 s");
    assert.ok(host.rpcCalls.every((name) => name === "vitals.agent"));
    stop();
    mock.timers.reset();
  }
});

test("panels on the same agent share one collection per sample; the last to leave releases the sampler", async () => {
  const samplers: Array<() => void> = [];
  let released = 0;
  let collects = 0;
  const streams = createAgentStreams((onSample) => { samplers.push(onSample); onSample(); return () => { released += 1; }; }, async (agentId) => { collects += 1; return tree(agentId, collects); });
  const a: number[] = [];
  const b: number[] = [];
  const stopA = streams.watch("agent-a", (next) => a.push(next.rssBytes));
  await settle();
  const stopB = streams.watch("agent-a", (next) => b.push(next.rssBytes));
  assert.deepEqual(b, [1], "a late panel gets the last tree at once");
  samplers[0]();
  await settle();
  assert.equal(collects, 2, "one collection for both panels");
  assert.deepEqual([a.at(-1), b.at(-1)], [2, 2]);
  assert.equal(samplers.length, 1, "one sampler watch per agent");
  stopA();
  assert.equal(released, 0);
  stopB();
  assert.equal(released, 1);
  assert.equal(streams.watching, 0);
});
