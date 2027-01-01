import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";

import { stoppedNotice, vitalsReloadPlugin, vitalsStopped } from "../shared/stopped.ts";
import { withDaemon } from "./follow-up.ts";
import { createPluginWatch, type PluginWatch, type SeenPlugins } from "./plugin-watch.ts";

interface Observation { subscribe(observer: { snapshot(): void; update(message: unknown): void; error?(error: unknown): void }): () => void; release(): Promise<void>; ready: Promise<unknown> }
/** What Paseo 0.23 gives a plugin's server; the 0.14 typings don't have it. */
interface Host {
  paseo?: { observeEvents?(events: string[]): Observation };
  dataDir?: string;
  notifications?: { send(input: unknown): Promise<{ status: string }> };
}

/**
 * Watches for stopped plugins on Paseo 0.23+, where a plugin's server has its own event subscription and data folder.
 * Older hosts give neither, and holding a second daemon connection for it isn't worth it: Vitals is as before there.
 */
export function watchPlugins(server: PluginServerContext, changed: () => void): PluginWatch | null {
  const host = server as unknown as Host;
  const { paseo, dataDir } = host;
  if (typeof paseo?.observeEvents !== "function" || !dataDir) return null;
  const file = join(dataDir, "stopped-plugins.json");
  const warn = (message: string, error: unknown) => console.warn(`[vitals] ${message}: ${error instanceof Error ? error.message : String(error)}`);
  return createPluginWatch({
    list: () => withDaemon((client) => client.listPlugins()),
    logs: (id) => withDaemon((client) => client.getPluginLogs(id)),
    reload: (id) => withDaemon((client) => client.reloadPlugin(id)),
    observe(onChange) {
      const events = paseo.observeEvents!(["status.plugin_catalog_changed"]);
      events.ready.catch(() => undefined);
      // The first snapshot is the start, which reads the list anyway; a later one is a connection that came back.
      let first = true;
      events.subscribe({
        snapshot() { if (first) first = false; else onChange(); },
        update: onChange,
        error: (error) => warn("Can't follow plugin changes", error),
      });
      return () => void events.release().catch(() => undefined);
    },
    async tell(plugins) {
      const notice = stoppedNotice(plugins);
      if (!notice || !host.notifications) return;
      const { status } = await host.notifications.send(notice);
      if (status === "rate_limited") throw new Error("Paseo is limiting Vitals' notifications");
    },
    async load() { return JSON.parse(await readFile(file, "utf8")) as SeenPlugins; },
    async save(seen) { await writeFile(`${file}.tmp`, JSON.stringify(seen)); await rename(`${file}.tmp`, file); },
    changed,
    warn,
  });
}

/** Reading a plugin's log and reloading it need `daemon.manage` in Paseo. Vitals asks with its own rights, so it checks the caller's. */
export function mayManage(context: PluginHandlerContext): boolean {
  return (context as unknown as { account?: { permissions?: readonly string[] } }).account?.permissions?.includes("daemon.manage") === true;
}

export function handleStopped(server: PluginServerContext, watch: Pick<PluginWatch, "stopped" | "details" | "reload"> | null) {
  server.handle(vitalsStopped, async (_input, context) => {
    const canReload = mayManage(context);
    if (!watch) return { canReload, plugins: [] };
    return { canReload, plugins: canReload ? await watch.details() : watch.stopped().map((plugin) => ({ ...plugin, log: null })) };
  });
  server.handle(vitalsReloadPlugin, async ({ id }, context) => {
    if (!mayManage(context)) return { ok: false, error: "Your account can't manage plugins on this host." };
    return watch ? watch.reload(id) : { ok: false, error: "This Paseo can't tell Vitals about its plugins." };
  });
}
