# Wyarden 3D Monitor roadmap (post-`1.0.0`)

This roadmap plans the optimization, architecture, and feature work following the `v1.0.0` release. Items checked off under **Shipped in `1.0.0`** are already released; unchecked items below are planned for the `1.1.x` through `2.0` releases.

## Core invariants carried forward

- **Zero runtime npm dependencies:** All extension, hub, webview, and tooling code uses Node.js built-ins and the stable VS Code API only.
- **Strict loopback-only privacy boundary:** The hub binds to `127.0.0.1` and never stores prompts, command text, or arbitrary tool arguments — only clean identifiers, validated disk paths, scrubbed URLs, timings, and token counts.
- **Supported platforms:** Windows and Linux are officially supported; macOS remains unsupported / best-effort only (non-blocking in CI).
- **Curated look roster:** The 17 looks and 21 colour themes stay frozen unless explicitly reopened by the owner.

---

## Phase 1 — `1.1.x`: Performance, Architecture & CI Optimization

- [ ] **Event-driven transcript watching** — replace continuous 250 ms idle tail polling in `lib/hub-server.js` and `lib/transcript.js` with `fs.watch` (with a low-frequency fallback timer for platforms or filesystems where file notifications lag) to cut background wakeups and reduce event latency.
- [ ] **Change-stamped session-facts reads** — track `(size, mtimeMs)` stamps in `lib/hub-server.js` and `lib/session-facts.js` so idle sessions skip redundant 512 KiB tail reads during the 10 s `FACTS_EVERY_MS` refresh cycle.
- [ ] **Renderer layer caching & viewport culling** — cache static backdrops and floors onto `OffscreenCanvas` and skip off-screen node/edge geometry draws in `media/engine-draw.js`, `media/engine-nodes.js`, and `media/engine-space.js` to keep dense 10+ session / 500+ node scenes smooth.
- [ ] **Split oversized modules by responsibility** — break up the largest files (`lib/replay.js` at ~64 KB, `lib/hub-core.js` at ~52 KB, `media/model.js` at ~47 KB, `media/page.js` at ~46 KB) into focused modules with unchanged behaviour and full `// @ts-check` coverage.
- [ ] **Faster quality gate & modern GitHub Actions** — parallelize headless browser look verification in `test/looks.test.js` to cut the ~3 min `tools/check-all.js` runtime, and update `actions/checkout` / `actions/setup-node` in `.github/workflows/*.yml` off Node 20 deprecation warnings.
- [ ] **Zero-dependency benchmark harness (`tools/bench.js`)** — measure hub event throughput, memory footprint under 12 sessions / 500 nodes, multi-MiB replay parse time, and canvas frame draw cost on every optimization pass.

## Phase 2 — `1.2.x`: Type Safety, Replay & Triage UX

- [ ] **Extend `// @ts-check` to extension host, tools, and webview** — add dev-only ambient `.d.ts` typedefs (excluded from the VSIX allow-list in `tools/pack.js`) so `extension.js`, `tools/export-demo.js`, `tools/audit-looks.js`, and core `media/model.js` / `media/engine*.js` / `media/page*.js` modules type-check in `jsconfig.json` with zero build step.
- [ ] **Replay timeline markers** — render clickable markers on the replay scrubber bar for tool failures, permission/question waits, file clashes, and subagent bursts so long sessions can be triaged in one click.
- [ ] **Privacy-redacted replay export & import (`.wyarden-replay.json`)** — export and reload replays using only already-scrubbed hub events (never raw transcripts, prompts, command text, or secrets) for sharing bug reports and post-mortems.
- [ ] **Scene filter & focus bar** — add quick scene filters alongside **Ctrl+F** (**Active only**, **Waiting / Failed**, **Provider** filter, and **Subagents** collapse/expand) to cut visual clutter during multi-agent runs.
- [ ] **Session summary card & clash timeline** — show a concise summary card per session (duration, turns, tool count, failure rate, top touched files, subagent count, context peak) and an ordered multi-writer file timeline when inspecting clash arcs.
- [ ] **Pinned sessions** — allow pinning chosen sessions in fixed column/slot order so busy background agents do not shift the session being watched.

## Phase 3 — `1.3.x → 2.0`: Visual Signal, Ecosystem & Multi-Host Scale

- [ ] **In-scene context-fullness indicator** — show a subtle context-pressure gauge directly on agent nodes when context usage reaches `≥ 75 %` across the curated 17-look roster.
- [ ] **Additional local coding-agent providers** — onboard new local providers strictly from verified local records and hooks per [PROVIDERS.md](ui-concepts/monitor-3d-live/PROVIDERS.md) (starting with GitHub Copilot CLI, followed by OpenCode, Cursor Agent, or Aider as their hook/record formats stabilize), falling back cleanly to `cls.agent` / `cls.subagent` colours without touching the 17 looks.
- [ ] **Cross-host summary awareness** — surface an opt-in summary across local and remote (`WSL`, `SSH`, `Container`) editor hosts while keeping each host's hub strictly bound to its own loopback interface.
- [ ] **Quiet status-bar alert counters** — extend the status bar alongside the waiting bell with compact opt-in indicators for consecutive tool failures and high-context sessions (all alerts remaining off by default).
- [ ] **Renderer ceiling evaluation (`tools/bench.js`)** — use benchmark measurements from Phase 1 to decide whether Canvas2D with `OffscreenCanvas` caching meets `2.0` targets or whether an optional accelerated backend is warranted.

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
