import os from "node:os";

import { share } from "../shared/pressure.ts";
import { PULSE_HISTORY, type PulseSample, type VitalsPulse } from "../shared/vitals.ts";
import type { StoppedPlugin } from "../shared/stopped.ts";
import { percent, readDisk, readMemory, readSystemCpu } from "./collect.ts";
import { fixture } from "./fixture.ts";

export const PULSE_INTERVAL_MS = 5_000;
export { PULSE_HISTORY };
/** Nobody has asked for this long: stop sampling and forget the history. */
export const PULSE_IDLE_MS = 60_000;
/** Disk usage moves slowly; no need to ask the kernel every five seconds. */
const DISK_INTERVAL_MS = 30_000;

type Memory = Awaited<ReturnType<typeof readMemory>>;
type Disk = Awaited<ReturnType<typeof readDisk>>;

export interface PulseClock {
  now(): number;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

const systemClock: PulseClock = {
  now: () => Date.now(),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export interface PulseSource {
  cpu(): Promise<{ totalTicks: number; idleTicks: number }>;
  memory(): Promise<Memory>;
  disk(): Promise<Disk>;
}

const systemSource: PulseSource = { cpu: readSystemCpu, memory: readMemory, disk: readDisk };

/**
 * The light sampler behind the meters: two small /proc reads every five seconds, and only while
 * someone is reading. It starts on the first read and stops a minute after the last one, so a
 * closed app costs nothing.
 */
export interface PulseHooks {
  /** Each reading as it is taken (and each one an RPC read returns). */
  observe?(pulse: VitalsPulse): void;
  /** Sampling stopped: nobody is looking, so nothing new is known. */
  stopped?(): void;
  /** Item keys Follow-up shows in Needs you, carried on every reading. */
  inbox?(): readonly string[];
  /** Plugins that stopped and didn't come back; left off the reading when there are none. */
  stoppedPlugins?(): readonly StoppedPlugin[];
}

export function createPulse(source: PulseSource = systemSource, clock: PulseClock = systemClock, hooks: PulseHooks = {}) {
  let timer: unknown = null;
  let lastRead = 0;
  let history: PulseSample[] = [];
  let previousCpu: { totalTicks: number; idleTicks: number } | null = null;
  let memory: Memory | null = null;
  let disk: Disk | null = null;
  let diskAt = 0;
  let cpuPercent: number | null = null;
  let ticking: Promise<void> | null = null;

  const watchers = new Set<(pulse: VitalsPulse) => void>();
  /** No subscriber, and no RPC read for a minute: nobody is looking. */
  const idle = (now: number) => watchers.size === 0 && now - lastRead > PULSE_IDLE_MS;

  const tick = async () => {
    const now = clock.now();
    if (idle(now)) return stop();
    const [cpu, nextMemory] = await Promise.all([source.cpu(), source.memory()]);
    if (!disk || now - diskAt >= DISK_INTERVAL_MS) {
      disk = await source.disk();
      diskAt = now;
    }
    memory = nextMemory;
    if (previousCpu) {
      const total = cpu.totalTicks - previousCpu.totalTicks;
      const idle = cpu.idleTicks - previousCpu.idleTicks;
      cpuPercent = total > 0 ? percent((1 - idle / total) * 100) : cpuPercent;
    }
    previousCpu = cpu;
    history.push({
      at: now,
      cpuPercent,
      memoryPercent: share(memory.usedBytes, memory.totalBytes),
      swapPercent: share(memory.swapUsedBytes, memory.swapTotalBytes),
      ...(memory.pressureLevel === undefined ? {} : { pressureLevel: memory.pressureLevel }),
    });
    if (history.length > PULSE_HISTORY) history = history.slice(-PULSE_HISTORY);
  };

  const step = () => {
    ticking ??= tick().catch(() => undefined).finally(() => { ticking = null; });
    return ticking;
  };

  /** Each sample, to every subscriber, as soon as it is taken. */
  const sampleAndPush = async () => {
    await step();
    if (timer === null || watchers.size === 0) return;
    const next = await current();
    hooks.observe?.(next);
    for (const listener of [...watchers]) listener(next);
  };

  const start = async () => {
    if (timer !== null) return;
    timer = clock.setInterval(() => void sampleAndPush(), PULSE_INTERVAL_MS);
    await step();
  };

  async function current(): Promise<VitalsPulse> {
    const gone = hooks.stoppedPlugins?.() ?? [];
    const extra = { ...(hooks.inbox ? { inbox: [...hooks.inbox()] } : {}), ...(gone.length ? { stopped: [...gone] } : {}) };
    const staged = fixture();
    if (staged) return { ...staged.pulse(), ...extra };
    const m = memory ?? await source.memory();
    const d = disk ?? await source.disk();
    const [one = 0, five = 0, fifteen = 0] = os.loadavg();
    return {
      capturedAt: new Date(history.at(-1)?.at ?? clock.now()).toISOString(),
      hostname: os.hostname(),
      uptimeSeconds: os.uptime(),
      logicalCores: Math.max(1, os.cpus().length),
      loadAverage: [one, five, fifteen],
      cpuPercent,
      memory: {
        totalBytes: m.totalBytes,
        usedBytes: m.usedBytes,
        availableBytes: m.availableBytes,
        swapTotalBytes: m.swapTotalBytes,
        swapUsedBytes: m.swapUsedBytes,
        ...(m.pressureLevel === undefined ? {} : { pressureLevel: m.pressureLevel }),
      },
      disk: d,
      intervalMs: PULSE_INTERVAL_MS,
      history: [...history],
      ...extra,
    };
  }

  function stop() {
    if (timer !== null) { clock.clearInterval(timer); hooks.stopped?.(); }
    timer = null;
    history = [];
    previousCpu = null;
    cpuPercent = null;
  }

  return {
    get running() { return timer !== null; },
    /** One reading for an RPC caller (Paseo 0.15, or a manual refresh); keeps sampling for a minute. */
    async read(): Promise<VitalsPulse> {
      if (fixture()) { const staged = await current(); hooks.observe?.(staged); return staged; }
      lastRead = clock.now();
      if (timer === null) await start();
      else if (ticking) await ticking;
      const next = await current();
      hooks.observe?.(next);
      return next;
    },
    /** Pushes the current reading to every subscriber now (Follow-up just took or dropped an item). */
    async pushNow(): Promise<void> {
      if (watchers.size === 0) return;
      const next = await current();
      for (const listener of [...watchers]) listener(next);
    },
    /**
     * A subscriber (Paseo 0.16 `vitals.pulse-stream`): gets a reading now and one per sample while
     * it stays. The sampler never idles out under a subscriber; when the last one leaves it stops
     * at once, unless an RPC read in the last minute still wants it.
     */
    watch(listener: (pulse: VitalsPulse) => void): () => void {
      watchers.add(listener);
      void (async () => {
        if (!fixture()) { if (timer === null) await start(); else if (ticking) await ticking; }
        else if (timer === null) timer = clock.setInterval(() => void sampleAndPush(), PULSE_INTERVAL_MS);
        if (watchers.has(listener)) { const next = await current(); hooks.observe?.(next); listener(next); }
      })().catch(() => undefined);
      return () => {
        if (!watchers.delete(listener)) return;
        if (idle(clock.now())) stop();
      };
    },
    get watching() { return watchers.size; },
    stop,
  };
}
