# Wyarden 3D Monitor — Native Entomatica Add-on Specification (v2)

Status: specification for review (no code changes or reinstall yet).
Note: Wyarden remains uninstalled and its global per-hook collectors remain OFF until this rework is approved and explicitly enabled by the user.
Pairs with: Entomatica `docs/addons/v2/{README,schemas,migration}.md` (Add-on Protocol v2). Inside Entomatica's public repo this add-on is referenced generically as **Spatial Monitor**.

---

## 1. Mission & Zero-Overhead Dual-Mode Design

The 2026-12-25 uninstall happened because Wyarden's global `PreToolUse`/`Stop` command hooks spawned a Node process on every tool call across every session and timed out under heavy CPU load. The v2 rework fixes this structurally:

- **When running with Entomatica:** Wyarden reads Entomatica's native **Add-on Bus v2** directly—zero command hooks, zero duplicate transcript scraping, zero extra polling processes, and instant event-driven child-process visibility from `src/procs.rs`.
- **When running standalone:** Global command hooks stay **OFF by default**. Non-Entomatica sessions use passive sources (presence locks, transcript tailing, and opt-in OTLP telemetry per `docs/plan-passive-sources.md`).

| Mode | How it runs | Transport | Requires extra VS Code extension? |
|---|---|---|---|
| **Mode 1 · Embedded Native Add-on** (`mode: "hybrid"`) | Entomatica loads Wyarden's zero-dep Canvas2D `ui/` bundle inside an editor tab or floating window + `bar.pill` status button | Entomatica Bus v2 (or thin host-feed bridge inside `ui.panel`) | **No** — built right into Entomatica's add-on panel |
| **Mode 2 · Companion VS Code Extension** (`r-spring.wyarden-monitor-3d`) | Separate extension connects to `~/.entomatica/addons/bus.json` as highest-rank source (`entomatica: 4`) while optionally blending standalone "Other folders" sessions | Entomatica Bus v2 (Windows user-SID named pipe / Linux `0600` Unix socket) | Yes (optional, for users who also monitor non-Entomatica sessions) |

---

## 2. Manifest v2 & Capability Profile (`id: "wyarden.monitor-3d"`)

```json
{
  "schema": 2,
  "id": "wyarden.monitor-3d",
  "name": "Wyarden 3D Monitor",
  "version": "2.0.0",
  "description": "Real-time 3D activity, process tree, clash radar, and exact session navigation for Entomatica and standalone coding agents.",
  "publisher": { "name": "Wyarden", "ed25519": null },
  "mode": "hybrid",
  "entry": {
    "windows-x64": "bin/wyarden-bridge.exe",
    "linux-x64": "bin/wyarden-bridge"
  },
  "requires": [
    "board.tasks",
    "board.processes",
    "board.activity",
    "action.focus",
    "ui.panel"
  ],
  "optional": [
    "board.multi",
    "inspect.ondemand",
    "telemetry.usage",
    "ui.slots"
  ],
  "ui": {
    "panels": [
      { "id": "monitor", "title": "Wyarden 3D Monitor", "entry": "ui/page.html", "placement": "floating" }
    ],
    "slots": [
      { "id": "status-pill", "mount": "bar.pill" },
      { "id": "clash-badge", "mount": "card.badge" },
      { "id": "settings-pane", "mount": "settings.section" }
    ]
  },
  "storage": {
    "requested": true,
    "retention_options": ["volatile", "7d", "30d"],
    "default_retention": "volatile"
  }
}
```

### Capability rationale

- **`board.tasks` (required):** Real task cards, states, parent/subtask trees, DAG dependencies, attention, and waiting reasons.
- **`board.processes` (required):** Direct event-driven stream of every child process started by each session (zero extra polling).
- **`board.activity` (required):** Subagents, active tool/MCP calls, file touches, cross-task file clashes, and context budget arcs.
- **`action.focus` (required):** Exact 1-click return to a task's panel/terminal or file/diff.
- **`ui.panel` (required):** Renders the 3D Canvas2D scene inside Entomatica.
- **`board.multi` (optional):** Enables **All** + per-board workspace chips across all trusted Entomatica boards.
- **`inspect.ondemand` (optional):** Enables click-triggered Conversation, Terminal, Tool output, and File diff inspection without continuous background transcript reads.
- **`telemetry.usage` (optional):** Adds live token/cost readout badges beside context-pressure arcs when Measurement is active.
- **`ui.slots` (optional):** Mounts the compact live status pill (`bar.pill`) and file-clash card badges (`card.badge`).

Note: In zero-dependency Node companion mode (`r-spring.wyarden-monitor-3d`), the extension connects directly to Bus v2 without needing a native `bin/wyarden-bridge` binary; the embedded bundle ships zero runtime npm dependencies.

---

## 3. Bidirectional Entomatica ↔ Wyarden Contracts

### 3.1 `board.tasks` → Agent & Delegation Graph

