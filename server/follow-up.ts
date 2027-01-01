import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

import { AttentionReporter } from "./call-plugin/attention.ts";
import { pluginCaller, PluginUnreachableError, type CallPlugin } from "./call-plugin/index.ts";
import { CLIENT_SPECIFIER, findWebSocket, resolveEndpoint, webSocketFactory } from "./daemon-endpoint/index.mjs";
import type { ListedPlugin } from "./plugin-watch.ts";
import { vitalsAttentionItems } from "../shared/attention.ts";
import type { VitalsPulse } from "../shared/vitals.ts";

/**
 * RAM or disk at 95% goes to Follow-up's Needs you when Follow-up is there (`attention-works-without-follow-up`).
 *
 * Vitals keeps no daemon connection of its own. It opens one only to send a set and closes it right after: a send
 * happens when an item starts or ends, and once a minute while one is open (TTL 2 min), so a machine that's fine never
 * connects at all. Follow-up missing, too old, or slow: nothing is taken, and the pill shows as it always did.
 */
export const ATTENTION_TTL_MS = 120_000;
const CONNECT_TIMEOUT_MS = 5_000;

export interface DaemonClient {
  connect(): Promise<void>; close(): Promise<void>; invokePluginRpc(plugin: string, method: string, input: unknown): Promise<unknown>;
  listPlugins(): Promise<ListedPlugin[]>; getPluginLogs(id: string): Promise<Array<{ message: string }>>; reloadPlugin(id: string): Promise<ListedPlugin>;
}
type DaemonClientClass = new (options: Record<string, unknown>) => DaemonClient;

async function password(env = process.env): Promise<string | undefined> {
  const fromEnv = env.PASEO_PASSWORD?.trim();
  if (fromEnv) return fromEnv;
  const file = env.PASEO_PASSWORD_FILE?.trim() || join(homedir(), "paseo-hub", "secrets", "daemon-password");
  try { return (await readFile(file, "utf8")).trim() || undefined; } catch { return undefined; }
}

async function listen(): Promise<string | undefined> {
  try {
    const home = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
    return (JSON.parse(await readFile(join(home, "config.json"), "utf8")) as { daemon?: { listen?: string } }).daemon?.listen;
  } catch { return undefined; }
}

/** One cross-plugin call on a connection opened for it. Couldn't connect is `PluginUnreachableError` (unknown). */
/** One short connection to this daemon: opened for `run`, closed after it. */
export async function withDaemon<T>(run: (client: DaemonClient) => Promise<T>): Promise<T> {
  let client: DaemonClient;
  try {
    const base = createRequire(process.argv[1] ?? join(process.cwd(), "noop.cjs"));
    const { DaemonClient } = base(CLIENT_SPECIFIER) as { DaemonClient: DaemonClientClass };
    const endpoint = resolveEndpoint(await listen(), process.env, homedir());
    const ws = findWebSocket();
    const secret = await password();
    client = new DaemonClient({ url: endpoint.url, clientId: "paseo-vitals", clientType: "cli", reconnect: { enabled: false }, connectTimeoutMs: CONNECT_TIMEOUT_MS, suppressSendErrors: true,
      ...(secret ? { password: secret } : {}), ...(ws ? { webSocketFactory: webSocketFactory(ws, endpoint) } : {}) });
    await client.connect();
  } catch (error) {
    throw new PluginUnreachableError(error instanceof Error ? error.message : String(error));
  }
  try { return await run(client); }
  finally { await client.close().catch(() => undefined); }
}

const invokeOnce = (plugin: string, method: string, input: unknown) => withDaemon((client) => client.invokePluginRpc(plugin, method, input));

/**
 * The reporter behind the pulse hooks. `observe` gets every reading; nothing is sent until the first item appears, so a
 * fine machine never connects (a leftover row from a crash expires on its own within the TTL).
 */
export function vitalsAttention(onTaken: () => void, call: CallPlugin = pluginCaller(invokeOnce)) {
  const reporter = new AttentionReporter({ source: "vitals", call, ttlMs: ATTENTION_TTL_MS, onTaken });
  let used = false;
  return {
    reporter,
    observe(pulse: Pick<VitalsPulse, "memory" | "disk">) {
      const items = vitalsAttentionItems(pulse);
      if (items.length === 0 && !used) return;
      used = true;
      void reporter.update(items);
    },
    /** Sampling stopped: Vitals no longer knows, so it stops resending and the rows expire. */
    stopped() { reporter.hold(); },
    inbox(): readonly string[] { return [...reporter.taken()]; },
    stop() { reporter.stop(); },
  };
}
