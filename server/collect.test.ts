import assert from "node:assert/strict";
import test from "node:test";

import {
  parseByteSize,
  parseCpuTime,
  parsePsAgentIds,
  parsePsProcesses,
  parseDarwinSwapUsage,
  parseMeminfo,
  parseMemoryPressureFreePercent,
  parsePressureLevel,
} from "./collect.ts";

test("parseByteSize handles Docker's binary units", () => {
  assert.equal(parseByteSize("341.2MiB"), 357_774_131);
  assert.equal(parseByteSize("3.929GiB"), 4_218_731_626);
  assert.equal(parseByteSize("0B"), 0);
  assert.equal(parseByteSize("not a size"), 0);
});

test("parseMeminfo exposes available, cache, anonymous, and swap usage", () => {
  const memory = parseMeminfo([
    "MemTotal:       1000000 kB",
    "MemFree:         100000 kB",
    "MemAvailable:    400000 kB",
    "Buffers:          10000 kB",
    "Cached:          200000 kB",
    "SReclaimable:     20000 kB",
    "AnonPages:       300000 kB",
    "Shmem:            10000 kB",
    "SwapTotal:       500000 kB",
    "SwapFree:        350000 kB",
  ].join("\n"));
  assert.equal(memory.usedBytes, 600_000 * 1024);
  assert.equal(memory.cacheBytes, 230_000 * 1024);
  assert.equal(memory.anonymousBytes, 310_000 * 1024);
  assert.equal(memory.swapUsedBytes, 150_000 * 1024);
});

test("parseMemoryPressureFreePercent reads quiet memory_pressure output", () => {
  const text = [
    "The system has 34359738368 (2097152 pages with a page size of 16384).",
    "System-wide memory free percentage: 42%",
  ].join("\n");
  assert.equal(parseMemoryPressureFreePercent(text), 42);
  assert.equal(parseMemoryPressureFreePercent("no gauge here"), null);
});

test("parsePressureLevel reads the first line of sysctl and accepts only 1, 2 and 4", () => {
  const swap = "total = 4096.00M  used = 512.50M  free = 3583.50M  (encrypted)";
  assert.equal(parsePressureLevel(`1\n${swap}\n`), 1);
  assert.equal(parsePressureLevel(`2\n${swap}\n`), 2);
  assert.equal(parsePressureLevel(`4\n${swap}\n`), 4);
  assert.equal(parsePressureLevel(`${swap}\n`), null, "no level line when the OID is unknown");
  assert.equal(parsePressureLevel("3"), null);
  assert.equal(parsePressureLevel(""), null);
});

test("parseDarwinSwapUsage reads vm.swapusage", () => {
  const text = "total = 4096.00M  used = 3052.69M  free = 1043.31M  (encrypted)";
  assert.deepEqual(parseDarwinSwapUsage(text), {
    swapTotalBytes: 4096 * 1024 ** 2,
    swapUsedBytes: Math.round(3052.69 * 1024 ** 2),
  });
  assert.equal(parseDarwinSwapUsage(""), null);
});

test("parseCpuTime handles ps time formats", () => {
  assert.equal(parseCpuTime("0:01.23"), 123);
  assert.equal(parseCpuTime("125:00.50"), 750_050);
  assert.equal(parseCpuTime("1-02:03:04"), 9_378_400);
  assert.equal(parseCpuTime("bogus"), 0);
});

test("parsePsProcesses reads macOS ps rows with spaced executable paths", () => {
  const rows = parsePsProcesses([
    "  1     0   9216   0:30.10 /sbin/launchd",
    "38235   1 786636  12:01.00 /Applications/Paseo.app/Contents/MacOS/Paseo Helper",
  ].join("\n"));
  assert.deepEqual(rows[1], {
    pid: 38235,
    ppid: 1,
    name: "Paseo Helper",
    rssBytes: 786_636 * 1024,
    cpuTicks: 72_100,
    agentId: null,
  });
});

test("parsePsAgentIds keeps only the agent ID from ps -E output", () => {
  const ids = parsePsAgentIds([
    "  101 node agent.js HOME=/home/user PASEO_AGENT_ID=abc-123 SECRET=x",
    "  102 node other.js HOME=/home/user",
  ].join("\n"), "101 node agent.js\n102 node other.js");
  assert.deepEqual([...ids], [[101, "abc-123"]]);
});

test("parsePsAgentIds excludes argv tokens and rejects ambiguous or changed process output", () => {
  const command = "node app.js --message PASEO_AGENT_ID=from-argument";
  assert.deepEqual([...parsePsAgentIds(`101 ${command} HOME=/home/user PASEO_AGENT_ID=real-env`, `101 ${command}`)], [[101, "real-env"]]);
  assert.equal(parsePsAgentIds(`101 ${command} HOME=/home/user`, `101 ${command}`).size, 0);
  assert.equal(parsePsAgentIds("101 node new.js PASEO_AGENT_ID=real-env", "101 node old.js").size, 0);
  assert.equal(parsePsAgentIds("101 node app.js PASEO_AGENT_ID=real-env", "").size, 0);
  assert.equal(parsePsAgentIds("101 node app.js PASEO_AGENT_ID=one PASEO_AGENT_ID=two", "101 node app.js").size, 0);
});