Replaces fragile PID/cwd heuristics with authoritative board state (source rank `entomatica: 4`, above `hook: 3`, `transcript: 2`, `process: 1`):

| Entomatica `board.tasks` field | Wyarden model effect |
|---|---|
| `id`, `title`, `branch`, `worktree` | Authoritative task node identity, hover title, workspace chip mapping (linked worktrees automatically grouped under their parent board) |
| `parent`, `needs[]` | Exact delegation edges (parent ↔ subtask) and DAG dependency lines |
| `state` (`queued\|starting\|running\|review\|failed\|done`) | Node ring status & sector/state filter buckets |
| `attention` (`working\|idle\|waiting`) + `line` | Exact **Idle** parent indicator (`isIdleParent`), **Agent waits for you** alert, and live activity line |
| `provider`, `model`, `effort`, `place` | Provider color coding, model/effort badge, panel vs terminal indicator |
| `goal_mode`, `swarm_mode`, `checks`, `grade` | Compact status pips on node inspector & summary strip |

### 3.2 `board.processes` (`src/procs.rs`) → First-Class 3D Process Satellites

Entomatica already records every child process and sub-process via Windows Job Object notifications (zero idle CPU) and scoped Linux tree watches (`src/procs.rs`). Wyarden renders them as **first-class `process` satellite nodes** tethered to their owning task/parent process:

- Distinct silhouettes grouped by `Proc.kind` (all 14 exact kinds from `src/procs.rs`):
  - **Execution:** `test`, `build`, `server`, `script`, `shell`
  - **Tools & IO:** `git`, `install`, `mcp`, `browser`, `search`
  - **Agents:** `asks`, `provider`, `session`
  - **Fallback:** `other`
- Shows live `doing` summary, `program`, `pid`, elapsed runtime, exit code on end, and `shared` marker when a panel server owns a process whose attribution is shared.
- Command lines arrive pre-redacted by `vault::redact_display` inside Entomatica.
- **Zero wasted work:** When Wyarden is closed and unsubscribed, Entomatica stops emitting `board.processes` events entirely.

### 3.3 `board.activity` (`src/agents.rs` + `src/activity.rs`) → Subagents, Tools, Files, Clashes & Context Arc

| `board.activity` variant | Wyarden `lib/contract.js` / `media/model.js` mapping |
|---|---|
| `agent` | `subagent.start` / `subagent.update` / `subagent.end` nested strictly under caller (`parent`) |
| `call` | `tool.start` / `tool.end` / `tool.error` and `mcp.start` / `mcp.end` with exact duration & call ID |
| `resource` | `resource.touch` (`file`, `dir`, `url`, `mcp` × `read`, `write`, `search`, `call`) with recency-ordered slots & folder grouping |
| `clash` | Immediate cross-agent file-clash arc & alert between conflicting `task_ids` (no polling scan required) |
| `context` | In-scene context-pressure arc (`>= 75%` warm, high hot) driven directly by `used_tokens / limit_tokens` |

### 3.4 `inspect.ondemand` → Zero-Bloat Deep Inspector

Clicking any node in 3D fetches only what the user looks at—never keeping every session's transcripts or diffs buffered in RAM:

- Agent / subagent **Conversation** → `inspect.conversation(board_id, task_id, agent_id?, cursor?, limit?)`
- Agent **Terminal** → `inspect.terminal(board_id, task_id, lines?)`
- Tool / MCP call **Payload** → `inspect.tool(board_id, task_id, call_id)`
- File **Diff history** → `inspect.file_diff(board_id, task_id, path)`

### 3.5 `action.focus` → Exact 1-Click Return to Session

Replaces `lib/actions.js` heuristic window/terminal matching with Entomatica's authoritative single show-session path:

- Double-clicking an agent/subagent (or pressing `Ctrl+Enter`) calls `focus.session(board_id, task_id, agent_id?)` → focuses the exact Claude/Codex/Grok/Antigravity panel or card terminal, scrolled to the bottom. Never starts or resumes a stopped task.
- Double-clicking a file calls `focus.file(board_id, task_id, path, "diff" | "open")`.

### 3.6 `ui.slots` → Board Top-Bar Pill & Badges

- **`bar.pill`**: displays live triage counts right inside Entomatica's top bar (e.g., `3D · 2 idle · 1 wait · 1 clash`); clicking opens or focuses the `monitor` panel.
- **`card.badge`**: shows concise clash or active-process badge on affected task cards (e.g., `2 procs` or `clash`).
- **`settings.section`**: toggles standalone passive fallback, alerts, default look/theme, and `entomatica-sync` theme mode.

---

## 4. Visual, Performance & Accessibility Invariants

