import assert from "node:assert/strict";
import test from "node:test";

import { newestOf, vitalsPulseStream, wholePulse, type PushedPulse, type VitalsPulse } from "../shared/vitals.ts";

const reading = (samples: number, first = 0): VitalsPulse => ({
  capturedAt: "2026-01-01T00:00:00.000Z", hostname: "dev-box", uptimeSeconds: 1, logicalCores: 8, loadAverage: [1.25, 1.5, 1.75], cpuPercent: 41.123456,
  memory: { totalBytes: 64e9, usedBytes: 31e9, availableBytes: 33e9, swapTotalBytes: 8e9, swapUsedBytes: 1e9 },
  disk: { path: "/", totalBytes: 5e11, usedBytes: 2e11, availableBytes: 3e11, usedPercent: 40 }, intervalMs: 5_000,
  history: Array.from({ length: samples }, (_, n) => ({ at: 1_767_225_600_000 + (first + n) * 5_000, cpuPercent: 41.123456, memoryPercent: 48.4375, swapPercent: 12.5 })),
});
const lastAt = (pulse: VitalsPulse) => pulse.history.at(-1)!.at;

test("small pushes (`pulse-newest`): a full history is sent once, then under 1 KB per sample", () => {
  const first = reading(60);
  assert.equal(newestOf(first, null), first);
  assert.ok(JSON.stringify(first).length > 5_000);
  let shown = first;
  let sent = lastAt(first);
  for (let n = 1; n <= 70; n += 1) {
    const next = reading(60, n);
    const event = vitalsPulseStream.event.parse(newestOf(next, sent));
    assert.ok(JSON.stringify(event).length < 1_024, `${JSON.stringify(event).length} bytes`);
    shown = wholePulse(shown.history, event)!;
    assert.deepEqual(shown, next, "what's shown is what a whole reading would show");
    sent = lastAt(next);
  }
});

test("a gap or a restarted history is sent whole", () => {
  const next = reading(3, 500);
  assert.equal(newestOf(next, 1), next);
  assert.equal(wholePulse([], { ...next, historySince: 1 } as PushedPulse), null);
});
