import type { StoppedPlugin } from "../shared/stopped.ts";

/**
 * Which enabled plugins have been "failed" for five minutes (`plugin-stopped-no-polling`).
 *
 * At rest it holds one subscription and nothing else: the list is read once at start and once per change Paseo
 * announces, and one timer exists only while a plugin is failed and not yet reported, or a list read has to be retried.
 * It never reloads on its own. Since when, and whether a person was told, survive a restart of Vitals.
 */
/** Longer than Paseo itself may take to give up on a plugin that hangs while it starts (about four minutes). */
export const STOPPED_AFTER_MS = 5 * 60_000;
/** Plugins that died together come due moments apart; they share one notification. */
export const TOGETHER_MS = 5_000;
const RETRY_MS = 30_000;
const RETRY_MAX_MS = 5 * 60_000;
const LOG_LINE_MAX = 300;
/** Paseo writes its own "[paseo] Plugin ready" into a plugin's log; that says nothing about why it stopped. */
const PASEO_LINE = "[paseo] ";
const GONE_AGAIN = "It stopped again right away.";

export interface ListedPlugin { id: string; name?: string; enabled: boolean; status: string; error?: string }
export interface Seen { since: number; told: boolean }
export type SeenPlugins = Record<string, Seen>;
type Timer = { cancel(): void };

export interface PluginWatchPort {
  list(): Promise<ListedPlugin[]>;
  logs(id: string): Promise<Array<{ message: string }>>;
  reload(id: string): Promise<ListedPlugin>;
  /** Calls back on every announced change, and when the subscription is back after a lost connection. */
  observe(onChange: () => void): () => void;
  tell(plugins: readonly StoppedPlugin[]): Promise<void>;
  load(): Promise<SeenPlugins>;
  save(seen: SeenPlugins): Promise<void>;
  /** The reported set changed. */
  changed(): void;
  warn?(message: string, error: unknown): void;
  now?(): number;
  setTimer?(run: () => void, ms: number): Timer;
}

