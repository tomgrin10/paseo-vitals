import assert from "node:assert/strict";
import test from "node:test";

import { compositionOf } from "../shared/composition.ts";
import { diskPercent, kernelLevel, levelOf, pressureHeadline, pressureLabel, pressureOf, ramLevel, swapLevel, swapMatters } from "../shared/pressure.ts";

const GiB = 1024 ** 3;
const input = (ram: number, disk: number, swap = 0, swapTotal = 4 * GiB) => ({
  memory: { totalBytes: 100 * GiB, usedBytes: ram * GiB, swapTotalBytes: swapTotal, swapUsedBytes: (swap / 100) * swapTotal },
  disk: { usedBytes: disk * GiB, availableBytes: (100 - disk) * GiB },
});

test("levels: CPU warns but never turns critical; RAM and disk at 90/95", () => {
  assert.equal(levelOf("cpu", 100), "warning");
  assert.equal(levelOf("cpu", null), "ok");
  assert.equal(levelOf("ram", 89.4), "ok");
  assert.equal(levelOf("ram", 94.7), "critical", "shown as 95%, so judged as 95%");
  assert.equal(levelOf("ram", 90), "warning");
  assert.equal(levelOf("disk", 95), "critical");
});

test("a healthy host has no pressure and says so plainly", () => {
  const pressure = pressureOf(input(62, 48, 99));
  assert.deepEqual(pressure, { level: "ok", items: [] });
  assert.equal(pressureHeadline(pressure), "Running fine");
});

test("full swap alone is normal on Linux; it counts only while RAM is tight", () => {
  assert.equal(pressureOf(input(70, 10, 99)).level, "ok");
  const tight = pressureOf(input(91, 10, 99));
  assert.deepEqual(tight.items.map((item) => item.resource), ["swap", "ram"]);
  assert.equal(pressureHeadline(tight), "RAM is almost out");
});

test("macOS: the kernel memory-pressure level, not the used share, decides RAM and swap", () => {
  const mac = (ram: number, swap: number, pressureLevel: number) => {
    const base = input(ram, 10, swap);
    return { ...base, memory: { ...base.memory, pressureLevel } };
  };
  assert.equal(kernelLevel(undefined), null);
  assert.equal(kernelLevel(1), "ok");
  assert.equal(kernelLevel(2), "warning");
  assert.equal(kernelLevel(4), "critical");
  for (const invalid of [0, 3, 2.5, 8, Number.NaN]) assert.equal(kernelLevel(invalid), null);
  // Activity Monitor can show 92% used in the green: no warning while the kernel says normal.
  assert.deepEqual(pressureOf(mac(92, 99, 1)), { level: "ok", items: [] });
  // The kernel warns at 70% used: RAM warns, and swap counts even below 85%.
  const warn = pressureOf(mac(70, 85, 2));
  assert.equal(warn.level, "warning");
  assert.deepEqual(warn.items.map((item) => item.resource), ["swap", "ram"]);
  assert.equal(pressureHeadline(warn), "RAM is running low");
  assert.equal(pressureOf(mac(75, 10, 4)).level, "critical");
  assert.equal(pressureHeadline(pressureOf(mac(75, 10, 4))), "RAM is almost out");
  assert.equal(ramLevel(92, undefined), "warning", "hosts without a kernel level keep the 90/95 lines");
  assert.equal(swapMatters(70, 2), true);
  assert.equal(swapMatters(92, 1), false);
  assert.equal(swapMatters(86, undefined), true);
  // macOS grows swap on demand: 96% swap at kernel warning stays a warning, never "almost out".
  const fullSwap = pressureOf(mac(70, 96, 2));
  assert.equal(fullSwap.level, "warning");
  assert.equal(pressureHeadline(fullSwap), "RAM is running low");
  assert.equal(swapLevel(96, 70, 2), "warning");
  assert.equal(swapLevel(96, 70, 4), "critical");
  assert.equal(swapLevel(96, 92, 1), "ok");
  assert.equal(swapLevel(96, 92, undefined), "critical", "hosts without a kernel level keep the 85% rule");
});

test("labels and headlines name the worst resources first", () => {
  const both = pressureOf(input(94.6, 96.2));
  assert.equal(both.level, "critical");
  assert.equal(pressureLabel(both), "Disk 96% · RAM 95%");
  assert.equal(pressureHeadline(both), "Disk and RAM are almost out");
  assert.equal(pressureHeadline(pressureOf(input(91, 10, 0, 0))), "RAM is running low");
  assert.equal(pressureHeadline(pressureOf(input(92, 91))), "RAM and disk are running low");
  assert.equal(pressureLabel(pressureOf(input(99.7, 10, 0, 0))), "RAM 99%");
});

test("disk percent follows df: reserved blocks are neither used nor free", () => {
  assert.equal(diskPercent({ usedBytes: 90, availableBytes: 0 }), 100);
  assert.equal(diskPercent({ usedBytes: 0, availableBytes: 0 }), 0);
});

test("composition splits RAM in use and scales over-counted RSS to fit", () => {
  const base = { memory: { totalBytes: 32 * GiB, usedBytes: 20 * GiB } as never, docker: { available: true, memoryBytes: 4 * GiB } as never };
  const fits = compositionOf({ ...base, paseo: { agentsRssBytes: 10 * GiB, coreRssBytes: 2 * GiB } as never });
  assert.equal(fits.scaled, false);
  assert.deepEqual(fits.segments.map((s) => s.bytes / GiB), [10, 2, 4, 4]);
  const over = compositionOf({ ...base, paseo: { agentsRssBytes: 30 * GiB, coreRssBytes: 6 * GiB } as never });
  assert.equal(over.scaled, true);
  assert.equal(over.segments.reduce((sum, s) => sum + s.bytes, 0), 20 * GiB);
  assert.equal(over.segments.at(-1)!.bytes, 0);
  const noDocker = compositionOf({ ...base, docker: { available: false, memoryBytes: 9 * GiB } as never, paseo: { agentsRssBytes: GiB, coreRssBytes: GiB } as never });
  assert.equal(noDocker.segments.find((s) => s.key === "docker")!.bytes, 0);
});
