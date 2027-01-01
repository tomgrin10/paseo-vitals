# Vitals

**How is this machine doing, and who is using it?**

Live CPU, RAM and disk meters for the machine running Paseo, a dashboard that splits the RAM in use between your
agents, Paseo, Docker and everything else, and a warning on the composer before RAM or disk runs out.

## What it does

- **Sidebar meters.** CPU, RAM and disk at the bottom of the sidebar, amber at 90% and red at 95% (on macOS, RAM
  follows the system's memory pressure). Click them for the last five minutes of each.
- **Host vitals.** One sentence on whether the machine is coping, then CPU, RAM, swap and disk; where the RAM goes;
  agents ranked by memory with CPU and process count; Docker containers; and the largest processes on the host.
- **An agent's processes.** A panel next to any agent with its process tree, memory and CPU per process.
- **A warning before it runs out.** At 90%, every open agent's composer gets a pill such as **RAM 95% · Disk 94%** that
  names what is using the most RAM. With Follow-up installed, 95% shows once in its Needs you instead.
- **When a plugin stops.** An enabled Paseo plugin that stopped and isn't back after three minutes shows on the sidebar
  row and on Host vitals with its last log line and a **Reload** button, and you get one notification. Needs Paseo 0.23.
  If Vitals itself stops, nobody tells you.
- **For agents.** `vitals_host_snapshot` gives an agent the same snapshot: host, agents, Docker containers and
  processes, never environment variables or command lines. `vitals_reload_plugin` lists stopped plugins and reloads one,
  and tells the agent to ask you first. Set the agent label `plugin-tools/enabled` to `"false"` to
  turn them off.
- Turn the sidebar row, the meters or the composer warning off in **Settings → Plugins → Vitals → Display**.

## What it never does on its own

Vitals only watches. It never stops, changes or restarts a process or a container, and it reloads a plugin
only when you or your agent asks. From process environments it keeps
only `PASEO_AGENT_ID`, to attribute memory to agents; command lines and other environment values never reach the app.

## Requirements

Paseo 0.14 or newer. Per-process and per-agent detail on Linux and macOS; Windows hosts show host totals. Docker figures
need the `docker` command for the daemon's user and are optional. Noticing stopped plugins needs Paseo 0.23 or newer.
