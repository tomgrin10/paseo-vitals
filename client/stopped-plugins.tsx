import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View, type LayoutChangeEvent } from "react-native";

import { formatAgo } from "../shared/format";
import { vitalsReloadPlugin, vitalsStopped, type StoppedPlugin } from "../shared/stopped";
import { Button, Card, Chip, errorText, text } from "./kit";
import { mono, type Theme } from "./theme";

/** How long "Running again" stays after a reload from here. */
const DONE_MS = 60_000;

type Action = { plugin: StoppedPlugin; at: number } & ({ state: "busy" } | { state: "done" } | { state: "failed"; reason: string });

/**
 * The plugins that stopped and didn't come back, above everything else on the page; nothing at all while there are none.
 * The list itself comes with the live reading. The last log line is read once per change, and a row reloaded from here
 * stays until it has said how that went.
 */
export function StoppedPlugins({ theme, compact, touch, hostId, stopped, now, onPlaced }: {
  theme: Theme; compact: boolean; touch: boolean; hostId: string; stopped: readonly StoppedPlugin[]; now: number; onPlaced: (y: number) => void;
}) {
  const t = text(theme.colors);
  const readStopped = useRpc(vitalsStopped);
  const reloadPlugin = useRpc(vitalsReloadPlugin);
  const [actions, setActions] = useState<Record<string, Action>>({});
  const details = useQuery({
    queryKey: ["paseo-vitals-stopped", hostId, stopped.map((plugin) => `${plugin.id}@${plugin.since}`).join()],
    queryFn: () => readStopped({}),
    enabled: stopped.length > 0,
    staleTime: Infinity,
  });
  const canReload = details.data?.canReload === true;

  const reload = async (plugin: StoppedPlugin) => {
    const set = (action: Action) => setActions((all) => ({ ...all, [plugin.id]: action }));
    set({ plugin, at: Date.now(), state: "busy" });
    try {
      const result = await reloadPlugin({ id: plugin.id });
      set(result.ok ? { plugin, at: Date.now(), state: "done" } : { plugin, at: Date.now(), state: "failed", reason: result.error ?? "unknown error" });
      if (!result.ok) void details.refetch();
    } catch (error) {
      set({ plugin, at: Date.now(), state: "failed", reason: errorText(error) });
    }
  };

  const down = new Set(stopped.map((plugin) => plugin.id));
  const own = Object.values(actions).filter((action) => !down.has(action.plugin.id) && (action.state === "busy" || (action.state === "done" && now - action.at < DONE_MS)));
  const rows = [...stopped, ...own.map((action) => action.plugin)].sort((a, b) => a.since - b.since || a.id.localeCompare(b.id));
  if (rows.length === 0) return null;

  return (
    <View onLayout={(event: LayoutChangeEvent) => onPlaced(event.nativeEvent.layout.y)} style={{ gap: 8, paddingVertical: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minHeight: 20 }}>
        <Text accessibilityRole="header" style={[t.label, { fontSize: 14 }]}>Stopped plugins</Text>
        {stopped.length ? <Chip theme={theme} label={String(stopped.length)} color={theme.colors.statusDanger} /> : null}
      </View>
      <Card theme={theme}>
        {rows.map((plugin, index) => {
          const action = actions[plugin.id];
          // How an earlier stop's reload went says nothing about this one.
          const shown = action && (action.state === "busy" || (action.plugin.since === plugin.since && (action.state === "failed" || !down.has(plugin.id)))) ? action : undefined;
          return (
            <StoppedRow key={plugin.id} theme={theme} compact={compact} touch={touch} first={index === 0} plugin={plugin} now={now} action={shown}
              log={details.data?.plugins.find((entry) => entry.id === plugin.id)?.log ?? null}
              onReload={canReload || shown ? () => void reload(plugin) : undefined} />
          );
        })}
      </Card>
      {stopped.length ? (
        <Text style={t.small}>
          {stopped.length === 1 ? "What it adds to Paseo is missing until it's reloaded." : "What they add to Paseo is missing until they're reloaded."}
          {details.data && !canReload ? " Someone who manages this host can reload it." : " After a reload, open agents may restart on their next message."}
        </Text>
      ) : null}
    </View>
  );
}

function StoppedRow({ theme, compact, touch, first, plugin, now, action, log, onReload }: {
  theme: Theme; compact: boolean; touch: boolean; first: boolean; plugin: StoppedPlugin; now: number; action: Action | undefined; log: string | null; onReload?: () => void;
}) {
  const c = theme.colors;
  const t = text(c);
  const done = action?.state === "done";
  const busy = action?.state === "busy";
  const clock = new Date(plugin.since).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = new Date(plugin.since).toDateString() === new Date(now).toDateString() ? "" : `${new Date(plugin.since).toLocaleDateString([], { month: "short", day: "numeric" })}, `;
  return (
    <View style={{
      borderTopWidth: first ? 0 : 1, borderColor: c.border, paddingHorizontal: 14, paddingVertical: 12,
      flexDirection: compact && !done ? "column" : "row", alignItems: compact && !done ? "stretch" : "center", gap: compact ? 12 : 16,
    }}>
      <View style={{ ...(compact && !done ? {} : { flex: 1 }), minWidth: 0, gap: 4 }}>
        <View style={{ gap: 1 }}>
          <Text numberOfLines={compact ? 2 : 1} style={[t.body, { fontWeight: "500" }]}>{plugin.name}</Text>
          <Text style={t.small}>{done ? `Reloaded ${formatAgo(action.at, now)}` : `Stopped ${formatAgo(plugin.since, now)}, at ${day}${clock}`}</Text>
        </View>
        {log && !done ? <Text numberOfLines={compact ? 3 : 2} style={[mono, { color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }]}>{log}</Text> : null}
        {action?.state === "failed" ? <Text accessibilityRole="alert" style={[t.meta, { color: c.statusDanger }]}>Couldn't reload: {action.reason}</Text> : null}
      </View>
      {done ? (
        <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="Check" size={14} color={c.foregroundMuted} />
          <Text style={t.meta}>Running again</Text>
        </View>
      ) : onReload ? (
        <Button theme={theme} title={busy ? "Reloading…" : "Reload"} icon="RefreshCw" loading={busy} compact={touch} grow={compact}
          accessibilityLabel={`${busy ? "Reloading" : "Reload"} ${plugin.name}`} onPress={onReload} />
      ) : null}
    </View>
  );
}
