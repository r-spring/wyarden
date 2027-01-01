# Wyarden 3D Monitor roadmap

## Phase 4 — `3.0.0`: Native Entomatica Add-on v2 (Complete)

- [x] **Native Entomatica Add-on v2 manifest & root layout (`manifest.json`, `addon.js`):** Promoted active add-on to repo root (`id: "entomatica.wyarden"`, `mode: "hybrid"`, `entry.node: "addon.js"`, `ui/page.html`, `bar.pill` & `card.badge` slots) so `entomatica addons link` and `entomatica addons install` work directly on the repository.
- [x] **Eliminated redundant standalone plumbing:** Removed standalone collector installers, hook bridges, raw provider hook parsers/configs, standalone HTTP hub, process scanners, raw transcript tailers, and standalone VS Code extension chrome — Entomatica's Rust motherboard owns all provider observation, inspection, and focus dispatch.
- [x] **Reusable Bus v2 JS SDK (`lib/bus-client.js`):** Zero-dependency NDJSON IPC client (Unix sockets + Windows named pipes) reusable across Entomatica Add-ons (Wyarden, Ento-zen, BattleRoyale).
- [x] **Entomatica → Wyarden live adapter (`lib/ento-adapter.js`):** Consumes `boards.list`, `board.tasks`, `board.processes`, all 5 `board.activity` variants (`agent`, `call`, `resource`, `clash`, `context`), and `telemetry.usage`; publishes `bar.pill` & per-card `card.badge` slots; routes inspection & focus RPCs; persists preferences in `$ENTOMATICA_ADDON_DATA_DIR/prefs.json`.
- [x] **Fixed >12-session / `ARC_CAP` clash-alert blindspot (`lib/hub-alerts-state.js`):** Scans all board models plus explicit engine clashes.
- [x] **Optional loopback browser monitor (`lib/web-server.js`):** Loopback `127.0.0.1:0` server with per-run 256-bit Bearer token, single-use SSE tickets, strict `Host`/`Origin`/`Sec-Fetch-Site` guards, and per-request CSP nonces announced via `control.announce_surface`.

---

The rest of this roadmap was written for the standalone 1.x extension. Since 3.0.0 Entomatica does the provider observation, so the items about the hub, hooks, collectors, editor windows and store publishing no longer apply as written; paths under `ui-concepts/monitor-3d-live/` and files such as `media/engine-geometry.js` are the old layout.

**Current release:** `v1.1.5` (GitHub Releases, Open VSX, VS Code Marketplace) · **Updated:** 2026-12-14

All items from the previous post-`1.0.0` roadmap shipped in `v1.1.0`, followed by five rapid reliability releases (`v1.1.1`–`v1.1.5`) and a new passive-ingestion architecture plan ([`docs/plan-passive-sources.md`](docs/plan-passive-sources.md)). This roadmap replaces the completed `1.0`→`1.1` plan and sets the feature path from `v1.2.0` through `v2.0`.

---

## Core Invariants & Product Boundaries

Every feature below must preserve these standing decisions:

- **Zero runtime npm dependencies & zero build step:** Extension host, hub, webview, and packaging tools run on Node.js LTS built-ins and the stable VS Code API only. TypeScript (`// @ts-check`) stays a dev/CI-only check.
- **Strict loopback-only privacy boundary & no telemetry:** The hub binds strictly to `127.0.0.1` with mutual HMAC/nonce verification, restrictive profile permissions, and `lstat`/`realpath` containment. Hub events never store prompts, assistant text, raw shell commands, outputs, or secrets. Wyarden collects zero outbound usage telemetry.
- **Passive-first & standalone:** Wyarden sits on top of coding agents like a hat, reading interfaces each tool already exposes (telemetry, transcripts, locks, app servers) without patching binaries or tapping private internal sockets. Wyarden must work independently of any orchestrator.
- **Supported platforms:** Windows and Linux are officially supported (VS Code `1.88+`, VSCodium, Code – OSS). macOS remains unsupported / best-effort only until verified on real Mac hardware.
- **Frozen 17-look / 21-theme roster:** The 17 looks and 21 colour themes stay frozen unless the owner explicitly lifts the freeze. Visual upgrades must work cleanly across all 17 looks and 21 themes.
- **Five supported providers:** Claude Code, Codex, Grok Build, Antigravity, and Gemini CLI. Additional providers are added only when sponsored or explicitly prioritized, following [`ui-concepts/monitor-3d-live/PROVIDERS.md`](ui-concepts/monitor-3d-live/PROVIDERS.md).

