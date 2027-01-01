import { registerSettingsFeed } from "./server/settings-feed/index";
import { displayFeed, displayPreferences } from "./shared/display";
import type { PluginServerContext } from "@getpaseo/plugin/server";

import { createAgentStreams, serveAgentStream } from "./server/agent-stream.ts";
import { collectAgentTree } from "./server/collect.ts";
import { contributeAgentTools, snapshot } from "./server/native-tools.ts";
import { handleStopped, watchPlugins } from "./server/stopped-plugins.ts";
import { createPulse } from "./server/pulse.ts";
import { vitalsAttention } from "./server/follow-up.ts";
import { newestOf, vitalsAgent, vitalsPulse, vitalsPulseStream, vitalsSnapshot } from "./shared/vitals.ts";

export default function contribute(server: PluginServerContext) {
  const stopDisplayFeed = registerSettingsFeed(server, displayFeed, server.registerSettings(displayPreferences));
  // Plugins that stopped and didn't come back: on every reading, and one notification each. Null before Paseo 0.23.
  const plugins = watchPlugins(server, () => void pulse.pushNow());
  const removeTools = contributeAgentTools(server, plugins);
  // RAM or disk at 95% also goes to Follow-up's Needs you; when it's taken, the composer pill leaves it there.
  const attention = vitalsAttention(() => void pulse.pushNow());
  const pulse = createPulse(undefined, undefined, { ...attention, stoppedPlugins: () => plugins?.stopped() ?? [] });
  server.handle(vitalsSnapshot, (_input, { paseo }) => snapshot(paseo));
  server.handle(vitalsPulse, () => pulse.read());
  server.handle(vitalsAgent, ({ agentId }) => collectAgentTree(agentId));
  handleStopped(server, plugins);
  servePulseStream(server, pulse);
  serveAgentStream(server, createAgentStreams((onSample) => pulse.watch(onSample), collectAgentTree));

  return () => {
    stopDisplayFeed();
    plugins?.stop();
    pulse.stop();
    attention.stop();
    removeTools();
  };
}

type Pulse = ReturnType<typeof createPulse>;
interface SubscriptionContext { push(event: unknown): Promise<void>; signal: AbortSignal }
type SubscriptionHandle = (contract: typeof vitalsPulseStream, handler: (input: unknown, context: SubscriptionContext) => void) => void;

/**
 * Paseo 0.16 serves `vitals.pulse-stream` (a contract with `event`, not `output`) through the same
 * `server.handle`. The handler returns nothing, so the subscription stays open until the client
 * releases it, disconnects, or the plugin stops; the abort removes this subscriber from the sampler.
 * On 0.15 the client never subscribes, and a host that refuses the registration only loses the push.
 */
export function servePulseStream(server: PluginServerContext, pulse: Pulse) {
  try {
    (server.handle as unknown as SubscriptionHandle)(vitalsPulseStream, (input, { push, signal }) => {
      if (signal.aborted) return;
      const newest = (input as { newest?: boolean } | null)?.newest === true;
      let sent: number | null = null;
      const release = pulse.watch((next) => {
        const event = newest ? newestOf(next, sent) : next;
        sent = next.history.at(-1)?.at ?? null;
        // One that didn't arrive: the next carries the whole history again.
        void push(event).catch(() => { sent = null; });
      });
      signal.addEventListener("abort", release, { once: true });
    });
  } catch {
    // An older host that can't register subscriptions keeps the five-second reads.
  }
}

