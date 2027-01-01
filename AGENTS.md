# Repository instructions

## Project

- This is the trusted, unsandboxed Paseo plugin `paseo-vitals`.
- Keep `paseo-plugin.json`, `package.json`, the README compatibility badge, and install commands aligned.
- Read the current plugin docs at <https://paseo.sh/docs/plugins> and <https://paseo.sh/docs/plugins/reference> before changing runtime code.

## Code boundaries

- `index.client.tsx` and `index.server.ts` wire contributions and RPC handlers.
- `client/` is React Native UI, `server/` owns Linux `/proc` and Docker collection, and `shared/` contains cross-runtime contracts.
- The meters (footer, pill, popover) share one `client/live.ts` store per installation. On Paseo 0.16 (`client.subscribe` exists) it subscribes to `vitals.pulse-stream`. The daemon pushes a reading at once and one per 5 s sample. Watched means subscribed, and the last release ends it. A refused stream falls back to the 5 s `vitals.pulse` reads; a dropped one polls while it waits to subscribe again. 0.15 always reads.
- Popovers on Paseo 0.20+ get no host padding or scrolling (getpaseo/paseo#12088). On phones the pill and footer sheets draw in the kit's `popover-canvas` (`client/canvas.ts`, vendored at `client/popover-canvas`): it pads 12px, scrolls and pins **Open Host vitals** on 0.20+, and passes the body through on older Paseo, where the host still pads it. Each sheet keeps its own 4px inset, so the edge is 16px on every Paseo. Desktop popovers pad (14px) and lay themselves out, and don't use the canvas.
- **Invariant: client bundles never open a full directory listing on mount; read host client state (`client-reads-host-state`).** Paseo's own lists come from its replica cache, so an `agents.list` / `workspaces.list` observation the bundle opens on app open is the whole directory on the phone's socket and the daemon's main thread in the first seconds of every open. On a host with declarative pill items and client-state hooks (`supportsPillItem` in `client/pill-item.tsx`: `addComposerPillItem`, `useAgent`, `useAgents`; Paseo 0.20+), the pressure pill's directory is `visibleAgents`: while a warning can show it registers one pill item, which the host mounts per *visible* agent tab; the item draws nothing, reads its agent's status with `useAgent` and reports a live session as on screen, so `contributePressurePill` keeps one descriptor pill (`addComposerPill`) per live session on screen. Keep the descriptor: its `title` (the phone sheet title) follows the pressure live, a pill item's is fixed. Data missing from the snapshots is fetched lazily for the one agent and moment that needs it; a feature that truly needs the full list opens it only while its UI is shown. `client/agents.ts` (an owned `agents.list` opened only while a warning shows) stays only as the older-host fallback. `tests/no-listing.test.mjs` guards it.
- The agent panel (`client/agent-panel.tsx`, `client/agent-feed.ts`) gets its agent's process tree pushed on Paseo 0.16: `vitals.agent-stream` (input `agentId`) rides the pulse sampler, with no timer of its own, and collects each watched agent's tree once per 5 s sample, shared by every panel on that agent (`server/agent-stream.ts`). The client keeps the feed open with `client/feed.ts` (port of Smart Session's): until it is acknowledged, while it is down (a plugin reload) and on a host without it, the panel reads `vitals.agent` every 5 s. `tests/agent-push.test.ts` guards both paths.
- **Invariant: only the first pushed reading carries the history (`pulse-newest`).** The app subscribes with `newest`; every later push says `historySince` and holds only the samples after it (under 1 KB instead of 7), and `client/live.ts` joins them. A push that failed, or a history that no longer has that sample, sends it whole; samples that don't join are read whole. Clients that don't ask still get everything. `tests/pulse-stream.test.ts` holds the size.
- `server/pulse.ts` samples only while someone looks: a subscriber, or an RPC read in the last minute. It never idles out under a subscriber and stops as soon as the last one leaves. The stream contract is a plain `{ name, input, event }` object, because 0.14/0.15 have no `defineSubscription`.
- **Invariant: Vitals works the same without Follow-up (`attention-works-without-follow-up`).** RAM or disk at 95% goes to Follow-up's Needs you through `follow.attention-set` (`server/follow-up.ts`, `shared/attention.ts`, kit `call-plugin`). Only an `ok` answer puts the resource in the reading's `inbox`, and only then do the composer pill and the sidebar row's red badge leave it (`pillPressure`); the footer meters and the dashboard still show it. `absent` (missing or too old) and `unknown` (timeout, no connection, error) change nothing. No held connection: one opens per send and closes after; a fine machine never connects. Sends happen when the set changes and once a minute while one is open (TTL 2 min); when sampling stops the reporter holds and the rows expire. `tests/attention.test.ts`.
- **Invariant: noticing stopped plugins costs nothing at rest (`plugin-stopped-no-polling`).** `server/plugin-watch.ts` holds one `status.plugin_catalog_changed` subscription on the plugin's own `server.paseo` (Paseo 0.23+; older hosts get no watcher), reads the list once at start and once per change over a short daemon connection, and has a timer only while a plugin is failed and not yet reported, or a list read must be retried. Reported after three minutes, one notification per stop (those within 5 s together), remembered in `server.dataDir` across Vitals' restarts. It never reloads by itself. The reported set rides on the pulse as `stopped` (absent when empty). Log lines and reloads go through Vitals' own rights, so `server/stopped-plugins.ts` checks that the caller has `daemon.manage`. `tests/plugin-watch.test.ts`, `tests/stopped-plugins.test.ts`.
- Treat process environment and command lines as sensitive. Return only the fields the UI needs.
- Paseo supplies SDK, React, React Native, TanStack Query, and Zod at runtime. Keep those packages in `devDependencies`.
- Never commit credentials, daemon state, logs, or local paths.

## Verification and release

- Run `npm ci`, `npm run verify`, and `npm pack --dry-run` after changes.
- Do not restart the Paseo daemon. Use `paseo plugin reload vitals` (the plugin id) for an installed development copy.
- Publish only from a clean `main`, after confirming the packed file list and auditing it for secrets.
- Release permission (Tom, 2026-12-08: "Please don't release minor version before me approving the release notes in an rc" / "patch versions are fine, I trust you"). Features and fixes ship as betas (`X.Y.Z-beta.N`, npm `beta` tag) by default; betas need no ask. A minor or major stable (`X.Y.0`, npm `latest`) ships only after an rc (`X.Y.0-rc.N`) carried its final curated notes, was installed, and Tom approved those notes: cut the rc, install it, tell him, and wait. His OK naming the version is not enough on its own; never infer it from a plan. A patch (fixes only) needs no per-version ask: beta first, then tell Tom it shipped. A hotfix is a patch too and needs no ask either (Tom, 2026-12-05: "If it's not that hard I give you perms to release a patch by yourself"); it may skip its own beta when the fixed code already ran live in a beta. Tell Tom after it ships.
- **Betas.** Bump `package.json` and its lockfile to `X.Y.Z-beta.N` and tag `vX.Y.Z-beta.N`. The publish workflow puts it on npm's `beta` dist-tag and marks the GitHub release a prerelease (see Release notes and channels). Install with `paseo plugin update vitals --version X.Y.Z-beta.N` (the plugin id, not the package name).
- `.github/workflows/verify.yml` runs `npm run verify` and `npm pack --dry-run` on every push and pull request.
- Tag the exact release commit as `vX.Y.Z` (or `vX.Y.Z-beta.N`) and push the tag. `.github/workflows/publish-npm.yml` verifies that the tag matches `package.json`, reruns the release checks, inspects the package, and publishes through npm Trusted Publishing. Do not run `npm publish` manually except to recover from a diagnosed workflow failure.
- Wait for the publish workflow and npm registry propagation before creating the GitHub release and updating an installed copy. Never move a published tag.

**After every stable, update the plugin's listing.** As soon as npm's `latest` shows the new stable (never a beta or an rc), open a PR on [getpaseo/plugins](https://github.com/getpaseo/plugins) titled `Bump tomgrin10/vitals to X.Y.Z`. Don't wait for the registry's bump bot. In `plugins/tomgrin10/vitals.json`, repin the artifact (version, `resolved` and `integrity` from npm), set `repository.commit` to the commit `vX.Y.Z` points to and `reviewedAt` to now. Replace the previous release's review evidence: rewrite every `passed` entry that names the old version (the `integrity` summary at least) for the new tarball, and point `review.reviewUrl` at the new PR once it is open (a second commit on the same branch). Then compare the old and new npm tarballs and update the `review` block to match what the new version does: a `changes` entry, plus every capability, note or dependency entry the release widens ([REVIEW.md](https://github.com/getpaseo/plugins/blob/main/REVIEW.md)). Never understate it. Run `npm run validate -- --changed --online` there, open the PR, and never merge it or nudge the maintainers. If the icon, name, description or screenshots changed, check that https://paseo.sh/plugins/tomgrin10/vitals shows the new ones too.

## Automated publishing recovery

The npm release workflow supports `workflow_dispatch` with an existing `tag` for recovery without rewriting tags. It checks that the checked-out tag is on `main` and matches package versions. Use Node 24 and npm 11.20.0 with GitHub OIDC; do not set `registry-url` on setup-node or configure token-placeholder authentication. Retrying an already-published package requires its registry integrity to match the packed snapshot. A new publish is verified against the registry before downstream release steps continue.

## Release notes and channels

Publishing runs paseo-plugin-kit's reusable workflow (`.github/workflows/publish-npm.yml` calls `tomgrin10/paseo-plugin-kit/.github/workflows/publish-npm.yml@vX`). It uses the `paseo-kit` bin from the `paseo-plugin-kit` devDependency. Bump the workflow tag and the devDependency together.

**With the next release:** move only the version in `uses:` of `.github/workflows/publish-npm.yml` to `v0.5.1-beta.10` (it brings its own release tools; leave the devDependency). Older versions put the npm name instead of the plugin id in the release page's update command. Then delete this line.

- **Channels.** A version with a prerelease part (`X.Y.Z-beta.N`, `-rc.N`) publishes to npm's `beta` dist-tag and is a GitHub prerelease. A stable version publishes to `latest`. After publishing, on the retry path too, `paseo-kit check-dist-tag` fails the run if the dist-tag is wrong or a prerelease is `latest`.
- **Betas** get generated notes: the titles of the PRs merged since the previous tag, grouped `feat` → New, `fix` → Fixed, anything else user-visible → Improved. `docs`, `chore`, `ci`, `test`, `refactor` and `build` PRs, bots and merge lines are dropped. So write PR titles as a sentence a user can read: `fix: remember which Follow-up plugin id answered`. No PR numbers, no em dashes.
- **Stable and rc** need curated notes: add `release-notes/<version>.md` (an rc uses its final version's file) before tagging. Start with one summary sentence, then `### New`, `### Improved` and `### Fixed` with plain-words bullets, grouped by what the user gets and merged across every beta since the last stable, omitting empty groups. `paseo-kit release-notes --check <tag>` fails such a tag before anything is published.
- The workflow creates the GitHub release, or updates an existing one, with that body. Preview it with `npx paseo-kit release-notes <tag>`. In-app What's new popups stay major-only; this is GitHub only.

## Public repo: no real identifiers

This repository is public, and so is everything built from it: npm packages, release files, PR and issue text. A name that lands in a commit stays in git history and in every published package, and removing it later takes a history rewrite, npm unpublishes and GitHub Support. Keep real-world identifiers out of everything you write here.

- **Never write** the developer's employer or its domain, GitHub org or repo names, Slack or Linear workspace URLs, cloud project, service, registry or deploy-label names, customer names, colleagues' GitHub logins, work email addresses, real machine hostnames, or absolute home paths. This covers code, defaults, tests, fixtures, docs, screenshots, commit messages, PR titles and descriptions, review replies and issues.
- **Use fictional stand-ins:** org `example`, repo `example/app`, project `acme`, host `dev-box`, email `alice@example.com`, path `/home/user`. Ticket keys such as `ABC-123` and first names on their own are fine.
- **Machine-specific values live on the machine.** Which services to watch, who reviews, local paths: read them from local settings. Never ship them as defaults in the code.
- **Output from real data stays local.** Logs, sample results and screenshots from a run on the developer's real setup don't go into a commit or PR as-is. Describe them, or swap every real value for a fictional one first.
- **Commit only source.** Never commit symlinks, `node_modules`, or anything that points into the local machine. Before every commit, read `git diff --cached` for absolute paths and real names.
- **Found one already in the repo?** Fix it in a commit whose message doesn't quote the value (for example "replace a real name with a fictional one"), and tell the developer so they can decide whether history and npm need cleaning too.

- Display settings use the kit subscription feed, with a one-minute read only while unavailable. Release the feed on unload. Vendored settings-feed modules must match the pinned kit; edit the kit first.

## Screenshots

Screenshots live in one place, so nobody has to hunt for them and nothing stray ships in the package.

- **README and listing images** (cover, plugin page media, release-note images): `docs/media/`, shipped in the package.
- **Every other screenshot** (PR evidence, before/after pairs, review renders): `docs/screenshots/<topic>/`, not in
  package.json `files`. Never `docs/pr/`, `docs/evidence/`, `.github/pr-media/` or a new folder per feature.
- Both use synthetic data only (see above).
