# Wyarden 3D Monitor roadmap

## Phase 4 — `2.0.0`: Native Entomatica Add-on v2 (Complete)

- [x] **Native Entomatica Add-on v2 manifest & root layout (`manifest.json`, `addon.js`):** Promoted active add-on to repo root (`id: "entomatica.wyarden"`, `mode: "hybrid"`, `entry.node: "addon.js"`, `ui/page.html`, `bar.pill` & `card.badge` slots) so `entomatica addons link` and `entomatica addons install` work directly on the repository.
- [x] **Eliminated redundant standalone plumbing:** Removed standalone collector installers, hook bridges, raw provider hook parsers/configs, standalone HTTP hub, process scanners, raw transcript tailers, and standalone VS Code extension chrome — Entomatica's Rust motherboard owns all provider observation, inspection, and focus dispatch.
- [x] **Reusable Bus v2 JS SDK (`lib/bus-client.js`):** Zero-dependency NDJSON IPC client (Unix sockets + Windows named pipes) reusable across Entomatica Add-ons (Wyarden, Ento-zen, BattleRoyale).
- [x] **Entomatica → Wyarden live adapter (`lib/ento-adapter.js`):** Consumes `boards.list`, `board.tasks`, `board.processes`, all 5 `board.activity` variants (`agent`, `call`, `resource`, `clash`, `context`), and `telemetry.usage`; publishes `bar.pill` & per-card `card.badge` slots; routes inspection & focus RPCs; persists preferences in `$ENTOMATICA_ADDON_DATA_DIR/prefs.json`.
- [x] **Fixed >12-session / `ARC_CAP` clash-alert blindspot (`lib/hub-alerts-state.js`):** Scans all board models plus explicit engine clashes.
- [x] **Optional loopback browser monitor (`lib/web-server.js`):** Loopback `127.0.0.1:0` server with per-run 256-bit Bearer token, single-use SSE tickets, strict `Host`/`Origin`/`Sec-Fetch-Site` guards, and per-request CSP nonces announced via `control.announce_surface`.

---

## Core invariants carried forward

- **Zero runtime npm dependencies:** All extension, hub, webview, and tooling code uses Node.js built-ins and the stable VS Code API only.
- **Strict loopback-only privacy boundary:** The hub binds to `127.0.0.1` and never stores prompts, command text, or arbitrary tool arguments — only clean identifiers, validated disk paths, scrubbed URLs, timings, and token counts.
- **Supported platforms:** Windows and Linux are officially supported; macOS remains unsupported / best-effort only (non-blocking in CI).
- **Curated look roster:** The 17 looks and 21 colour themes stay frozen unless explicitly reopened by the owner.
- **Provider roster:** The five verified providers (Claude Code, Codex, Grok Build, Antigravity, and Gemini CLI) stay fixed for now; additional coding-agent providers will not be added unless sponsored.

---

## Phase 1 — `1.1.x`: Performance, Architecture & CI Optimization

- [x] **Event-driven transcript watching** — hybrid debounced `fs.watch` with error/ENOENT-safe fallback timer and clean watcher lifecycle in `lib/hub-server.js` alongside cached stat checks in `lib/transcript.js`.
- [x] **Change-stamped session-facts reads** — `size` / `mtimeMs` stamps, debouncing, and rate-limiting in `lib/hub-server.js` skip redundant `512 KiB` tail reads in `lib/session-facts.js` when sessions are idle.
- [x] **Renderer layer caching & viewport culling** — static ground and backdrop `OffscreenCanvas` caching in `media/engine-backdrop.js` and `media/engine-draw.js`, plus `120 px` viewport frustum culling in `media/engine-draw-rest.js` (`nexus-backdrop` 497-node median draw time cut from `4.3 ms` to `1.7 ms`).
- [x] **Split oversized modules by responsibility** — extracted `lib/replay-providers.js` from `lib/replay.js` and `lib/hub-alerts-state.js` from `lib/hub-core.js` with full `// @ts-check` coverage and unchanged behavior.
- [x] **Faster quality gate & modern GitHub Actions** — parallelized headless-browser checks in `test/looks.test.js` (cut runtime from `~84 s` to `26.6 s`) and upgraded `.github/workflows/test.yml` and `.github/workflows/release.yml` off Node 20 deprecation warnings.
- [x] **Zero-dependency benchmark harness (`tools/bench.js`)** — deterministic synthetic benchmark suite measuring hub ingest throughput, memory footprint, multi-MiB replay parsing, and 500-node frame draw timing (`--json` & Markdown).

## Phase 2 — `1.2.x`: Type Safety, Replay & Triage UX

