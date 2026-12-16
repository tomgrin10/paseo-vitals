/**
 * The pressure pill's agents on Paseo 0.20+, read from the host instead of listed.
 *
 * Paseo keeps every agent in a replica cache it restores on open and mounts a declarative composer pill item
 * (`addComposerPillItem`) on each *visible* agent tab, telling it which agent it is on. So on such a host the pill
 * needs no agent directory: while a warning can show, one pill item is registered; it draws nothing, reads its
 * agent's status with `useAgent` (the host's client state) and reports a live session as on screen. The directory
 * is then exactly the sessions on screen, and `contributePressurePill` keeps one descriptor pill each, as before.
 *
 * The descriptor (`addComposerPill`) is kept on purpose: its `title` updates live with the pressure ("RAM is nearly
 * full") and the host uses it as the phone sheet's title, whereas a pill item's sheet title is its fixed
 * registration title.
 *
 * An older host keeps `client/agents.ts` (an owned `agents.list` observation opened only while a warning shows).
 */
import * as clientApi from "@getpaseo/plugin/client";
import type { PluginClientContext, PluginHostProps } from "@getpaseo/plugin/client";
import { useEffect, type ComponentType } from "react";

import type { AgentDirectory, DirectoryAgent } from "./agents";

interface PillItemProps extends PluginHostProps {
  workspaceId: string;
  agentId: string;
}

type AgentStatus = "initializing" | "idle" | "running" | "error" | "closed";
type UseAgent = <Selection>(agentId: string, selector: (agent: { status: AgentStatus }) => Selection) => Selection | null;
type PillItemHost = PluginClientContext & {
  addComposerPillItem?: (item: { id: string; title: string; Component: ComponentType<PillItemProps> }) => (() => void | Promise<void>);
};

/** 0.20-only exports, read off the module so the 0.14 typings still compile. */
const hostClient = clientApi as unknown as { useAgent?: UseAgent; useAgents?: unknown };

/** Whether this host mounts pill items and lets a plugin read its agents from client state (Paseo 0.20+). */
export function supportsPillItem(client: unknown): boolean {
  return (
    typeof (client as PillItemHost).addComposerPillItem === "function" &&
    typeof hostClient.useAgent === "function" &&
    typeof hostClient.useAgents === "function"
  );
}

/**
 * The agent directory for `contributePressurePill`, made of the live sessions on screen. Sends no request: the pill
 * item is registered only while enabled, and the host mounts it per visible agent tab.
 */
export function visibleAgents(client: PluginClientContext): AgentDirectory {
  const host = client as PillItemHost;
  const useAgent = hostClient.useAgent as UseAgent;
  /** agentId -> where it is and how many mounted items (panes) show it. */
  const shown = new Map<string, { workspaceId: string; mounts: number }>();
  let agents: ReadonlyMap<string, DirectoryAgent> = new Map();
  const listeners = new Set<() => void>();
  let version = 0;
  let removeItem: (() => void | Promise<void>) | null = null;
  let stopped = false;

  const changed = () => {
    agents = new Map([...shown].map(([id, { workspaceId }]) => [id, { workspaceId, closed: false, usedTokens: null, maxTokens: null }]));
    version += 1;
    for (const listener of [...listeners]) listener();
  };

  function show(agentId: string, workspaceId: string): () => void {
    const known = shown.get(agentId);
    if (known && known.workspaceId === workspaceId) known.mounts += 1;
    else shown.set(agentId, { workspaceId, mounts: 1 });
    if (!known || known.workspaceId !== workspaceId) changed();
    return () => {
      const entry = shown.get(agentId);
      if (!entry || entry.workspaceId !== workspaceId) return;
      entry.mounts -= 1;
      if (entry.mounts > 0) return;
      shown.delete(agentId);
      changed();
    };
  }

  function VitalsPillItem({ agentId, workspaceId }: PillItemProps) {
    // A closed session has no composer to put a pill on.
    const live = useAgent(agentId, (agent) => agent.status !== "closed") ?? false;
    useEffect(() => (live ? show(agentId, workspaceId) : undefined), [agentId, workspaceId, live]);
    return null;
  }

  function release() {
    const remove = removeItem;
    removeItem = null;
    void remove?.();
    if (shown.size > 0) {
      shown.clear();
      changed();
    }
  }

  return {
    current: () => agents,
    version: () => version,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setEnabled(enabled) {
      if (stopped || enabled === (removeItem !== null)) return;
      if (enabled) removeItem = host.addComposerPillItem!({ id: "pressure", title: "Host vitals", Component: VitalsPillItem });
      else release();
    },
    async dispose() {
      if (stopped) return;
      stopped = true;
      release();
      listeners.clear();
    },
  };
}
