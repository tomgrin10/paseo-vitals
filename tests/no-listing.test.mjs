/**
 * `client-reads-host-state`: on a Paseo 0.20+ host (declarative composer pill items and replica-backed client state),
 * opening the app sends no agent or workspace listing from Vitals' client bundle, even with RAM nearly full and the
 * pressure pill on, the one case that used to open an `agents.list` observation. The pill still lands on each live
 * session on screen, from the host's own state.
 *
 * The real `index.client.tsx` is bundled with esbuild and run against a fake host that counts every listing.
 */
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Effects run at once; their cleanups are kept per mounted item so the test can unmount it. */
let effects = null;
function mount(fn) {
  const previous = effects;
  effects = [];
  try {
    return { tree: fn(), cleanups: effects };
  } finally {
    effects = previous;
  }
}
const unmount = (mounted) => {
  for (const cleanup of mounted.cleanups.splice(0)) if (typeof cleanup === "function") cleanup();
};
const element = (type, props) => ({ type, props });
const react = {
  useCallback: (fn) => fn,
  useState: (initial) => [typeof initial === "function" ? initial() : initial, () => undefined],
  useMemo: (fn) => fn(),
  useRef: (value) => ({ current: value }),
  useEffect: (fn) => { effects?.push(fn()); },
  useLayoutEffect: (fn) => void fn(),
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  createElement: (type, props, ...children) => element(type, { ...props, children }),
  Fragment: "Fragment",
};

/** The host's replica: what `useAgent` / `useAgents` read. Invented agents. */
const replica = {
  agents: [
    { id: "agent-1", workspaceId: "ws-1", status: "idle" },
    { id: "agent-2", workspaceId: "ws-1", status: "running" },
    { id: "agent-3", workspaceId: "ws-2", status: "closed" },
    { id: "agent-4", workspaceId: "ws-3", status: "idle" },
  ],
};
const stateHooks = {
  useAgent(agentId, selector) {
    const agent = replica.agents.find((a) => a.id === agentId) ?? null;
    return agent === null ? null : selector ? selector(agent) : agent;
  },
  useAgents: (query = {}) => replica.agents.filter((a) => (query.where ? query.where(a) : true)).map((a) => ({ kind: "agent", id: a.id })),
};

function stubs(hostState) {
  return {
    react,
    "react/jsx-runtime": { Fragment: "Fragment", jsx: element, jsxs: element },
    "react-native": { View: "View", Text: "Text", Pressable: "Pressable", Platform: { OS: "web" }, StyleSheet: { create: (s) => s }, Dimensions: { get: () => ({ width: 390, height: 800 }) } },
    "@tanstack/react-query": {},
    "@getpaseo/plugin": { defineRpc: (d) => d, defineSettings: (d) => d, settingsRpc: (id) => ({ read: { name: `settings.${id}.read` } }) },
    "@getpaseo/plugin/client": hostState ? stateHooks : {},
    "@getpaseo/plugin/client/ui": new Proxy({}, { get: (_t, name) => (name === "__esModule" ? false : () => null) }),
  };
}

async function loadContribute(hostState) {
  const entry = resolve(ROOT, ".no-listing.entry.ts");
  writeFileSync(entry, `export { default } from "./index.client";\n`);
  try {
    const modules = stubs(hostState);
    const built = await esbuild.build({
      entryPoints: [entry], bundle: true, write: false, format: "cjs", platform: "neutral", target: "es2022",
      jsx: "automatic", external: [...Object.keys(modules), "zod"], absWorkingDir: ROOT, logLevel: "silent",
    });
    const module = { exports: {} };
    new Function("require", "module", "exports", built.outputFiles[0].text)((id) => {
      if (id === "zod") return require("zod");
      if (!(id in modules)) throw new Error(`Module "${id}" is not available in plugin client code`);
      return modules[id];
    }, module, module.exports);
    return module.exports.default;
  } finally {
    rmSync(entry, { force: true });
  }
}

const GB = 1024 ** 3;
/** An invented host with RAM nearly full. */
const pulse = () => ({
  capturedAt: new Date().toISOString(), hostname: "dev-box", uptimeSeconds: 1000, logicalCores: 8, loadAverage: [1, 1, 1], cpuPercent: 20,
  memory: { totalBytes: 16 * GB, usedBytes: 15.7 * GB, availableBytes: 0.3 * GB, swapTotalBytes: 0, swapUsedBytes: 0 },
  disk: { path: "/", totalBytes: 100 * GB, usedBytes: 40 * GB, availableBytes: 60 * GB },
  intervalMs: 5000, history: [], inbox: [],
});

