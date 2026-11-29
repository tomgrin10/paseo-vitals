import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

for (const scenario of ["success", "ps-failure", "partial-environment", "missing-commands"]) {
  test(`Darwin dashboard and agent tree: ${scenario}`, () => {
    const result = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-", new URL("../server/collect.ts", import.meta.url).href, scenario], {
      encoding: "utf8",
      input: `
        import assert from "node:assert/strict";
        import childProcess from "node:child_process";
        import { promises as fs } from "node:fs";
        import os from "node:os";
        import { syncBuiltinESMExports } from "node:module";
        import { promisify } from "node:util";

        const scenario = process.argv[3];
        const GiB = 1024 ** 3;
        Object.defineProperty(process, "platform", { value: "darwin" });
        delete process.env.PASEO_VITALS_FIXTURE;
        process.env.PATH = "/usr/bin";
        let now = 1000000;
        Date.now = () => now;
        os.totalmem = () => 32 * GiB;
        os.freemem = () => 0.25 * GiB;
        os.homedir = () => "/home/user";
        os.hostname = () => "dev-box";
        os.type = () => "Darwin";
        os.release = () => "25.0.0";
        os.cpus = () => [{ model: "Example CPU", times: { user: now / 20, idle: now * 3 / 20, sys: 0, nice: 0, irq: 0 } }];
        const disks = [];
        fs.statfs = async path => {
          disks.push(path);
          return { blocks: 1000, bavail: 400, bfree: 500, bsize: 1024 };
        };
        let processReads = 0;
        let dockerReads = 0;
        const rootPid = 900001;
        const childPid = 900002;
        const outsidePid = 900003;
        const rootCommand = "agent --task PASEO_AGENT_ID=from-argument";
        const commands = [
          process.ppid + " runtime", process.pid + " node plugin.js",
          rootPid + " " + rootCommand, childPid + " worker",
        ].join("\\n");
        const expanded = [
          process.ppid + " runtime HOME=/home/user",
          process.pid + " node plugin.js HOME=/home/user",
          rootPid + " " + rootCommand + " HOME=/home/user PASEO_AGENT_ID=agent-a PRIVATE_VALUE=fixture-only",
          childPid + " worker HOME=/home/user",
        ].join("\\n");
        const exec = () => { throw new Error("Expected promisified exec"); };
        exec[promisify.custom] = async (command, args, options) => {
          if (command === "memory_pressure") return { stdout: "System-wide memory free percentage: 42%" };
          if (command === "sysctl") return { stdout: "total = 1024.00M used = 0.00M free = 1024.00M" };
          if (command === "docker") {
            dockerReads++;
            for (const directory of ["/usr/local/bin", "/opt/homebrew/bin", "/home/user/.docker/bin"]) assert.ok(options.env.PATH.split(":").includes(directory));
            return { stdout: args[0] === "stats" ? JSON.stringify({ ID: "demo", Name: "example-app", MemUsage: "1MiB / 1GiB", CPUPerc: "2%" }) : JSON.stringify({ ID: "demo", State: "running" }) };
          }
          assert.equal(command, "ps");
          if (args[0] === "-axww") {
            processReads++;
            if (scenario === "ps-failure") throw new Error("ps unavailable");
            const next = now > 1000000;
            return { stdout: [
              process.ppid + " 1 8192 0:01.00 runtime",
              process.pid + " " + process.ppid + " 4096 0:01.00 node",
              rootPid + " " + process.ppid + " 32768 " + (next ? "0:02.00" : "0:01.00") + " /usr/local/bin/agent",
              childPid + " " + rootPid + " 4096 " + (next ? "0:00.60" : "0:00.10") + " /usr/local/bin/worker",
              outsidePid + " 1 1000 0:01.00 unrelated",
            ].join("\\n") };
          }
          assert.ok(!args.at(-1).split(",").includes(String(outsidePid)), "read environments only for Paseo descendants");
          if (args[0] === "-ww") {
            if (scenario === "missing-commands") throw new Error("argv unavailable");
            return { stdout: commands };
          }
          assert.equal(args[0], "-Eww");
          if (scenario === "partial-environment") throw Object.assign(new Error("process exited"), { stdout: expanded });
          return { stdout: expanded };
        };
        childProcess.execFile = exec;
        syncBuiltinESMExports();

        const { collectVitals, collectAgentTree } = await import(process.argv[2]);
        const agents = [{ id: "agent-a", workspaceId: "workspace-a", title: "Example task", provider: "codex", status: "running" }];
        const snapshot = await collectVitals(agents);
        const tree = await collectAgentTree("agent-a");
        assert.equal(processReads, 1, "the agent panel reuses the dashboard's process cache");
        assert.equal(dockerReads, 2, "the agent panel never starts Docker");
        assert.equal(snapshot.memory.availableBytes, Math.round(32 * GiB * 0.42));
        assert.equal(snapshot.disk.path, "/System/Volumes/Data");
        assert.equal(snapshot.disk.usedBytes, 600 * 1024);
        assert.deepEqual(disks, ["/System/Volumes/Data"]);
        assert.equal(snapshot.docker.containers[0].name, "example-app");
        assert.ok(!snapshot.warnings.some(w => w.includes("need a Linux")));
        assert.ok(!tree.warnings.some(w => w.includes("needs a Linux")));
        for (const value of ["from-argument", "PRIVATE_VALUE", "fixture-only", "/usr/local/bin/agent"]) assert.ok(!JSON.stringify({ snapshot, tree }).includes(value));
        if (scenario === "ps-failure") {
          assert.equal(snapshot.paseo.processCount, 0);
          assert.ok(snapshot.warnings.some(w => w.includes("could not be identified")));
        } else if (scenario === "missing-commands") {
          assert.equal(snapshot.paseo.agents.length, 0, "unreadable argv must fail closed");
        } else {
          assert.equal(snapshot.paseo.daemonPid, process.ppid, "unnamed macOS daemon uses the plugin's parent");
          assert.equal(snapshot.paseo.agents[0].id, "agent-a");
          assert.equal(snapshot.paseo.agents[0].workspaceId, "workspace-a");
          assert.equal(tree.rssBytes, 36 * 1024 ** 2);
          assert.deepEqual(tree.processes.map(p => [p.pid, p.depth]), [[rootPid, 0], [childPid, 1]]);
          now += 5000;
          const next = await collectVitals(agents);
          assert.equal(next.paseo.agents[0].cpuPercent, 30);
          assert.equal(next.host.cpuUsagePercent, 25);
        }
      `,
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  });
}
