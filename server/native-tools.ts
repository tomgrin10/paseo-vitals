import { defineAgentTool, type PluginHandlerContext, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { collectVitals } from "./collect.ts";
import type { PluginWatch } from "./plugin-watch.ts";
import { registerAgentTools } from "./agent-tools.ts";

type Api = PluginHandlerContext["paseo"];
export async function snapshot(paseo: Api, signal?: AbortSignal) {
  const agents: Awaited<ReturnType<Api["agents"]["list"]>>["entries"][number]["agent"][] = [];
  let cursor: string | undefined;
  try {
    do {
      if (signal?.aborted) throw new Error("Tool call cancelled.");
      const page: Awaited<ReturnType<Api["agents"]["list"]>> = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) }, signal });
      agents.push(...page.entries.map(entry => entry.agent));
      cursor = page.pageInfo.nextCursor ?? undefined;
    } while (cursor);
  } catch {
    if (signal?.aborted) throw new Error("Tool call cancelled.");
    // Preserve host metrics and any agent pages already collected.
  }
  return collectVitals(agents);
}
/** Lists stopped plugins, and reloads one only when called again with `confirm`, after the person said yes. */
export function reloadTool(watch: Pick<PluginWatch, "details" | "reload">) {
  return defineAgentTool({
    name: "vitals_reload_plugin",
    description: "Without arguments: list the Paseo plugins that stopped and didn't come back, with their last log line. With `plugin` (an id from that list): say what a reload would do. Reload only after the person agreed, by calling again with confirm: true.",
    input: z.object({ plugin: z.string().min(1).optional(), confirm: z.boolean().optional() }).strict(),
    async execute({ plugin: id, confirm }, { agent }) {
      const plugins = await watch.details();
      if (!id) {
        const text = plugins.length ? plugins.map((p) => `${p.name} (${p.id}) stopped at ${new Date(p.since).toISOString()}${p.log ? `; last log line: ${p.log}` : ""}`).join("\n") : "No plugin has stopped.";
        return { text, structuredContent: { plugins } };
      }
      const plugin = plugins.find((p) => p.id === id);
      if (!plugin) return { text: `${id} isn't stopped, so there's nothing to reload.`, isError: true };
      if (confirm !== true) return { text: `Not reloaded yet. This would reload ${plugin.name}. Open agents, this one included, may restart on their next message. Ask the person, and if they agree call again with confirm: true.`, structuredContent: { plugin, reloaded: false } };
      const result = await watch.reload(id);
      console.log(`[vitals] agent ${agent.id} reloaded plugin ${id}: ${result.ok ? "running" : result.error}`);
      return result.ok
        ? { text: `${plugin.name} is running again.`, structuredContent: { plugin, reloaded: true } }
        : { text: `Couldn't reload ${plugin.name}: ${result.error}`, structuredContent: { plugin, reloaded: false, error: result.error }, isError: true };
    },
  });
}
/** `watch` is null on a Paseo that can't tell Vitals about plugins; the reload tool isn't offered there. */
export function contributeAgentTools(server: PluginServerContext, watch: Pick<PluginWatch, "details" | "reload"> | null = null) {
  return registerAgentTools(server, [defineAgentTool({
    name: "vitals_host_snapshot", description: "Read host CPU, memory, disk, Docker and Paseo process metrics. No environment variables or process command lines are exposed.",
    input: z.object({}).strict(),
    async execute(_, { paseo, signal }) {
      const result = await snapshot(paseo, signal);
      return { text: JSON.stringify(result), structuredContent: result };
    },
  }), ...(watch ? [reloadTool(watch)] : [])]);
}
