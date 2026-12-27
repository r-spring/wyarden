# Wyarden 2.0.0 — Native Entomatica Add-on & Process Visualization

Wyarden 2.0.0 moves from heuristic-only hook scraping to first-class **Entomatica Add-on System v2** integration—while staying a full-featured standalone 3D monitor across Claude Code, Codex, Grok Build, Antigravity, and Gemini CLI.

---

## Why 2.0.0

Previously, seeing real-time tool events across providers required installing global per-hook command collectors that spawned a Node process on every tool call and reconstructed session ancestry from process heuristics and transcript files. Under heavy multi-agent load, spawning hook processes on every call competed for CPU with the agents themselves.

Wyarden 2.0.0 solves this structurally:

- **With Entomatica:** Wyarden (`wyarden.monitor-3d`) plugs straight into **Entomatica Bus v2** over a local Windows named pipe or Linux Unix socket—receiving authoritative tasks, event-driven child processes, subagents, tool calls, and file clashes directly from Entomatica's Rust engine with zero provider hooks and zero duplicate polling.
- **Standalone (no Entomatica):** Wyarden works out of the box across all five providers using passive local discovery and transcripts, with optional hook collectors strictly **off by default**.

---

## Authoritative Entomatica fusion (`RANK.entomatica = 4`)

Inside `lib/hub-core.js`, Wyarden ranks every signal source by authority:

| Source | Rank | Role |
|---|---|---|
| `entomatica` | **4** | Authoritative Bus v2 stream (tasks, processes, subagents, tools, clashes, context) |
| `hook` | 3 | Opt-in direct provider hook collector events |
| `transcript` | 2 | Local session transcript records |
| `process` / `sessions-file` / `gemini:record` / `codex:app-server` | 1 | Passive discovery and presence locks |

Because `RANK.entomatica = 4` sits above every heuristic source, Entomatica task state never gets overwritten by stale transcript polls or ambiguous PID matches—and when you also run standalone sessions in non-Entomatica folders, both streams blend cleanly in the same scene.

### All 14 semantic `Proc.kind` silhouettes

Entomatica's `board.processes` stream tracks every child process a task spawns (via Windows Job Objects and scoped Linux process-tree watches). Wyarden 2.0.0 renders them as first-class 3D process satellites tethered to their owning task with distinct silhouettes across all **14 `Proc.kind` categories**:

- **Execution:** `test`, `build`, `server`, `script`, `shell`
- **Tools & I/O:** `git`, `install`, `mcp`, `browser`, `search`
- **Agents:** `asks`, `provider`, `session`
- **Fallback:** `other`

Each satellite carries its live `doing` summary, program name, PID, runtime, exit code, and pre-redacted command line. When no monitor is subscribed, Entomatica stops emitting process events completely—zero idle overhead.

### Task pips, clash radar & exact navigation

- **Task pips & delegation:** Live cards surface parent/subtask trees, DAG `needs` links, check status, grade, goal/swarm indicators, and exact idle/waiting attention state.
- **Clash radar:** `board.activity` clash events immediately draw cross-task file-clash arcs between conflicting sessions and surface badge indicators—no polling scan required.
- **Exact session & file focus:** Double-clicking an agent invokes Entomatica's `focus.session` RPC (`action.focus`) to jump directly to the exact panel or terminal, and file actions use `focus.file` to open or diff workspace files without starting or resuming stopped tasks.

---

## Dual-mode UI: Floating window + Embedded `ui.panel`

Wyarden 2.0.0 ships as a `mode: "hybrid"` Add-on v2 package (`wyarden.monitor-3d`):

1. **Floating VS Code monitor extension (`r-spring.wyarden-monitor-3d`):** Connects passively when `~/.entomatica/addons/bus.json` exists (`wyardenMonitor.entomatica.enabled`, doing nothing when Entomatica is not running) while also monitoring standalone workspaces.
2. **Embedded Entomatica `ui.panel`:** Renders the exact same zero-dependency Canvas2D 3D scene directly inside Entomatica's sandboxed `WebviewPanel` using **`MonitorEmbeddedBridge`** (`lib/embedded-bridge.js`), which adapts `window.entomaticaAddon` (`onMessage`/`emit`) to the `MonitorHostFeed` contract with zero VS Code, filesystem, or shell APIs.
3. **Declarative board slots (`ui.slots`):** Publishes validated JSON descriptors for a top-bar status pill (`bar.pill`), file-clash task chips (`card.badge`), and structured settings (`settings.section`) without injecting any HTML into Entomatica's DOM.
4. **`Entomatica Sync` dynamic theme:** Alongside Wyarden's **17 looks** and **21 shipped themes**, the new **`Entomatica Sync`** theme (`entomatica-sync`) reads Entomatica's injected `--ea-*` CSS custom properties (`--ea-bg`, `--ea-fg`, `--ea-accent`, `--ea-border`, `--ea-ok`, `--ea-warn`, `--ea-err`) and updates the 3D scene live whenever you change board themes.

---

## Streaming session replay & live tail join

Long agent sessions can grow to tens or hundreds of megabytes of JSONL records. Wyarden 2.0.0 upgrades `lib/replay.js` with a streaming replay engine across all five providers:

- **Incremental streaming (`streamReplay`):** Parses session transcripts line-by-line instead of loading giant transcripts in a single blocking pass.
- **Configurable 50 MB guard (`wyardenMonitor.replay.largeFileMB`):** Files above the threshold (default `50` MB) prompt with an estimated load time and let you choose **Load all**, **Load the last hour**, or **Cancel** before parsing begins.
- **Live tail join (`joinLiveTail`):** Open a replay of a session that is still running, scrub its history, and join the live event tail seamlessly without duplicating recorded events.
- **Redacted replay bundles:** Export privacy-redacted `.wyarden-replay.json` files and load them back anytime via **Wyarden 3D Monitor: Import Redacted Replay…**.

---

## Privacy & user control

- **Collectors are strictly opt-in and off by default:** `wyardenMonitor.collectors.autoUpdate` defaults to `false`. Installing or updating Wyarden never writes to Claude Code, Codex, Grok Build, Antigravity, or Gemini CLI configuration files unless you explicitly run **Wyarden 3D Monitor: Set Up Collectors…**, inspect the diff preview, and approve it.
- **Pull-only on-demand inspection:** When connected to Entomatica with optional `inspect.ondemand`, Wyarden never scrapes conversation text, terminal output, or diffs in the background. It fetches bounded, secret-redacted slices (`inspect.conversation`, `inspect.terminal`, `inspect.tool`, `inspect.file_diff`) strictly when you click an agent, tool, or file.
- **Zero unrequested background writes:** Default add-on storage retention in `manifest.json` is `"volatile"`, and disconnecting or disabling Wyarden leaves zero leftover hooks or schema changes in your projects.

---

## Manifest capability summary (`wyarden.monitor-3d`)

- **Required:** `board.tasks`, `board.processes`, `board.activity`, `action.focus`, `ui.panel`
- **Optional (default off):** `board.multi`, `inspect.ondemand`, `telemetry.usage`, `ui.slots`

See [README.md](../README.md) for installation and quickstart, or [CHANGELOG.md](../CHANGELOG.md) for full release history.