---

## Phase 1 — `1.2.x`: 3D Readability, Scale Navigation & Visual Inspection

Makes the 3D scene immediately readable at a glance—even during large multi-file jobs—so users can understand what agents are touching without wading through walls of text.

- [x] **Visual resource differentiation & recency ordering** *(on `main`, unreleased)* — distinct 3D silhouettes by file type (code, test, config, document, UI/style, media/binary, folder), activity hues (edited, read, searched), per-folder colour accents, and recency-ordered resource slots in `media/engine-geometry.js` and `media/model.js`.
- [x] **On-demand double-click 3D resource inspection** *(on `main`, unreleased)* — double-clicking a 3D resource smoothly zooms onto the asset and loads its recorded details on demand (file diff, shell command/output, or tool payload) directly on the asset instead of keeping every resource's full payload live in memory.
- [ ] **Compact 3D navigation for large multi-file jobs** *(in progress)* — group and collapse large file sets (such as by folder) in compact 3D layouts so sessions touching dozens or hundreds of files stay navigable without losing direct access to individual files.
- [ ] **Crisp zoomed-out high-DPI rendering** *(in progress)* — sharpen 3D model wireframe/edge acuity when zoomed out on high-resolution screens so thin lines stay crisp and adjacent colours do not bleed together.
- [ ] **Ship `v1.2.0`, sync `wyarden.com`, and add demo clip** — publish the visual upgrades via GitHub Actions trusted publishing, rebuild and deploy `wyarden.com` with the current `1.1.x`–`1.2.0` monitor bundle (updating the gallery and changelog to match the 17-look roster and Elbow Room), and embed a short demo clip on the README and store listings.

---

## Phase 2 — `1.3.x`: Passive Ingestion, OTLP Telemetry & Optional Hooks

Moves Wyarden from command-hook-first to passive-first observation so agents are never delayed by hook startups and sessions survive hub restarts cleanly. Technical measurements and protocol details live in [`docs/plan-passive-sources.md`](docs/plan-passive-sources.md).

