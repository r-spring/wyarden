# Wyarden 3D Monitor roadmap

This roadmap tracks the engineering work and release gates between the `0.6.x` line and `1.0`. Items marked done reflect code and tests in this repository; unchecked items are external verification steps, owner decisions, or release-time actions that have not happened yet.

Wyarden keeps zero runtime npm dependencies, keeps all session data local to the editor and loopback hub, and keeps the 17 looks and 21 themes frozen until the owner decides otherwise.

## Near-Term (`0.7.x`)

- [x] **Gemini CLI token usage & trusted-folder live-check flag** — `CONTEXT` token extraction for Gemini CLI records in `lib/session-facts.js`, plus `--dir <trusted-folder>` in `ui-concepts/monitor-3d-live/tools/live-check.js` so Gemini CLI hooks can be tested inside a folder Gemini CLI already trusts.
- [x] **macOS discovery & process-inspection hardening** — hardened `lsof` parsing, canonical path matching, and process discovery in `lib/procs.js` and `lib/discover.js` with unit coverage.
- [x] **Multi-provider session replay** — `Wyarden 3D Monitor: Replay a Recent Session…` covers Claude Code (merging sibling and workflow subagent transcripts chronologically), Codex, Grok Build, Antigravity, and Gemini CLI through the hub's normaliser under the same privacy rules as the live monitor.
- [x] **Context-window fullness across providers** — reads token usage across all five providers and falls back to documented model context windows when a provider does not report a limit.
- [x] **Live Gemini CLI verification pass** — ran `node ui-concepts/monitor-3d-live/tools/live-check.js --run --dir <trusted-folder> gemini` against live Gemini CLI (`0.62.0`) and confirmed **PASS** (`All 4 passed` across Claude Code, Codex, Grok Build, and Gemini CLI). Gemini CLI graduated from experimental.

## Mid-Term (`0.8.x`)

- [x] **Subagent parity across providers** — subagent lifecycle tracking and record inspection across Antigravity, Grok Build, and Gemini CLI alongside Claude Code and Codex.
- [x] **Expanded opt-in alerts** — added `Context nears limit (85 %)`, `Repeated tool failures`, and `Long task finishes (2 min+)` alongside `Agent waits for you` and `Two agents write one file`. All five alerts remain off by default.
- [x] **Zero-build type checking across `lib/`** — `// @ts-check` coverage across all 34 non-VS-Code modules under `ui-concepts/monitor-3d-live/lib/` in `ui-concepts/monitor-3d-live/jsconfig.json`, checked with external TypeScript and `@types/node` and zero runtime npm dependencies.
- [x] **Static website demo exporter** — `ui-concepts/monitor-3d-live/tools/export-demo.js` (`--check` and `--out <dir>`) validates `media/` and builds a deterministic, self-contained static demo bundle for `wyarden.com`.
- [x] **Read-only look & theme curation report** — `ui-concepts/monitor-3d-live/tools/audit-looks.js` (Markdown and `--json`) reports size, feature hooks, mesh complexity, and theme pairings for every shipped look without modifying files.
- [x] **Look roster curation** *(owner decision)* — finalized the `1.0` roster at 17 looks by retiring `glasshouse-original` (Glass Tower), `battle-neon` (Arena), and `abacus` (Abacus), preserving all 21 colour themes as standalone themes in `media/themes.js` and migrating retired saved look IDs cleanly (`tools/audit-looks.js` verifies the roster).

## Long-Term (`0.9.x → 1.0`)

- [x] **Linked Git worktree grouping** — sessions running in a linked Git worktree group under their parent repository's workspace chip when that repository is open in a window.
- [x] **Jump-to-session terminal matching** — improved terminal/chat matching and enriched `showSessionCommand` payload when double-clicking or pressing **Ctrl+Enter** on an agent.
- [x] **Provider extensibility guide** — `ui-concepts/monitor-3d-live/PROVIDERS.md` documents the adapter contract, privacy rules, collector hooks, and tests needed to add a new coding-agent provider.
- [x] **Remote-host clarity** — remote editor hosts (`WSL`, `SSH`, `Container`, and other remote authorities) show a clear remote-host badge in the monitor bar and in **Status**.

## Not planned for `1.0`

- **Official macOS support** — Wyarden officially supports Windows and Linux only. The owner has no Mac hardware, so macOS is not a `1.0` release gate. Existing macOS process-discovery code and the non-blocking macOS job in `.github/workflows/test.yml` remain best-effort only.

## `1.0` Release Gate Checklist

Every item below must be completed before bumping `package.json` to `1.0.0` and tagging `v1.0.0`:

- [x] **Gemini CLI live check** — `node ui-concepts/monitor-3d-live/tools/live-check.js --run --dir <trusted-folder> gemini` reported **PASS** against a real Gemini CLI session and experimental notices were removed.
- [x] **Owner look-roster decision** — retired `glasshouse-original`, `battle-neon`, and `abacus` as looks while keeping all 21 colour themes (`17` looks and `21` themes under the freeze, verified via `node ui-concepts/monitor-3d-live/tools/audit-looks.js`).
- [ ] **Website demo sync** — `public/` rebuilt for `v1.0.0` via `node docs/publishing/site/build.js`; awaiting owner's `pwsh docs/publishing/site/deploy.ps1` (YubiKey PIN + touch) to publish to `wyarden.com`.
- [x] **`v1.0.0` release & store publish prep** — bumped `ui-concepts/monitor-3d-live/package.json` to `1.0.0`, updated `CHANGELOG.md` and `docs/wyarden-guide.md`, passed full `tools/check-all.js` and `live-check.js --run`, and pushed `main` to trigger `.github/workflows/release.yml` (GitHub Release, Open VSX, and VS Code Marketplace).