const realTimer = (run: () => void, ms: number): Timer => {
  const handle = setTimeout(run, ms);
  (handle as { unref?: () => void }).unref?.();
  return { cancel: () => clearTimeout(handle) };
};
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createPluginWatch(port: PluginWatchPort) {
  const now = port.now ?? Date.now;
  const setTimer = port.setTimer ?? realTimer;
  const failed = new Map<string, Seen & { name: string; error?: string }>();
  let saved: SeenPlugins = {};
  let shown = "[]";
  let timer: Timer | null = null;
  let retryMs = RETRY_MS;
  let reading: Promise<void> | null = null;
  let again = false;
  let stopped = false;
  /** Being reloaded from here: whatever the list says meanwhile, the stop stands until the reload has an answer. */
  const reloading = new Set<string>();
  let listKnown = false;

  const due = (seen: Seen, at = now()) => seen.told || at - seen.since >= STOPPED_AFTER_MS;
  const current = (): StoppedPlugin[] => [...failed].filter(([, seen]) => due(seen)).map(([id, { name, since }]) => ({ id, name, since }));

  async function persist() {
    const next = Object.fromEntries([...failed].map(([id, { since, told }]) => [id, { since, told }]));
    if (JSON.stringify(next) === JSON.stringify(saved)) return;
    saved = next;
    await port.save(next).catch((error) => port.warn?.("Couldn't save which plugins stopped", error));
  }

  function arm(ms: number) {
    timer?.cancel();
    timer = stopped ? null : setTimer(() => { timer = null; void refresh(); }, Math.max(0, ms));
  }

  async function settle() {
    const at = now();
    const waiting = [...failed.values()].filter((seen) => !seen.told);
    if (waiting.some((seen) => due(seen, at))) {
      const batch = [...failed].filter(([, seen]) => !seen.told && due(seen, at + TOGETHER_MS));
      // Marked and saved first: a restart right here loses one notification rather than sending it twice.
      for (const [, seen] of batch) seen.told = true;
      await persist();
      if (stopped) return;
      await port.tell(batch.map(([id, { name, since }]) => ({ id, name, since }))).catch((error) => port.warn?.("Couldn't notify about a stopped plugin", error));
    } else await persist();
    if (stopped) return;
    const next = JSON.stringify(current());
    if (next !== shown) { shown = next; port.changed(); }
    const left = [...failed.values()].filter((seen) => !seen.told);
    if (left.length) arm(Math.min(...left.map((seen) => seen.since)) + STOPPED_AFTER_MS - now());
  }

  async function read() {
    timer?.cancel();
    timer = null;
    let plugins: ListedPlugin[];
    try { plugins = await port.list(); }
    catch (error) {
      // Not knowing is not "recovered": what was reported stays.
      if (stopped) return;
      listKnown = false;
      port.warn?.("Couldn't read the plugin list", error);
      arm(retryMs);
      retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
      return;
    }
    if (stopped) return;
    retryMs = RETRY_MS;
    listKnown = true;
    const down = new Map(plugins.filter((plugin) => plugin.enabled && plugin.status === "failed").map((plugin) => [plugin.id, plugin]));
    for (const id of [...failed.keys()]) if (!down.has(id) && !reloading.has(id)) failed.delete(id);
    for (const [id, plugin] of down) {
      const known = failed.get(id) ?? saved[id];
      failed.set(id, { since: known?.since ?? now(), told: known?.told ?? false, name: plugin.name ?? id, ...(plugin.error ? { error: plugin.error } : {}) });
    }
    await settle();
  }

  /** One read at a time; changes during a read cause exactly one more. */
  function refresh(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (reading) { again = true; return reading; }
    reading = (async () => {
      do { again = false; await read(); } while (again && !stopped);
    })().finally(() => { reading = null; });
    return reading;
  }

  let release: (() => void) | null = null;
  const ready = (async () => {
    saved = await port.load().catch(() => ({}));
    if (stopped) return;
    release = port.observe(() => void refresh());
    await refresh();
  })();

  return {
    ready,
    refresh,
    stopped: current,
    /** Each reported plugin with the last line it logged itself, or Paseo's reason when it logged nothing. */
    async details(): Promise<Array<StoppedPlugin & { log: string | null }>> {
      return Promise.all(current().map(async (plugin) => {
        const entries = await port.logs(plugin.id).catch(() => []);
        const last = entries.flatMap((entry) => entry.message.split("\n")).map((line) => line.trim()).filter((line) => line && !line.startsWith(PASEO_LINE)).at(-1);
        return { ...plugin, log: (last ?? failed.get(plugin.id)?.error)?.slice(0, LOG_LINE_MAX) ?? null };
      }));
    },
    /** Only a plugin reported as stopped can be reloaded here. */
    async reload(id: string): Promise<{ ok: boolean; error: string | null }> {
      if (!current().some((plugin) => plugin.id === id)) return { ok: false, error: "This plugin isn't stopped." };
      if (reloading.has(id)) return { ok: false, error: "It's already being reloaded." };
      let result: { ok: boolean; error: string | null };
      reloading.add(id);
      try {
        const plugin = await port.reload(id);
        result = plugin.status === "running" ? { ok: true, error: null } : { ok: false, error: plugin.error ?? GONE_AGAIN };
      } catch (error) { result = { ok: false, error: messageOf(error).replace(/^Request failed: /, "") }; }
      finally { reloading.delete(id); }
      await refresh();
      if (result.ok && failed.has(id)) {
        // The list has the last word; when it can't be read, Paseo's answer to the reload does.
        if (listKnown) return { ok: false, error: failed.get(id)!.error ?? GONE_AGAIN };
        failed.delete(id);
        await settle();
      }
      return result;
    },
    stop() {
      stopped = true;
      timer?.cancel();
      timer = null;
      release?.();
    },
  };
}

export type PluginWatch = ReturnType<typeof createPluginWatch>;
