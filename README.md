<img src="https://raw.githubusercontent.com/tomgrin10/paseo-vitals/main/assets/icon.png" width="80" height="80" alt="Vitals icon">

# Vitals

[![npm version](https://img.shields.io/npm/v/paseo-vitals?style=for-the-badge&color=cb3837)](https://www.npmjs.com/package/paseo-vitals)
[![npm downloads](https://img.shields.io/npm/dm/paseo-vitals?style=for-the-badge&color=cb3837)](https://www.npmjs.com/package/paseo-vitals)
[![Paseo](https://img.shields.io/badge/Paseo-%E2%89%A5%200.14.0-8A63D2?style=for-the-badge)](https://paseo.sh/plugins/tomgrin10/vitals)
[![License](https://img.shields.io/github/license/tomgrin10/paseo-vitals?style=for-the-badge&color=2563eb)](LICENSE)

How is this machine doing, and who is using it? Live CPU, RAM and disk meters sit in the sidebar. The dashboard splits the RAM in use between your agents, Paseo, Docker and everything else. Each agent's process tree is one click away, and a warning appears on the composer before RAM or disk runs out.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/media/vitals-dashboard-light.png">
  <img alt="Host vitals for build-vm, Running fine. CPU, RAM and swap with five minutes of history each, disk at 51%. Memory in use: agents 9.0 GiB, Paseo 1.9 GiB, Docker 2.5 GiB, everything else 6.4 GiB of 20 GiB. Agents ranked by memory with CPU and a process-tree button. The sidebar footer shows CPU 24%, RAM 62% and disk 51% meters" src="docs/media/vitals-dashboard-dark.png">
</picture>

All screenshots use a demo mode with synthetic host data on a local test host, so no real hostnames, processes or containers appear.

## Install

```sh
paseo plugin install npm:paseo-vitals
```

Or press Install on its [plugin page](https://paseo.sh/plugins/tomgrin10/vitals).

## Use

**Sidebar meters.** CPU, RAM and disk stay visible at the bottom of the sidebar. They turn amber at 90% and red at 95%. On macOS, RAM follows the system's own memory-pressure level instead, the one behind Activity Monitor's Memory Pressure graph: amber at warning, red at critical. Click them for the last five minutes of each.

![The footer meters opened into a popover with five minutes of CPU, RAM and swap history and the disk bar, then Open Host vitals and pointing at a CPU column for its reading](docs/media/vitals-flow.gif)

**Host vitals.** Open it from the sidebar row, the meters' popover or ⌘K (Ctrl+K). It updates every five seconds while open and shows:

- one sentence on whether the machine is coping, any plugin that stopped, then CPU, RAM, swap and disk
- where the RAM in use goes: agents, the Paseo daemon and plugins, Docker, and everything else
- agents ranked by memory, with CPU and process count; click one to open it
- Docker containers with CPU, memory, PIDs, network and block I/O, and the largest processes on the host

**An agent's processes.** The tree button on an agent row, or ⌘K **Show this agent's processes** inside an agent, opens a **Vitals** panel next to it: its process tree with memory and CPU per process, and how both moved while the panel was open.

![The Vitals agent panel for Add exponential backoff to invoice retries: 6 processes, 15% of RAM in use, memory and CPU traces, and the tree claude → node → tsserver, vitest → esbuild, and bash, each with CPU and memory](docs/media/vitals-agent-panel.png)

**When RAM or disk runs low.** At 90% (on macOS, for RAM: when the system reports memory pressure), every open agent's composer gets a pill such as **RAM 95% · Disk 94%**, and the sidebar row gets the same chip. The pill names what is using the most RAM, so you know which agent to stop or archive. It goes away when the pressure does.

**With Follow-up.** When RAM or disk passes 95% and Follow-up is installed, it shows once in Follow-up's Needs you instead, and the composer pill and the sidebar row's badge leave that resource to it; the meters and the dashboard still show it. Below 95%, or without Follow-up (or with a version too old for it), the pill and badge work as above.

![The pressure pill RAM 95% · Disk 94% on the composer, opened: RAM and disk are almost out, RAM 95% with 1.7 GiB left, disk 94% with 12 GiB free, and the three agents using the most RAM](docs/media/vitals-pressure.png)

**When a plugin stops.** If an enabled Paseo plugin stops and isn't back after three minutes, the sidebar row names it, Host vitals shows it with the time and its last log line, and you get one Paseo notification, on your phone too if you allow them for Vitals. Tap it to get to the plugin and press **Reload**. Vitals never reloads a plugin by itself. This needs Paseo 0.23 or newer. What to know:

- If Vitals itself stops, nobody tells you.
- The log line and **Reload** are only for accounts that may manage plugins on the host; others see the name and the time.
- After a reload, open agents may restart on their next message.
- Plugins that stop together share one notification.
- With the sidebar row turned off, you still get the notification and the page.

On a phone the same screens open as sheets:

![Three phone screens: the dashboard, the pressure sheet, and an agent's process tree](docs/media/vitals-mobile.png)

Turn the sidebar row, the footer meters or the composer warning off in **Settings → Plugins → Vitals → Display**.

## How it works

The meters, their history and the composer warning come from a light sampler that reads host CPU and RAM every five seconds, and disk space every 30 seconds. Linux uses `/proc/stat` and `/proc/meminfo`; macOS uses host CPU counters, `memory_pressure -Q` and one `sysctl` call for `kern.memorystatus_vm_pressure_level` and `vm.swapusage`, and checks the Data volume for disk space. The sampler runs only while a meter, the dashboard or the warning is watching. The dashboard reads processes from `/proc` on Linux or `ps` on macOS and calls `docker stats` at most once per refresh, cached for three seconds. The agent panel shares that process reading and never calls Docker.

Memory is resident set size (RSS). Shared pages count once in every process that maps them, so the parts of the memory bar are scaled to fit when they add up to more than the RAM in use. Reclaimable file cache is not counted as used.

For stopped plugins, Vitals reads Paseo's plugin list once when it starts and once each time Paseo says the list changed. It keeps which plugins stopped, since when, and whether it told you in its own data folder, so a restart of Vitals doesn't notify you twice.

Vitals only watches; it never stops or changes a process, and reloads a plugin only when you or your agent asks. Linux and macOS hosts support per-process detail; Windows hosts get host totals. Docker failures are not fatal. On macOS, the usual Docker Desktop and Homebrew CLI directories are also searched when the app has a minimal `PATH`.

## For agents

- `vitals_host_snapshot` returns the same snapshot as the Host vitals page: CPU, RAM, swap and disk, agents by memory
  with their titles, Docker containers with their names and health, and the largest processes. Environment variables
  and process command lines are never included. Read only.
- `vitals_reload_plugin` (Paseo 0.23 or newer) lists the plugins that stopped, with their last log line, and reloads
  one. It tells the agent to ask you first: the reload happens only on a second call with `confirm: true`. That's an
  instruction to the agent, not a lock.
The results reach the calling agent and its model provider. The tools reach interactive Claude and Codex sessions;
set the agent label `plugin-tools/enabled` to `"false"` to turn them off for one agent.

## Data and access

The plugin retains only `PASEO_AGENT_ID` from process environments to attribute memory to agents, plus each process's executable name. On macOS it compares `ps` command output with and without the environment so argument text cannot be mistaken for an agent ID; missing or ambiguous output stays unattributed. Command lines and other environment values never reach the app. The last log line of a stopped plugin is whatever that plugin logged; it's shown on the page and given to an agent that asks, never in a notification.

## Development

```sh
npm ci
npm run verify
paseo plugin install .
paseo plugin reload vitals   # after changes
```

Set `PASEO_VITALS_FIXTURE=/path/to/fixture.json` in the daemon's environment to serve synthetic readings instead of this machine's (used for the screenshots). See `server/fixture.ts` for the shape.

<!-- other-plugins:start (generated from paseo-plugin-kit's other-plugins/plugins.mjs; refresh with `npm run readme:other-plugins`) -->

<!-- prettier-ignore-start -->

## Other plugins

| | Plugin | What it does |
| --- | --- | --- |
| <a href="https://paseo.sh/plugins/tomgrin10/attach-secrets"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-attach-secrets/main/assets/icon.png" width="32" height="32" alt=""></a> | [Attach Secrets](https://paseo.sh/plugins/tomgrin10/attach-secrets) | Give an agent a key or password without pasting it into the chat. |
| <a href="https://paseo.sh/plugins/tomgrin10/edit-messages"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-edit-messages/main/assets/icon.png" width="32" height="32" alt=""></a> | [Changed my mind](https://paseo.sh/plugins/tomgrin10/edit-messages) | Edit and delete messages you already sent; the agent gets a short correction. |
| <a href="https://paseo.sh/plugins/tomgrin10/defer"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-defer/main/assets/icon.png" width="32" height="32" alt=""></a> | [Defer](https://paseo.sh/plugins/tomgrin10/defer) | Send a message to an agent later: after a delay, at a set time, or when your usage resets. |
| <a href="https://paseo.sh/plugins/tomgrin10/dictation"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-dictation/main/assets/icon.png" width="32" height="32" alt=""></a> | [Dictation](https://paseo.sh/plugins/tomgrin10/dictation) | Dictate with a local model, and never lose a recording. |
| <a href="https://paseo.sh/plugins/tomgrin10/follow-up"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/main/assets/icon.png" width="32" height="32" alt=""></a> | [Follow-up](https://paseo.sh/plugins/tomgrin10/follow-up) | Every agent, one inbox: what all your agents need from you, ranked. |
| <a href="https://paseo.sh/plugins/tomgrin10/switcher"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-switcher/main/assets/icon.png" width="32" height="32" alt=""></a> | [Navigator](https://paseo.sh/plugins/tomgrin10/switcher) | Back and forward through the workspaces, sessions and pages you visited. |
| <a href="https://paseo.sh/plugins/tomgrin10/voice"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-by-voice/main/assets/icon.png" width="32" height="32" alt=""></a> | [Paseo by voice](https://paseo.sh/plugins/tomgrin10/voice) | Talk with one of your agents in the ChatGPT or Claude app, when your hands are busy. |
| <a href="https://paseo.sh/plugins/tomgrin10/slack"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/assets/icon.png" width="32" height="32" alt=""></a> | [Paseo for Slack](https://paseo.sh/plugins/tomgrin10/slack) | Write to your agents from Slack, and get their answers in the thread. |
| <a href="https://paseo.sh/plugins/tomgrin10/send-to-paseo"><img src="https://raw.githubusercontent.com/tomgrin10/send-to-paseo/main/plugin/assets/icon.png" width="32" height="32" alt=""></a> | [Send to Paseo](https://paseo.sh/plugins/tomgrin10/send-to-paseo) | Start an agent on the GitHub or Graphite pull request you're looking at. |
| <a href="https://paseo.sh/plugins/tomgrin10/smart-session"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-smart-session/main/assets/icon.png" width="32" height="32" alt=""></a> | [Smart Session](https://paseo.sh/plugins/tomgrin10/smart-session) | See when your plan runs out, and let agents compact themselves at a safe point. |
| <a href="https://paseo.sh/plugins/tomgrin10/transcript-search"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-transcript-search/main/assets/icon.png" width="32" height="32" alt=""></a> | [Transcript Search](https://paseo.sh/plugins/tomgrin10/transcript-search) | Find what was said in any past session, on every connected host. |
| <a href="https://paseo.sh/plugins/tomgrin10/transfer"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-transfer/main/assets/icon.png" width="32" height="32" alt=""></a> | [Transfer](https://paseo.sh/plugins/tomgrin10/transfer) | Copy or move a workspace to another host, with its history and conversations. |

<!-- prettier-ignore-end -->

<!-- other-plugins:end -->

## License

[MIT](LICENSE) © 2026 Tom Gringauz.
