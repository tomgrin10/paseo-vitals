import { vitalsAgentStream, type AgentTree } from "../shared/vitals.ts";

/** Subscribes to the pulse sampler: called at once and once per sample until the returned release. */
export type SampleWatch = (onSample: () => void) => () => void;

/**
 * The agent panels' push (`vitals.agent-stream`). It has no timer of its own: it rides the pulse sampler, so an open
 * panel keeps the sampler running and gets one tree per 5 s sample. Panels watching the same agent share one
 * collection per sample; the last one to leave releases the sampler.
 */
export function createAgentStreams(watchSamples: SampleWatch, collect: (agentId: string) => Promise<AgentTree>) {
  interface Group { listeners: Set<(tree: AgentTree) => void>; last: AgentTree | null; busy: boolean; release: () => void }
  const groups = new Map<string, Group>();

  const sample = (agentId: string, group: Group) => {
    if (group.busy) return; // a slow /proc scan: skip this sample rather than queue them
    group.busy = true;
    void collect(agentId).then((tree) => {
      if (groups.get(agentId) !== group) return;
      group.last = tree;
      for (const listener of [...group.listeners]) listener(tree);
    }, () => undefined).finally(() => { group.busy = false; });
  };

  return {
    watch(agentId: string, listener: (tree: AgentTree) => void): () => void {
      let group = groups.get(agentId);
      if (group) {
        group.listeners.add(listener);
        if (group.last) listener(group.last);
      } else {
        const created: Group = { listeners: new Set([listener]), last: null, busy: false, release: () => undefined };
        groups.set(agentId, created);
        created.release = watchSamples(() => sample(agentId, created));
        group = created;
      }
      const mine = group;
      return () => {
        if (!mine.listeners.delete(listener) || mine.listeners.size > 0) return;
        if (groups.get(agentId) === mine) groups.delete(agentId);
        mine.release();
      };
    },
    get watching() { return groups.size; },
  };
}

interface SubscriptionContext { push(event: unknown): Promise<void>; signal: AbortSignal }
type SubscriptionHandle = (contract: typeof vitalsAgentStream, handler: (input: unknown, context: SubscriptionContext) => void) => void;

/**
 * Serves `vitals.agent-stream` (Paseo 0.16) through `server.handle`, like the pulse stream: the handler returns nothing,
 * so the subscription stays open until the panel releases it, the client disconnects, or the plugin stops; the abort
 * removes the panel from its agent's group. A host that refuses the registration leaves the panel on its 5 s reads.
 */
export function serveAgentStream(server: { handle: unknown }, streams: ReturnType<typeof createAgentStreams>) {
  try {
    (server.handle as SubscriptionHandle).call(server, vitalsAgentStream, (input, { push, signal }) => {
      if (signal.aborted) return;
      const parsed = vitalsAgentStream.input.safeParse(input);
      if (!parsed.success) return;
      const release = streams.watch(parsed.data.agentId, (tree) => { void push(tree).catch(() => undefined); });
      signal.addEventListener("abort", release, { once: true });
    });
  } catch {
    // An older host that can't register subscriptions keeps the five-second reads.
  }
}
