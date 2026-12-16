import { vitalsAgent, vitalsAgentStream, type AgentTree } from "../shared/vitals.ts";
import { openFeed } from "./feed.ts";

export const AGENT_POLL_MS = 5_000;

type Rpc = { rpc(contract: typeof vitalsAgent, input: { agentId: string }): Promise<AgentTree> };

/**
 * One agent's process tree for the agent panel, while it is mounted. On Paseo 0.16+ the daemon pushes one per pulse
 * sample (`vitals.agent-stream`) and nothing polls; until the push is acknowledged, while it is down (a plugin
 * reload) and on a host without it, `vitals.agent` is read every five seconds as before.
 */
export function watchAgentTree(client: object, agentId: string, o: { tree(tree: AgentTree): void; error(cause: unknown): void }): () => void {
  let stopped = false;
  const accept = (tree: AgentTree) => { if (!stopped && tree.agentId === agentId) o.tree(tree); };
  const read = () => (client as Rpc).rpc(vitalsAgent, { agentId }).then(accept, (cause: unknown) => { if (!stopped) o.error(cause); });
  let timer: ReturnType<typeof setInterval> | null = null;
  const poll = () => { if (!stopped && timer === null) timer = setInterval(() => void read(), AGENT_POLL_MS); };
  const unpoll = () => { if (timer !== null) clearInterval(timer); timer = null; };
  const feed = openFeed(client, vitalsAgentStream, { agentId }, {
    event: accept,
    up: unpoll,
    down: () => { void read(); poll(); },
  });
  void read();
  if (!feed?.live) poll();
  return () => {
    stopped = true;
    feed?.stop();
    unpoll();
  };
}
