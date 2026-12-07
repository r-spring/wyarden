# Wyarden 3D Monitor roadmap

This roadmap tracks the engineering work and release gates between the `0.6.x` line and `1.0`. Items marked done reflect code and tests in this repository; unchecked items are external verification steps, owner decisions, or release-time actions that have not happened yet.

Wyarden keeps zero runtime npm dependencies, keeps all session data local to the editor and loopback hub, and keeps the 20 looks and 21 themes frozen until the owner decides otherwise.

## Near-Term (`0.7.x`)

- [x] **Gemini CLI token usage & trusted-folder live-check flag** — `CONTEXT` token extraction for Gemini CLI records in `lib/session-facts.js`, plus `--dir <trusted-folder>` in `ui-concepts/monitor-3d-live/tools/live-check.js` so Gemini CLI hooks can be tested inside a folder Gemini CLI already trusts.
- [x] **macOS discovery & process-inspection hardening** — hardened `lsof` parsing, canonical path matching, and process discovery in `lib/procs.js` and `lib/discover.js` with unit coverage.
- [x] **Multi-provider session replay** — `Wyarden 3D Monitor: Replay a Recent Session…` covers Claude Code (merging sibling and workflow subagent transcripts chronologically), Codex, Grok Build, Antigravity, and Gemini CLI through the hub's normaliser under the same privacy rules as the live monitor.
- [x] **Context-window fullness across providers** — reads token usage across all five providers and falls back to documented model context windows when a provider does not report a limit.
- [ ] **Live Gemini CLI verification pass** *(external gate)* — run `node ui-concepts/monitor-3d-live/tools/live-check.js --run --dir <trusted-folder> gemini` against a live Gemini CLI installation and confirm **PASS**. Gemini CLI remains marked **experimental** until this passes.
- [ ] **Real-Mac hardware verification & CI gate** *(external gate)* — verify and time discovery, process lookup, and live sessions on real macOS hardware, then remove `continue-on-error` from the macOS job in `.github/workflows/test.yml`. macOS remains marked **experimental** until then.

## Mid-Term (`0.8.x`)

- [x] **Subagent parity across providers** — subagent lifecycle tracking and record inspection across Antigravity, Grok Build, and Gemini CLI alongside Claude Code and Codex.
- [x] **Expanded opt-in alerts** — added `Context nears limit (85 %)`, `Repeated tool failures`, and `Long task finishes (2 min+)` alongside `Agent waits for you` and `Two agents write one file`. All five alerts remain off by default.
- [x] **Zero-build type checking across `lib/`** — `// @ts-check` coverage across all 34 non-VS-Code modules under `ui-concepts/monitor-3d-live/lib/` in `ui-concepts/monitor-3d-live/jsconfig.json`, checked with external TypeScript and `@types/node` and zero runtime npm dependencies.
- [x] **Static website demo exporter** — `ui-concepts/monitor-3d-live/tools/export-demo.js` (`--check` and `--out <dir>`) validates `media/` and builds a deterministic, self-contained static demo bundle for `wyarden.com`.
- [x] **Read-only look & theme curation report** — `ui-concepts/monitor-3d-live/tools/audit-looks.js` (Markdown and `--json`) reports size, feature hooks, mesh complexity, and theme pairings for every shipped look without modifying files.
- [ ] **Look roster curation** *(owner decision)* — the 20 looks and 21 themes stay frozen; whether to keep or retire any looks remains the owner's choice (Wyarden collects no telemetry, and `tools/audit-looks.js` supplies objective maintenance data).

## Long-Term (`0.9.x → 1.0`)

- [x] **Linked Git worktree grouping** — sessions running in a linked Git worktree group under their parent repository's workspace chip when that repository is open in a window.
- [x] **Jump-to-session terminal matching** — improved terminal/chat matching and enriched `showSessionCommand` payload when double-clicking or pressing **Ctrl+Enter** on an agent.
- [x] **Provider extensibility guide** — `ui-concepts/monitor-3d-live/PROVIDERS.md` documents the adapter contract, privacy rules, collector hooks, and tests needed to add a new coding-agent provider.
- [x] **Remote-host clarity** — remote editor hosts (`WSL`, `SSH`, `Container`, and other remote authorities) show a clear remote-host badge in the monitor bar and in **Status**.

## `1.0` Release Gate Checklist

Every item below must be completed before bumping `package.json` to `1.0.0` and tagging `v1.0.0`:

- [ ] **macOS CI gate** — verified and timed on real Mac hardware, with `continue-on-error` removed from the macOS job in `.github/workflows/test.yml` and experimental notices updated.
- [ ] **Gemini CLI live check** — `node ui-concepts/monitor-3d-live/tools/live-check.js --run --dir <trusted-folder> gemini` reports **PASS** against a real Gemini CLI session and experimental notices are updated.
- [ ] **Owner look-roster decision** — review `node ui-concepts/monitor-3d-live/tools/audit-looks.js` and decide whether the `1.0` look roster stays as-is or retires any looks under the freeze.
- [ ] **Website demo sync** — export the `1.0` bundle with `node ui-concepts/monitor-3d-live/tools/export-demo.js --out <dir>` and deploy it to `wyarden.com` using the external site deployment scripts.
- [ ] **`v1.0.0` release & store publish** — owner bumps `ui-concepts/monitor-3d-live/package.json` to `1.0.0`, updates `CHANGELOG.md` and source-build docs, runs the full `live-check.js --run` pass, tags `v1.0.0`, and publishes to VS Code Marketplace and Open VSX.
