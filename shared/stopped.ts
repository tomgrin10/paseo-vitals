import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** An enabled plugin whose process has been gone for `STOPPED_AFTER_MS`. Rides on the pulse, so it holds no log text. */
export const StoppedPluginSchema = z.object({ id: z.string(), name: z.string(), since: z.number() });
export type StoppedPlugin = z.infer<typeof StoppedPluginSchema>;

/** The page's read: with each plugin's last log line, for callers who may manage this Paseo; others get null. */
export const vitalsStopped = defineRpc({
  name: "vitals.stopped",
  input: z.object({}),
  output: z.object({ canReload: z.boolean(), plugins: z.array(StoppedPluginSchema.extend({ log: z.string().nullable() })) }),
});

export const vitalsReloadPlugin = defineRpc({
  name: "vitals.reload-plugin",
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
});

export const DASHBOARD_ID = "dashboard";

/** One notification for everything that stopped together: a mass failure must not use up the plugin's notification budget. */
export function stoppedNotice(plugins: readonly Pick<StoppedPlugin, "id" | "name" | "since">[]) {
  const [first] = plugins;
  if (!first) return null;
  const one = plugins.length === 1;
  const names = plugins.slice(0, 3).map((plugin) => plugin.name).join(", ") + (plugins.length > 3 ? ` and ${plugins.length - 3} more` : "");
  return {
    title: one ? `${first.name} stopped` : `${plugins.length} plugins stopped`,
    body: one
      ? "What it adds to Paseo is missing until it's reloaded. Open Host vitals to reload it."
      : `${names}. What they add to Paseo is missing until they're reloaded. Open Host vitals to reload them.`,
    key: `plugin-stopped:${first.id}:${first.since}`.slice(0, 128),
    open: { type: "screen" as const, screenId: DASHBOARD_ID },
  };
}
