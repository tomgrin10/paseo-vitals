import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";

import { useState } from "react";
import { View, type LayoutChangeEvent } from "react-native";

import { pillPressure } from "./shared/attention";
import { pressureLabel } from "./shared/pressure";
import { stoppedLabel } from "./shared/stopped";
import { vitalsPulse, vitalsPulseStream } from "./shared/vitals";
import { agentPanel } from "./client/agent-panel";
import { observeAgents } from "./client/agents";
import { levelText } from "./client/charts";
import { DEFAULT_DISPLAY, contributeDisplay, type Display } from "./client/display";
import { footerItem } from "./client/footer";
import { phoneCanvas } from "./client/canvas";
import { Chip } from "./client/kit";
import { PULSE_POLL_MS, createLive, pulseStreamOf, useLive } from "./client/live";
import { contributePressurePill } from "./client/pill";
import { supportsPillItem, visibleAgents } from "./client/pill-item";
import { sidebarVisibility } from "./client/sidebar-visibility";
import { AGENT_PANEL_ID, dashboard } from "./client/surface";

export default function contribute(client: PluginClientContext) {
  // Paseo 0.16 pushes the meters (`client.subscribe`); older hosts read them every five seconds.
  const live = createLive(() => client.rpc(vitalsPulse, {}), PULSE_POLL_MS, pulseStreamOf(client, vitalsPulseStream));
  // Wait for the saved warning preference before opening any agent directory.
  let display: Display = { ...DEFAULT_DISPLAY, showPressurePill: false };

  const removeScreen = client.addScreen({ id: "dashboard", title: "Host vitals", Component: dashboard(client, live) });
  const removePanel = client.addAgentPanel({ id: AGENT_PANEL_ID, title: "Vitals", icon: "Gauge", Component: agentPanel(client) });

  function VitalsRow({ theme, currentScreen, openScreen }: PluginSidebarItemProps) {
    useLive(live);
    // The red badge is an ask: what Follow-up shows in Needs you leaves it (`pillPressure`); the meters below stay.
    const pressure = pillPressure(live.pressure(), new Set(live.pulse()?.inbox ?? []));
    const stopped = live.pulse()?.stopped ?? [];
    const [width, setWidth] = useState<number | null>(null);
    const chip = stopped.length
      ? <Chip theme={theme} label={stoppedLabel(stopped, pressure.level === "ok" ? null : pressureLabel({ ...pressure, items: pressure.items.slice(0, 1) }), width)} color={theme.colors.statusDanger} />
      : pressure.level === "ok" ? undefined : <Chip theme={theme} label={pressureLabel(pressure)} color={levelText(theme.colors, pressure.level)} />;
    return (
      <View onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}>
      <SidebarRow icon="Gauge" label="Host vitals" active={currentScreen?.screenId === "dashboard"}
        onPress={() => openScreen({ screenId: "dashboard" })}
        trailing={chip} />
      </View>
    );
  }
  const Footer = footerItem(live, phoneCanvas(client));
  const sidebar = sidebarVisibility(() => client.addSidebarHeaderItem({ id: "vitals", title: "Host vitals", Component: VitalsRow }));
  const footer = sidebarVisibility(() => client.addSidebarFooterItem({ id: "vitals-meters", title: "Host vitals meters", Component: Footer }));
  // Register before the saved preference arrives, so an already-open route resolves on first render.
  sidebar.set(true);
  footer.set(true);

  // Paseo 0.20+: the pill learns which agents are on screen from the host (`useAgent`), so nothing is listed.
  // Older hosts list agents, and only while a warning shows.
  const agents = supportsPillItem(client) ? visibleAgents(client) : observeAgents(client);
  const pills = contributePressurePill(client, live, agents, () => display.showPressurePill);
  // The pill must know about pressure with nothing else open, so it keeps the light poll alive.
  let releasePillWatch: (() => void) | null = null;

  const removeDisplay = contributeDisplay(client, (values) => {
    display = values;
    sidebar.set(values.showSidebar);
    footer.set(values.showFooter);
    if (values.showPressurePill && !releasePillWatch) releasePillWatch = live.watch();
    if (!values.showPressurePill && releasePillWatch) { releasePillWatch(); releasePillWatch = null; }
    pills.sync();
  });

  const removeOpen = client.addCommandCenterItem({
    id: "open-vitals",
    title: "Host vitals: CPU, RAM, agents and Docker",
    icon: "Gauge",
    keywords: ["vitals", "cpu", "ram", "memory", "swap", "disk", "docker", "container", "host", "process", "load"],
    context: "global",
    onSelect({ openScreen }) { openScreen({ screenId: "dashboard" }); },
  });
  const removeProcesses = client.addCommandCenterItem({
    id: "agent-processes",
    title: "Show this agent's processes",
    icon: "ListTree",
    keywords: ["vitals", "processes", "memory", "cpu", "agent"],
    context: "agent",
    onSelect({ openPanel }) { openPanel(AGENT_PANEL_ID); },
  });

  return () => {
    removeOpen();
    removeProcesses();
    releasePillWatch?.();
    pills.dispose();
    void agents.dispose();
    removeDisplay();
    sidebar.dispose();
    footer.dispose();
    removePanel();
    removeScreen();
    live.dispose();
  };
}