- [x] **Extend `// @ts-check` to extension host, tools, and webview** — added dev-only ambient typedefs in `types/env.d.ts` (excluded from VSIX builds) and expanded `jsconfig.json` to `49` `.js` files covering `extension.js`, `lib/`, `tools/`, and core `media/` modules (`model.js`, `layout.js`, `nav.js`, `host-feed.js`) with `0` `tsc` errors.
- [x] **Replay timeline markers** — interactive markers (`#replay-markers`, `#replay-prev-mark`, `#replay-next-mark`) on the replay scrubber bar in `media/replay-host.js` for failures, waits, file clashes, and subagent bursts.
- [x] **Privacy-redacted replay export & import (`.wyarden-replay.json`)** — `lib/replay-export.js`, `#replay-export`, and `Wyarden 3D Monitor: Import Redacted Replay…` (`wyardenMonitor.importReplay`) export and reload strictly scrubbed hub events without prompts, commands, or raw secrets.
- [x] **Scene filter & focus bar** — compact button-only filter popover (`#filter-toggle`, `#filter-panel`) alongside **Ctrl+F** for Status (**All** / **Active** / **Attention**), Provider, and **Collapse subagents** without distorting the single-line toolbar.
- [x] **Session summary card & clash timeline** — compact `.inspector-summary` strip in `media/page-inspector.js` (duration, turns, tool counts, failure rate, top touched files, subagent count, context peak) plus ordered multi-writer `.clash-timeline` with one-click session jump buttons.
- [x] **Pinned sessions** — context `#pin-selected` button and filter-panel toggles keep chosen sessions fixed in leading column order via non-destructive `filterModel()`.

## Phase 3 — `1.3.x → 2.0`: Visual Signal & Multi-Host Scale

- [x] **In-scene context-fullness indicator** — subtle palette-driven clockwise context-pressure arc on active agent nodes when `context / contextMax >= 0.75` (`state.working` for `75%–84%`, `state.needs`/`state.failed` for `>= 85%`) in `media/engine-nodes.js` and `media/engine-draw-rest.js` without editing the frozen 17 looks.
- [x] **Cross-host summary awareness** — `wyardenMonitor.remote.showHostSummary` (boolean, default `true`) surfaces sanitized host/hub summary details in **Status**, remote status-bar tooltips, and `.env-badge` while preserving strict loopback-only hubs.
- [x] **Quiet status-bar alert counters** — when opt-in `failures` or `context` alerts are enabled and non-zero in the current workspace scope, compact counters (`$(error) N fail`, `$(warning) N%`) appear beside the status bar item and stay hidden when off or zero.
- [x] **Renderer ceiling evaluation (`tools/bench.js`)** — measured after all Phase 3 additions on Node `v26.7.0` (`win32/x64`): Hub ingest processed `12` sessions / `700` nodes / `4,128` events in `118.29 ms` (`34,899 events/sec`, `20.66 MB` heap, `93.80 MB` RSS); `3.00 MB` replay (`4,940` events) parsed in `154.14 ms` (`19.47 MB/s`); 500-node frame draw achieved `2.225 ms` median / `2.878 ms` avg (`+82.7%` headroom vs `16.67 ms` 60 fps budget) in `nexus` and `1.326 ms` median / `1.798 ms` avg (`+89.2%` headroom) in `skyline`. Canvas2D with `OffscreenCanvas` caching and viewport culling meets `2.0` targets with wide headroom; no WebGL backend is needed.

---

## Shipped in `1.0.0` (Completed Archive)

Released on GitHub Releases (`v1.0.0`), Open VSX, VS Code Marketplace, and `wyarden.com`:

- [x] **All five providers verified live** — Claude Code, Codex, Grok Build, Antigravity, and Gemini CLI (graduated from experimental via `tools/live-check.js --run --dir <trusted-folder>`).
- [x] **Multi-provider & subagent replay** — `Replay a Recent Session…` covers all five providers and merges Claude Code sibling/workflow subagent transcripts chronologically under live privacy rules.
- [x] **Context-window fullness & subagent parity** — token/context extraction across all five providers with documented model window fallback, plus subagent lifecycle and record inspection for Gemini CLI, Antigravity, and Grok Build.
- [x] **Five opt-in alerts (default off)** — `waiting`, `clash`, `context` (`≥ 85 %` with `< 70 %` hysteresis), `failures` (`≥ 3` consecutive), and `done` (`≥ 2 min` idle turn).
- [x] **Git worktree grouping, terminal fallback & remote clarity** — linked worktrees group under their open parent repo chip; double-click / **Ctrl+Enter** matches provider+cwd terminals and enriches `showSessionCommand`; remote windows display `WSL` / `SSH` / `Container` / `Codespaces` / `Tunnel` host badges.
- [x] **Curated `17`-look / `21`-theme roster & redesigned icon** — Glass Tower, Arena, and Abacus retired as looks with palettes preserved as standalone themes and clean saved-look fallback; Escher Nexus icon and matching 24×24 SVG shipped.
- [x] **Type safety, quality gate & demo tooling** — 38 modules (`35` `lib/` + `3` `tools/`) checked with `// @ts-check`, one-command `tools/check-all.js`, `tools/export-demo.js`, `tools/audit-looks.js`, `PROVIDERS.md`, `RUNBOOK.md`, and `docs/MILESTONES.md`.
