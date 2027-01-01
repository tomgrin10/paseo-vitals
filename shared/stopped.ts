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
/** The page's `section` param that scrolls to the stopped plugins. */
export const STOPPED_SECTION = "stopped-plugins";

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
    // `at` makes each notification's params its own, so a tap scrolls there even when the page is already open.
    open: { type: "screen" as const, screenId: DASHBOARD_ID, params: { section: STOPPED_SECTION, at: String(first.since) } },
  };
}

/** The page's first sentence, after the pressure headline when the machine is short of something too. */
export function stoppedHeadline(count: number, pressure: string | null): string | null {
  if (count === 0) return pressure;
  const stopped = count === 1 ? "A plugin stopped" : `${count} plugins stopped`;
  return pressure === null ? stopped : `${pressure}, and ${count === 1 ? "a plugin" : stopped.replace(" stopped", "")} stopped`;
}

/** Room in the sidebar row for the chip's words: the row less its insets, icon and "Host vitals". */
const ROW_TAKEN = 150;
/** A character of the 11px semibold chip, rounded up; a wide one (CJK, emoji) takes two. */
const CHIP_CHAR = 6.6;
const widthOf = (label: string) => [...label].reduce((sum, char) => sum + (char.codePointAt(0)! > 0x2e7f ? 2 : 1), 0) * CHIP_CHAR;

/**
 * The sidebar chip: one stopped plugin by name when it fits, otherwise the count; from two on always the count. Next to
 * pressure only the worst resource stays, so both are readable.
 */
export function stoppedLabel(plugins: readonly Pick<StoppedPlugin, "name">[], pressure: string | null, rowWidth: number | null): string {
  const count = `${plugins.length} ${plugins.length === 1 ? "plugin" : "plugins"} stopped`;
  const room = (rowWidth ?? 0) - ROW_TAKEN;
  const fits = (label: string) => widthOf(label) <= room;
  if (pressure === null) {
    const named = `${plugins[0]?.name ?? ""} stopped`;
    return plugins.length === 1 && fits(named) ? named : count;
  }
  return fits(`${pressure} · ${count}`) ? `${pressure} · ${count}` : `${pressure} · ${plugins.length} stopped`;
}
