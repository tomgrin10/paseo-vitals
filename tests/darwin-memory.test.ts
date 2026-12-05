import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("Darwin memory separates free pages from reclaimable headroom, reads the kernel pressure level, and degrades gracefully", () => {
  // Isolate platform and built-in mocks from the Linux collector and other test files.
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-", new URL("../server/collect.ts", import.meta.url).href], {
    encoding: "utf8",
    input: `
      import assert from "node:assert/strict";
      import childProcess from "node:child_process";
      import os from "node:os";
      import { syncBuiltinESMExports } from "node:module";
      import { promisify } from "node:util";

      const GiB = 1024 ** 3;
      Object.defineProperty(process, "platform", { value: "darwin" });
      os.totalmem = () => 32 * GiB;
      os.freemem = () => 0.25 * GiB;
      let mode = "healthy";
      const calls = [];
      const exec = () => { throw new Error("Expected promisified exec"); };
      exec[promisify.custom] = async (command, args) => {
        calls.push([command, args]);
        if (command === "memory_pressure") {
          if (mode === "missing") throw new Error("unavailable");
          return { stdout: mode === "malformed" ? "unexpected output" : "System-wide memory free percentage: 42%" };
        }
        assert.equal(command, "sysctl");
        if (mode === "swap-missing") throw new Error("unavailable");
        const swap = "total = 4096.00M used = 512.50M free = 3583.50M (encrypted)";
        // An older kernel without the pressure OID: sysctl exits non-zero but still prints swap.
        if (mode === "level-unknown") throw Object.assign(new Error("unknown oid"), { stdout: swap + "\\n" });
        return { stdout: "2\\n" + swap + "\\n" };
      };
      childProcess.execFile = exec;
      syncBuiltinESMExports();

      const { readMemory } = await import(process.argv[2]);
      const memory = await readMemory();
      assert.equal(memory.freeBytes, 0.25 * GiB);
      assert.equal(memory.availableBytes, Math.round(32 * GiB * 0.42));
      assert.equal(memory.usedBytes, 32 * GiB - memory.availableBytes);
      assert.equal(memory.swapTotalBytes, 4 * GiB);
      assert.equal(memory.swapUsedBytes, 512.5 * 1024 ** 2);
      assert.equal(memory.pressureLevel, 2);
      assert.deepEqual(calls, [["memory_pressure", ["-Q"]], ["sysctl", ["-n", "kern.memorystatus_vm_pressure_level", "vm.swapusage"]]]);

      mode = "level-unknown";
      const noLevel = await readMemory();
      assert.equal("pressureLevel" in noLevel, false);
      assert.equal(noLevel.swapTotalBytes, 4 * GiB, "swap still counts when sysctl exits non-zero");

      for (mode of ["missing", "malformed"]) {
        const fallback = await readMemory();
        assert.equal(fallback.availableBytes, 0.25 * GiB);
        assert.equal(fallback.freeBytes, 0.25 * GiB);
        assert.equal(fallback.usedBytes, 31.75 * GiB);
        assert.equal(fallback.pressureLevel, 2, "a failed percentage tool must not discard the kernel warning");
        assert.equal(fallback.swapTotalBytes, 4 * GiB, "independent swap readings survive too");
      }
      mode = "swap-missing";
      const withoutSwap = await readMemory();
      assert.equal(withoutSwap.availableBytes, memory.availableBytes);
      assert.equal(withoutSwap.swapTotalBytes, 0);
      assert.equal(withoutSwap.swapUsedBytes, 0);
    `,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