/** A host that counts every listing a plugin sends; `pillItems` only on 0.20+. */
function createHost({ pillItems }) {
  const host = { sent: [], pills: new Map(), items: [], removedItems: 0 };
  const listing = (name) => async () => {
    host.sent.push(name);
    return { entries: [], pageInfo: { hasMore: false, nextCursor: null }, subscription: { subscribe: () => () => undefined, async release() {} } };
  };
  const cleanup = () => () => undefined;
  host.client = {
    paseo: {
      agents: { list: listing("agents.list"), subscribe() { host.sent.push("agents.subscribe"); return () => undefined; } },
      workspaces: { list: listing("workspaces.list"), subscribe() { host.sent.push("workspaces.subscribe"); return () => undefined; } },
    },
    async rpc(contract) {
      if (contract.name === "vitals.pulse") return pulse();
      if (contract.name === "settings.display.read") return { status: "ready", revision: "1", values: { showSidebar: true, showFooter: true, showPressurePill: true } };
      throw new Error(`unexpected rpc ${contract.name}`);
    },
    addScreen: cleanup, addAgentPanel: cleanup, addSidebarHeaderItem: cleanup, addSidebarFooterItem: cleanup,
    addCommandCenterItem: cleanup, addSettingsScreen: cleanup, openScreen() {}, openPanel() {},
    addComposerPill(contribution) {
      const pill = { ...contribution, button: { ...contribution.button } };
      host.pills.set(contribution.agentId, pill);
      return {
        update(patch) { Object.assign(pill.button, patch); },
        remove() { if (host.pills.get(contribution.agentId) === pill) host.pills.delete(contribution.agentId); },
      };
    },
    ...(pillItems ? {
      addComposerPillItem(contribution) {
        host.items.push(contribution);
        return () => { host.removedItems += 1; };
      },
    } : {}),
  };
  return host;
}

const mountItem = (Item, agentId, workspaceId) =>
  mount(() => Item({ theme: { colors: {} }, layout: { compact: true, platform: "web" }, workspaceId, agentId, openScreen() {}, openPopover() {} }));

test("Paseo 0.20+: opening the app under RAM pressure sends no listing; pills come from host state", async () => {
  const contribute = await loadContribute(true);
  const host = createHost({ pillItems: true });
  const stop = contribute(host.client);
  try {
    await wait(100);
    assert.deepEqual(host.sent, [], "no agent or workspace listing on mount");
    assert.equal(host.items.length, 1, "one pill item while the warning can show");
    const Item = host.items[0].Component;

    // The host mounts the item per visible agent tab; agent-4 is never on screen.
    const on1 = mountItem(Item, "agent-1", "ws-1");
    const on2 = mountItem(Item, "agent-2", "ws-1");
    const on3 = mountItem(Item, "agent-3", "ws-2");
    assert.equal(on1.tree, null, "the item itself draws nothing");
    assert.deepEqual([...host.pills.keys()].sort(), ["agent-1", "agent-2"], "a pill on each live session on screen, none on a closed one");
    const pill = host.pills.get("agent-1");
    assert.equal(pill.workspaceId, "ws-1");
    assert.equal(pill.button.behavior.kind, "popover");
    assert.match(pill.button.title, /RAM/, "the phone sheet title is the live headline");

    const second = mountItem(Item, "agent-1", "ws-1");
    unmount(second);
    assert.ok(host.pills.has("agent-1"), "a second pane leaving keeps the first pane's pill");
    unmount(on1);
    assert.ok(!host.pills.has("agent-1"), "a session leaving the screen loses its pill");

    assert.deepEqual(host.sent, [], "no listing while pills come and go");
    unmount(on2);
    unmount(on3);
  } finally {
    stop();
  }
  assert.equal(host.removedItems, 1, "cleanup removes the pill item");
  assert.equal(host.pills.size, 0, "no pill left after cleanup");
  assert.deepEqual(host.sent, [], "no listing on cleanup");
});

test("older hosts keep the agent directory, opened only because a warning shows", async () => {
  const contribute = await loadContribute(false);
  const host = createHost({ pillItems: false });
  const stop = contribute(host.client);
  try {
    await wait(100);
    assert.equal(host.sent.filter((name) => name === "agents.list").length, 1, "the fallback opens one owned observation");
    assert.equal(host.sent.includes("workspaces.list"), false);
  } finally {
    stop();
  }
});