1. **Frozen 17 looks + 21 themes preserved:** Every new `process` node and Entomatica task badge must render cleanly across all 17 curated looks and 21 color themes (`media/looks.js`, `media/themes.js`).
2. **Entomatica Theme Sync (`entomatica-sync`):** A new dynamic theme option reads injected `--ea-*` CSS variables from Entomatica's `ui.panel` host so Wyarden seamlessly matches the user's active board theme (including custom Theme Editor themes) and respects `parts.json` visibility rules.
3. **Zero runtime npm dependencies & Canvas2D speed:** No WebGL rewrite, no bundler, zero runtime packages. Preserve `OffscreenCanvas` static backdrop caching + viewport frustum culling (~`2.23 ms` median at 500 nodes in `nexus`, `1.33 ms` in `skyline`).
4. **Compact multi-file & process grouping:** Collapse large file/process clusters by folder or `Proc.kind` so heavy multi-agent tasks remain readable while keeping every child inspectable.
5. **Keyboard & fallback parity:** Full synchronized keyboard-accessible list view (Tab, arrows, Enter to inspect, Escape to close, `Ctrl+Enter` to focus session, reduced-motion support) works even when 3D rendering is off or unavailable.

---

## 5. Live + History Scrubber Integration

Unifies live Entomatica streaming with Wyarden's Replay engine (`lib/replay.js` + `lib/replay-providers.js`):

- **Live mode** attaches immediately to Bus v2 snapshots + ordered events (`op: "upsert" | "delete"`, exact `gap` markers if a burst drops).
- **History mode** on an active or ended session streams historical events line-by-line (lifting the `20,000`-event `EVENTS_MAX` cap), joins smoothly to the live tail deduplicated by `(task_id, call_id / process_id)`, and provides rewind, `1×/4×/16×` playback, failure/wait/clash markers, and a 1-click **Jump to now** button.
- Before reading standalone provider records above a configurable threshold (default **50 MB** on disk), prompt with estimated load time/memory and offer **Load all**, **Load the last hour**, or **Cancel**.

---

## 6. Module Migration Map (`ui-concepts/monitor-3d-live/`)

| Action | File(s) | Details |
|---|---|---|
| **Add** | `manifest.json` | Entomatica v2 bundle manifest (`mode: "hybrid"`, `id: "wyarden.monitor-3d"`) |
| **Add** | `lib/entomatica-adapter.js` | Bus v2 local-socket/named-pipe client (Node built-ins only: `net`, `fs`, `crypto`), reconnect/gap recovery, translates `board.*` → `lib/hub-core.js` events at rank `entomatica: 4`, wires `focus.session`/`focus.file`/`inspect.*`/`ui.slots` |
| **Add** | `lib/embedded-bridge.js` | Thin host-feed adapter replacing `hub-client.js` when running inside Entomatica's embedded `ui.panel` |
| **Update** | `lib/hub-core.js` | Add `RANK.entomatica = 4`; accept `task.update`, `process.start\|update\|end`, and `clash.update` events without dropping unknown legacy clients |
| **Update** | `media/model.js`, `media/engine-nodes.js` | Add `process` node class (14 `Proc.kind` silhouettes + `doing` labels) and Entomatica task-state badges across all 17 looks |
| **Update** | `media/themes.js` | Add `entomatica-sync` reading injected `--ea-*` tokens |
| **Update** | `lib/replay.js`, `lib/replay-providers.js` | Replace full-tail buffering + `20,000` cap with streaming parser + 50 MB size warning + live tail join |
| **Keep** | `media/engine.js`, all 17 `look-*.js`, `nav.js`, `layout.js`, `page-*.js` | Reuse existing Canvas2D renderer, caching, frustum culling, and navigation intact |
| **Demote (opt-in OFF)** | `lib/collectors.js`, `lib/hook-bridge.js` | Never installed or run automatically; strictly opt-in fallback for standalone non-Entomatica sessions only |

---

## 7. Phased Delivery Roadmap

- **W-P1 · Bus v2 Adapter & Companion Mode:** Build `manifest.json` + `lib/entomatica-adapter.js` + `RANK.entomatica = 4`. Verify live multi-board streaming, zero hooks installed, and clean disconnect/gap handling against a synthetic Entomatica Bus v2 fixture.
- **W-P2 · 3D Process Satellites & Exact Focus:** Render all 14 `Proc.kind` silhouettes from `board.processes`, wire `board.activity` clashes & context arcs, and switch double-click/`Ctrl+Enter` to `focus.session` / `focus.file`.
- **W-P3 · Embedded `ui.panel`, `ui.slots` & Theme Sync:** Wire `lib/embedded-bridge.js`, `entomatica-sync` theme, `bar.pill` + `card.badge` slots, and `inspect.ondemand` click-to-load tabs (Conversation, Terminal, Tool, File diff).
- **W-P4 · Streaming Live + History Scrubber:** Lift the `20,000` cap with streaming parse, 50 MB size prompt, and seamless live-tail join with **Jump to now**.
- **W-P5 · Optional Passive Standalone Sources:** Complete passive OTLP receiver & live transcript tailing (`docs/plan-passive-sources.md`) strictly for standalone non-Entomatica sessions; keep global hooks permanently opt-in OFF.