- [ ] **Measure OpenTelemetry output for Claude Code, Codex, and Gemini CLI** — run the same live receiver timing tests already completed for Grok Build (`~1 s` OTLP) and Antigravity (`2 s` OTLP batches), and verify which signals—especially permission/question waits for **Agent waits for you**—arrive over telemetry versus hooks alone.
- [ ] **Zero-dependency OTLP/HTTP receiver in the local hub** — expose `/<mark>/o/<token>/<agent>` (`/v1/logs`, `/v1/traces`, `/v1/metrics`) on the loopback hub with a minimal built-in protobuf decoder (no npm dependencies) and provider-to-contract event mappers under the existing privacy allowlist.
- [ ] **Antigravity live transcript tailing for real-time call starts** — reuse `lib/replay-providers.js` to tail active Antigravity transcripts so running shell and tool calls appear immediately instead of waiting for step-completion telemetry batches.
- [ ] **Late-join live read-back across all five providers** — extend Claude Code's short read-back on first sight (last `256 KiB` / up to `150` calls) to Codex, Grok Build, Antigravity, and Gemini CLI so opening Wyarden mid-session populates recent context immediately.
- [ ] **Passive-first collector setup & optional hooks** — update **Set Up Collectors…** to configure each provider's telemetry settings with reviewed previews, make command hooks an opt-in fallback for signals telemetry cannot supply, and evaluate offering each vendor's safe native analytics opt-out switches.
- [ ] **Complete Windows & Linux idle/process discovery parity** — check whether Grok Build holds session `.lock` files on Windows (mirroring Antigravity's `EBUSY` probe in `lib/procs.js`), discover standalone non-shared Codex app-server daemons alongside `codex app-server proxy` in `lib/providers/codex-app-server.js`, and deduplicate running Antigravity subagents on Linux when their conversation files are held open.
- [ ] **Node-less collector fallback via editor runtime** — for environments without standalone Node.js `18+` on `PATH`, probe `ELECTRON_RUN_AS_NODE=1` on the editor executable as a fallback behind `node` (Windows first, fixed wrapper script on Linux so approved hook commands do not churn on editor updates).

---

## Phase 3 — `1.4.x`: Live-to-History Timeline & Uncapped Streaming Replay

Unifies live monitoring and ended-session replay into one continuous movie-style timeline across all five providers, lifting current record-size limits safely.

- [ ] **Streaming record parser & lift the `20,000`-event replay cap** — replace full-tail buffering and the `EVENTS_MAX` (`20,000`) truncation in `lib/replay.js` and `lib/replay-providers.js` with line-by-line streaming so multi-hundred-MB or gigabyte-scale Codex records load without exhausting heap or silently truncating earlier work.
- [ ] **Pre-load size warning & bounded load choices** — sum a session's and its subagents' record sizes on disk before parsing; above a configurable threshold (proposed default `50 MB`, above 95% of observed records), prompt with estimated load time and normalised-event memory usage and offer **Load all**, **Load the last hour**, or **Cancel**.
- [ ] **Live + History mode on active sessions** — attach the replay scrubber (rewind, play forward at `1×`/`4×`/`16×`, failure/wait/clash/subagent markers) directly to any live session, keeping the timeline tail joined to live events with a one-click **Jump to now** control and step/call-ID deduplication so no event doubles.
- [ ] **Workspace-wide shared timeline** *(subject to Open Decision #1)* — optionally replay every session in a workspace on a single synchronized clock to inspect multi-agent file clashes and handoffs end-to-end.

---

## Phase 4 — `1.5.x → 2.0`: Reliability, Remote Verification & Ecosystem Polish

Hardens multi-window edge cases, verifies remote editor workflows end-to-end, finishes remaining type-safety and documentation parity, and keeps the extension clean for long-term maintenance.

- [ ] **Non-editor client hub handover guard** — ensure diagnostic and CLI clients (such as `tools/live-check.js` or local scripts) never request hub handover from a running editor window and wipe active sessions.
- [ ] **Real-environment WSL, SSH & Dev Container verification** — validate cross-boundary discovery, path normalisation, collector setup, and remote-host badges in real WSL, SSH, and container setups, and document exact supported behaviour in [`docs/wyarden-guide.md`](docs/wyarden-guide.md).
- [ ] **Complete `// @ts-check` coverage across remaining webview modules** — extend `jsconfig.json` beyond the current `49` files (`extension.js`, `lib/`, `tools/`, and `media/{host-feed,layout,model,nav}.js`) into `media/engine-*.js` and `media/page-*.js` while keeping zero build steps and zero runtime dependencies.
- [ ] **Documentation parity & upstream issue follow-through** — reconcile outdated references across [`RUNBOOK.md`](RUNBOOK.md) and [`ui-concepts/monitor-3d-live/PROVIDERS.md`](ui-concepts/monitor-3d-live/PROVIDERS.md) (remaining `20 looks` references → `17 looks`), [`ui-concepts/monitor-3d-live/README.md`](ui-concepts/monitor-3d-live/README.md) (Replay now covers all 5 providers), [`docs/wyarden-guide.md`](docs/wyarden-guide.md) (current VSIX examples and direct-Node collector launcher), and [`CONTRIBUTING.md`](CONTRIBUTING.md); file the drafted upstream VS Code blank-floating-window bug ([`docs/upstream/vscode-blank-floating-window.md`](docs/upstream/vscode-blank-floating-window.md)); add additional sponsorship handles to `.github/FUNDING.yml` when ready.
- [ ] **Sponsored providers & macOS graduation** — onboard additional providers (e.g., GitHub Copilot CLI, OpenCode, Cursor Agent, Cline/Roo Code, Aider) only when sponsored or prioritized using [`PROVIDERS.md`](ui-concepts/monitor-3d-live/PROVIDERS.md); graduate macOS from best-effort only after live verification on real Mac hardware.

---

## Open Design Decisions

Unsettled choices tracked from [`docs/plan-passive-sources.md`](docs/plan-passive-sources.md) before Phase 2–3 implementation:

1. **History mode scope:** Should History mode scrub one selected session at a time, or the entire workspace on a shared clock (or both)?
2. **Live mode late-join read-back:** Keep the short read-back on first sight (last ~150 calls), or start live mode strictly from attach time once History mode is one click away?
3. **Hook retention boundary:** Which signals (such as permission waits) exist only in hooks and still justify optional hooks after OTLP telemetry ships?
4. **Vendor analytics switches:** Should **Set Up Collectors…** offer safe vendor opt-out flags, excluding switches known to break host features?

---

## Provider-Side Limits & Non-Goals

- **No outbound extension telemetry:** GitHub Issues remain the sole feedback channel.
- **No WebGL backend:** Measured Canvas2D + `OffscreenCanvas` layer caching + `120 px` frustum culling hits `2.23 ms` median (`+82.7%` 60 fps headroom in `nexus`) and `1.33 ms` median (`+89.2%` headroom in `skyline`) at 500 nodes in `tools/bench.js`.
- **No binary patching or private socket tapping:** Wyarden stays strictly passive and uses documented/supported interfaces.
- **Provider recording limits Wyarden cannot invent:** Instruction file lists for Codex and Antigravity (not recorded by those providers), Codex reasoning text when `model_reasoning_summary` is off, single-session tab focus for Grok Build and Antigravity outside terminals, and opaque file I/O performed inside child scripts.

---

## Shipped Archive

Full release notes live in [`CHANGELOG.md`](CHANGELOG.md); engineering audit baselines live in [`docs/MILESTONES.md`](docs/MILESTONES.md).

### `v1.1.1` – `v1.1.5` (December 2026 — Reliability, Speed & Windows Parity)
- **Antigravity subagent grouping (`1.1.5`):** Recover parent conversation IDs from subagent step records so subagents nest under their caller instead of inflating top-level agent counts.
- **Double-click clarity & tabless Codex focus (`1.1.4`):** Open Codex app-server chats even without an open tab, explain why background/ended sessions only bring their window forward, and documented the upstream VS Code blank-floating-window GPU surface bug.
- **Automatic collector upgrades & faster Windows hooks (`1.1.1`–`1.1.3`):** Auto-update installed collectors on extension upgrade (`wyardenMonitor.collectors.autoUpdate`), tolerate CRLF collector files, launch Node directly on Windows (`~273 ms` → `~57 ms`), run non-stop Claude Code hooks asynchronously, and discover open idle Antigravity sessions on Windows via presence-lock `EBUSY` checks.
- **Post-`1.1.0` E2E routing & discovery fixes:** Fixed linked Git worktree event rejection (`commonRoot`/`commonNorm` in `provider-router.js`), resolved Claude/Codex `SessionStart` cross-provider match collisions, added Windows `.cmd`/`.bat` CLI shim discovery, and fixed ephemeral port `0` reporting in `hub-server.js`.

### `v1.1.0` (December 2026 — Performance, Replay & Triage UX)
- **Performance & architecture:** Hybrid `fs.watch` transcript tailing, change-stamped `session-facts` reads, static `OffscreenCanvas` backdrop caching + viewport frustum culling, `lib/replay-providers.js` and `lib/hub-alerts-state.js` extractions, parallelized look checks, Node 24 CI actions, and `tools/bench.js`.
- **Type safety & triage UX:** Expanded `// @ts-check` to `49` files (`jsconfig.json` + `types/env.d.ts`), replay scrubber markers + redacted `.wyarden-replay.json` export/import, top-bar filter popover + session pinning, inspector summary strip + ordered file clash timeline, in-scene context-pressure arc (`>= 75%`), quiet status-bar alert counters, and remote host summaries.

### `v1.0.0` (December 2026 — Five Verified Providers & Curated 1.0 Roster)
- **Providers & replay:** Graduated Gemini CLI from experimental via `tools/live-check.js --run`, extended replay to all five providers (merging Claude Code subagent transcripts), and shipped 5-provider context fullness and subagent parity.
- **Workflow & curation:** Five opt-in alerts (default off), linked Git worktree grouping, provider+cwd terminal fallback matching, remote host badges (`WSL`/`SSH`/`Container`/`Codespaces`/`Tunnel`), curated 17-look / 21-theme roster, Escher Nexus icon + 24×24 SVG, `RUNBOOK.md`, `PROVIDERS.md`, `tools/check-all.js`, `tools/export-demo.js`, and `tools/audit-looks.js`.

### `v0.1.0` – `v0.6.10` (November – December 2026 — Foundation to Public Release)
- **Core monitor & visuals:** Loopback multi-workspace hub with mutual proof and strict ACLs, floating monitor window, 17 unique 3D spaces decoupled from 21 colour themes (including Elbow Room chrome and live colour pickers), universal mouse controls, **Ctrl+F** node find, and built-in **Show Demo**.
- **Deep local inspection & efficiency:** Conversation, Terminal, Tool activity, Thinking, individual file diff history, subagent readouts, configurable timestamps + **Load earlier**, outside-workspace and shell-variable path extraction, ~80% hub CPU reduction and 3× faster refresh, OIDC trusted publishing to GitHub Releases / Open VSX / VS Code Marketplace, and the live interactive site at `wyarden.com`.
