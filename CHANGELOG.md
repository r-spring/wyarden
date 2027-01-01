# Wyarden changelog

## 3.0.0

- **The VS Code extension is gone, and the add-on has a new id.** Wyarden now runs only inside Entomatica, as `entomatica.wyarden`. It replaces both the 1.x extension and the 2.0.0 add-on (`wyarden.monitor-3d`): remove the one you have, then install this. Version 1.3.0 stays the last one in the extension stores. Not carried over from 2.0.0: the process satellites and task pips, the `Entomatica Sync` theme and the streaming replay of large sessions.
- **The scene of 1.2 and 1.3 in the add-on.** File shapes and folder drawers, on-asset inspection, sharper lines, batched updates and idle marks work on Entomatica's boards. Double-clicking a board's chip does not bring a window forward, as Entomatica offers no such action.
- **Only open boards are shown.** A board has a chip, and its agents are in the scene, while a window shows it or a task on it is running. Boards appear and go within a few seconds as windows open and close. Replay still lists the tasks of closed boards. This needs an Entomatica version that reports which boards are open; with an older one every trusted board is shown, as before.
- **Resize the details panel.** Drag the line between the scene and the details panel, or focus it and use the arrow keys. In a narrow window, where the panel lies under the scene, the same line changes its height. Double-click or Enter gives the original size back. The scene also no longer blinks while its size changes.
- **Agent names show only on mouse-over.** The scene no longer writes an agent's or a subagent's name at rest, at any zoom or when it is selected. Point at one for its model, title, state and current or last call; the inspector still names the selected one. Workspace names on the floor stay.
- **Native Entomatica Add-on v2 architecture:** Wyarden is now a native Add-on for Entomatica (`manifest.json` schema v2, `id: "entomatica.wyarden"`, `mode: "hybrid"`, cross-platform `entry.node: "addon.js"`). Removed all redundant standalone collector installers, hook bridges, standalone HTTP hub, process scanners, raw transcript tailers, and standalone VS Code extension plumbing.
- **Reusable Entomatica Bus v2 JS Client (`lib/bus-client.js`):** Zero-dependency Unix socket / Windows named pipe NDJSON client supporting `hello` auth, `boards.list`, paginated `snapshot` (`board_id: "*"`), `subscribe`/`ack`, `grants.changed`/`gap`/`shutdown`, `inspect.*`, `focus.*`, `open.url`, `ui.slot.update`, `ui.panel.post`, and `control.announce_surface`.
- **Entomatica → Wyarden Live Adapter (`lib/ento-adapter.js`):** Maps `board.tasks`, `board.processes`, and all 5 `board.activity` variants (`agent`, `call`, `resource`, `clash`, `context`) into live scoped `MonitorModel` views, drives Entomatica `bar.pill` and per-card `card.badge` slots, routes inspector requests to `inspect.{conversation,terminal,tool,file_history,file_diff,activity_replay}`, and persists preferences atomically in `$ENTOMATICA_ADDON_DATA_DIR/prefs.json`.
- **Fixed >12-session clash alert blindspot (`lib/hub-alerts-state.js`):** Clash alert tracking now scans all board/scope models plus explicit engine clashes instead of only the 12-column `all` model.
- **Optional loopback browser view (`lib/web-server.js`):** Serves `ui/page.html` on `127.0.0.1:0` with a 256-bit bearer token, single-use SSE tickets, strict `Host`/`Origin`/`Sec-Fetch-Site` guards, and per-request CSP nonces.
- **Promoted repository layout to root:** Moved the active add-on out of `ui-concepts/monitor-3d-live/` to repo root (`manifest.json`, `addon.js`, `lib/`, `ui/page.html`, `media/`, `test/`, `tools/`) so `entomatica addons link` works directly on the repository.

## 2.0.0

- **Native Entomatica Add-on System v2 integration.** Ships `manifest.json` (`companion` mode) and a CSP-safe embedded `ui/page.html` panel wired through `lib/embedded-bridge.js`, connects passively to Entomatica Bus v2 when `~/.entomatica/addons/bus.json` is present, routes focus and on-demand inspection (`focus.session`, `focus.file`, `inspect.tool`, `inspect.file_diff`) through Entomatica first with seamless standalone fallbacks, and publishes live `bar.pill` (`status-pill`) and `card.badge` (`clash-badge`) slots.
- **14 `Proc.kind` process silhouettes and task pips.** Renders distinct 3D satellite meshes for all 14 Entomatica process kinds (`asks`, `provider`, `test`, `build`, `server`, `git`, `install`, `mcp`, `browser`, `search`, `script`, `shell`, `session`, `other`), live `task.update` metadata and pips (goal mode, swarm mode, checks, status), and cross-task `clash.update` arcs.
- **`Entomatica Sync` dynamic theme.** Automatically reads host `--ea-*` CSS variables for dark and light surfaces when embedded or synced with Entomatica while preserving all 21 shipped themes.
- **Streaming session replay with 50 MB guard and live tail join.** Streams large transcripts without the old 20,000-event cap, warns above `wyardenMonitor.replay.largeFileMB` (default `50` MB) with load-all / last-hour / cancel choices, and deduplicates overlapping history and live tail events chronologically.
- **Strictly opt-in collectors.** `wyardenMonitor.collectors.autoUpdate` defaults to `false` (off by default); Wyarden never installs or updates global provider hooks without explicit user action.

## 1.3.0

- **Read model names from across the room.** Model names stay large when you zoom out, with the effort level underneath. Short task titles help distinguish sessions running the same model. In NEXUS and Board, each provider has a distinct solid shape.
- **Follow one session in a busy scene.** Hover over or select an agent to highlight its calls while unrelated lines fade. An open ring marks work in progress and a filled dot marks completed work. Search by model and effort together with **Ctrl+F** or **/**.
- **Return to an open workspace.** Double-click its name or press **Alt+Enter** to bring its editor window forward. A single click still filters the scene. Green hourglasses and workspace counts show which parent agents are idle.
- **Live updates and reliability.** Wyarden batches scene updates, reuses transcript and diff elements, and tracks Gemini subagents through completion. The extension verifies the local hub before sending workspace data. Both stores receive the same build verified by the release workflow.

## 1.2.1

- **No more false "Needs you" for Codex auto-review and stuck waits.** Codex fires its `PermissionRequest` hook before its automatic Guardian reviewer (`approvals_reviewer: "auto_review"` / `"guardian_subagent"`) evaluates the call; Wyarden now reads the session rollout's active `approvals_reviewer` (and skips `dontAsk` / `bypassPermissions` modes) so auto-reviewed approvals never move a working Codex session into **Needs you**. For human-reviewed approvals, Codex waits now tie to the open `PreToolUse` call ID so `PostToolUse` clears them even when `tool_input` differs, `review_only` `PreToolUse` hooks no longer open orphan calls, and follow-up turns without `UserPromptSubmit` close cleanly on `Stop`.
- **Cleaner wait clearing across providers and hub handoffs.** Claude `Stop` and `StopFailure` now close any lingering permission or question wait, `turn.end` clears stale `agent.wait` metadata in the model, discovery-to-hook handoffs clear stale discovery waits once live hooks report activity, same-second `wait.end` events after a fresh `wait.start` are no longer dropped as duplicates, and idle Codex app-server threads ignore stale `activeFlags`.

## 1.2.0

- **Sharper zoomed-out 3D models and high-DPI rendering.** Mesh edges, floors, grids, calls, plinths, and scenery now scale cleanly with camera zoom and display pixel ratio (down to ~1 physical pixel on 2x and 3x screens) instead of staying fixed at full thickness. Neon edge glow fades out when zoomed out so closely packed models no longer bleed into one another, state-badge discs and resource activity marks scale proportionally, and the canvas now tracks native `devicePixelRatio` up to 3x across monitor and zoom changes.
- **3D resource differentiation, folder drawers, and on-asset inspection.** Files now render with distinct 3D silhouettes by type (code, test, config, document, style, media, folder), activity colours (edited, read, searched), folder identity accents and connecting rails, and recency-ordered slots. Large file lists compact into an Active Front Row plus collapsible 3D folder drawers that fan out into shelves on click while staying searchable with `Ctrl+F`. Double-clicking a resource, tool, or MCP server smoothly zooms in and opens an anchored on-asset inspection surface (`Esc` zooms back out).

## 1.1.5

- **Antigravity subagents show under the agent that started them.** Antigravity keeps the parent's id out of what its hooks send, so each subagent an Antigravity conversation started showed as an agent of its own: one conversation with five subagents read as six agents. The hub now reads the subagent's own record, whose first step names the conversation that sent it, and shows it as a subagent of that agent. Its start waits up to 10 seconds for that record, which Antigravity writes a moment after the start. Each subagent's calls stay its own, though subagents number their steps alike. On Linux and macOS a running subagent can still show beside its caller, when its conversation file is held open.

## 1.1.4

- **Double-click shows a Codex chat that is not open in a tab.** A Codex thread that Codex's app server runs (the Codex panel, or the Codex CLI on its shared app server) now opens in Codex's own chat tab, in the window that owns its folder. Before this, on Windows, Wyarden found no process for it and only brought the window forward. A Codex CLI run in a terminal and a `codex exec` run are not opened this way.
- **Double-click says why it only brought the window forward.** When a session has no terminal or chat to show (it runs in the background, such as a board's helper run, or it has ended), the window that comes forward now says so. Before this, it came forward silently, and whatever editor was open there looked like the session.

## 1.1.3

- **Collectors update themselves after an update.** The first window that runs a new version brings Wyarden's own collector entries and its collector command up to date where they are already set up, then says which files changed and what to restart. It never adds a collector you have not set up. Turn it off with `wyardenMonitor.collectors.autoUpdate`. Codex still asks you to approve a changed command in `/hooks`.

## 1.1.2

- **Set Up Collectors… no longer refuses a collector file with Windows line ends.** A `collector-v2.js` in the monitor folder that matched Wyarden's copy except for CRLF line ends (as a copy through a Git checkout on Windows leaves it) was reported as "differs from Wyarden's copy", and every collector showed as unavailable. Set-up now writes it again as it ships.

## 1.1.1

- **Codex users: approve the Wyarden hooks again.** On Windows the collector command changes (below), and Codex trusts a hook by its exact command. After **Set Up Collectors…**, restart Codex, open `/hooks` and approve the Wyarden commands.
- **Faster collectors on Windows:** **Set Up Collectors…** now writes a command that starts Node straight away for Codex, Grok Build, Antigravity and Gemini CLI, instead of going through Windows PowerShell. Each event took about 273 ms to start before and about 57 ms now, and two fire for every tool call. The command uses short paths with no spaces or quotes, so cmd, PowerShell and Git Bash all run it; where a path has no such form (short names switched off, or a home folder with a space), set-up keeps writing the PowerShell command. Existing entries are replaced in place.
- **Claude Code tool calls no longer wait for the collector:** its entries are now `async`, except **Stop** and **StopFailure**, which stay synchronous so the last event of a session is not lost. Run **Set Up Collectors…** once to update existing entries.
- **Antigravity on Windows:** an open Antigravity conversation now stays in the scene while it is idle, and comes back after the hub restarts (another window takes over, or the window that ran it closes). Wyarden finds open conversations from the presence locks Antigravity holds, and their folder from their transcript. Before this, Windows knew Antigravity sessions only from their hooks, so an idle one vanished after a hub restart or 30 minutes of silence until its next turn.

## 1.1.0

- **Claude Code collector hook timeout:** Increased the collector's hook command timeout from `2` seconds to `5` seconds so slower concurrent hook startups on busy Windows machines do not time out. **Set Up Collectors…** updates existing `2`-second entries.
- **Performance & architecture:** Hybrid event-driven `fs.watch` transcript tailing with fallback polling and debounced, change-stamped `session-facts` reads in `lib/hub-server.js`; static ground and backdrop `OffscreenCanvas` layer caching plus `120 px` viewport frustum culling in `media/engine-*.js`; extracted `lib/replay-providers.js` and `lib/hub-alerts-state.js`; parallelized `test/looks.test.js` checks and updated GitHub Actions workflows for Node 24; added zero-dependency `tools/bench.js` synthetic benchmark suite.
- **Type checking & DX:** Added dev-only ambient typedefs in `types/env.d.ts` (excluded from VSIX builds) and expanded `jsconfig.json` `// @ts-check` coverage to `49` `.js` files across `extension.js`, `lib/`, `tools/`, and core `media/` modules (`model.js`, `layout.js`, `nav.js`, `host-feed.js`).
- **Replay markers & redacted bundles:** Added interactive replay scrubber markers (`#replay-markers`, prev/next navigation) for failures, permission/question waits, file clashes, and subagent bursts, plus privacy-redacted `.wyarden-replay.json` bundle export and **Wyarden 3D Monitor: Import Redacted Replay…** (`wyardenMonitor.importReplay`).
- **Triage, filters & inspector:** Added a compact filter popover beside the top bar (**All** / **Active** / **Attention**, provider filters, and **Collapse subagents**) plus session pinning (**Pin** in toolbar/popover), a concise `.inspector-summary` session card (duration, turns, tool counts, failure rate, subagents, context usage/peak, top files), and an ordered multi-writer file clash timeline with one-click session jump.
- **In-scene context gauge, quiet alert counters & cross-host summary:** Added a palette-driven context-pressure arc around active agent nodes at `>= 75 %` (`state.working` for `75%–84%`, `state.needs`/`state.failed` for `>= 85%`), quiet opt-in status-bar counters (`$(error) N fail`, `$(warning) N%`) when failure/context alerts are enabled and active, and `wyardenMonitor.remote.showHostSummary` (`true` by default) to display or hide host summary details in **Status**, tooltips, and `.env-badge`.

## 1.0.0

- **Gemini CLI** graduated from experimental after passing live hook verification (`tools/live-check.js --run --dir <trusted-folder>`). Note that Gemini CLI only executes hooks in folders it trusts.

- **Wyarden 3D Monitor: Replay a Recent Session…** now replays ended sessions from all five providers — Claude Code, Codex, Grok Build, Antigravity and Gemini CLI — under the same local privacy rules as the live monitor. Claude Code replays merge each session’s sibling and workflow subagent transcripts into the timeline in chronological order, so subagent work appears alongside the main agent instead of being left out.
- Context-window fullness is shown across all five providers. Gemini CLI records now report token counts alongside Claude Code, Codex, Grok Build and Antigravity, and when a provider does not record its own context limit the monitor falls back to the model’s documented context window so the share used can still be shown.
- Subagent tracking and inspection now cover Gemini CLI, Antigravity and Grok Build alongside Claude Code and Codex, showing each subagent’s lifecycle, calls, thinking and recorded details in the scene and inspector.
- Three new opt-in alerts join **Agent waits for you** and **Two agents write one file** under the gear’s settings and **Wyarden 3D Monitor › Alerts** (all five remain off by default): **Context nears limit (85 %)** (re-arms once usage drops below 70 %), **Repeated tool failures** (3 or more failed tool or MCP calls in a row), and **Long task finishes (2 min+)** (when a turn that ran for at least two minutes ends). Each notice names the agent and offers **Show** to go to its session.
- Sessions running in a linked Git worktree now group under their parent repository’s workspace chip when that repository is open in an editor window, instead of splitting out under **Other folders**.
- Double-clicking a session or pressing **Ctrl+Enter** now falls back to matching editor terminals by provider and working folder — covering Gemini CLI, Grok Build and Antigravity as well as Claude Code and Codex — when process ancestry alone does not identify a tab. Custom `wyardenMonitor.showSessionCommand` handlers now also receive optional `title` and `pid` fields in their payload (`{ agent, session, cwd, title?, pid? }`).
- Remote editor windows show a host badge — **WSL**, **SSH**, **Container**, **Codespaces** or **Tunnel** (or `Remote (<name>)` for other remote authorities) — in the monitor’s top bar and in **Wyarden 3D Monitor: Status**, so it is clear which host the hub and sessions are running on.
- Curated `1.0` look roster: Wyarden now ships with 17 looks and all 21 colour themes. **Glass Tower** (`glasshouse-original`), **Arena** (`battle-neon`) and **Abacus** (`abacus`) were retired as looks; their colour palettes stay available as standalone themes (so custom colours and theme picks keep working), and a saved choice of a retired look falls back cleanly to **NEXUS**, **Control Room** or **Loom**.
- Development and release tooling: all 34 non-VS-Code modules under `ui-concepts/monitor-3d-live/lib/` are now checked with zero-build `// @ts-check` (`jsconfig.json`) with zero runtime npm dependencies; `tools/live-check.js --dir <trusted-folder>` tests Gemini CLI hooks in an existing trusted folder and checks `trustedFolders.json`; `tools/export-demo.js` (`--check`, `--out`, `--layout standalone|rt`, `--dry-run`) validates and exports a deterministic static demo bundle aligned with `wyarden.com`’s `public/monitor/` layout and strict no-inline-script CSP; `tools/audit-looks.js` produces a read-only report of all 17 looks and 21 themes; and `ui-concepts/monitor-3d-live/PROVIDERS.md` documents the adapter contract and privacy rules for adding a provider.
- Platform support: Windows and Linux are officially supported. macOS remains unsupported / best-effort only (unverified on real Mac hardware); its `lsof` parsing, `ps` process discovery and canonical path matching have been hardened in the meantime.

## 0.6.10

- The monitor uses far less of your computer and shows activity sooner. On Windows with Codex installed, the hub used 12 to 17 % of one processor core and now uses 2 to 3 %. Its peak memory went from about 480 MB to about 125 MB, and its usual memory from about 125 MB to about 105 MB. Activity read from a transcript reaches the scene in about 130 ms instead of about 380 ms, because transcripts are read every 250 ms instead of every 700 ms.
- Codex: when Codex does not answer the hub's question about its live sessions, the hub asks again later and later, up to every 30 seconds. Each question starts a Codex process, which can cost seconds of processor time on Windows. It asks again at the next look after an answer, a Codex hook, a thread a Codex process holds open, or a change to Codex's session list. The **Set Up Collectors** approval check is asked again only when `hooks.json` or `config.toml` changes, or after 10 minutes.
- With **Motion** on, a frame that only moves the dots along the lines redraws small squares around the dots instead of the whole scene. The page's drawing code uses about a quarter of the processor time it did. A moving dot is now drawn over other calls' lines.

- A file’s edit history lists the shell commands that wrote, moved or removed the file, labelled **Changed by a command**, with the command in place of a diff. Before, a file changed only through a shell said **No edits were recorded**.
- A tool shows the files and folders its arguments name, whatever the argument is called. This covers MCP tools and any tool the monitor has no list for, from every provider. Codex and Grok Build MCP calls show their files and addresses for the first time. An argument is kept only when it is, whole, the path of a file or folder on this machine’s disk. No other argument text is kept.
- A search of one file shows that file, not a folder. A file pattern such as `src/**/*.js` shows the folder it starts in. Grok Build’s web fetch shows its address.
- Antigravity’s command-line edits (`edit_file`) are shown as file changes: in the scene, in the file’s edit history and in the call’s details. Its subagent and question calls have their own class.
- Codex: a file change shows its diff in the call’s details again. Later Codex versions record changes in a new form, and the details were empty. Web searches and viewed images are in **Tool activity**, with details.
- Claude Code: an agent started by a workflow has its conversation, tool activity and thinking, and its edits are in a file’s history. Before, its record was not found.
- Grok Build’s calls are listed in **Tool activity** under their own names. More Claude Code and Antigravity calls have a title, such as a search’s pattern.
- Claude Code without collectors: a subagent’s calls, tools and files are shown, as **derived** activity. Wyarden reads each subagent’s own record beside the session’s transcript, a workflow’s agents included. Before, such a session showed only its own calls.
- The instruction files a session loaded, such as `CLAUDE.md`, `AGENTS.md` or a memory file, are shown as files it read, for Claude Code and Grok Build. No tool call reads them, so they were missing. Only their paths are kept. Codex and Antigravity do not record which files they loaded.
- A shell command’s files show up when the command holds a path in a variable. This covers a name the command sets itself (a text, a list, `Join-Path`), the name of a loop (`foreach`, `for … in`), what a pipe hands to `ForEach-Object`, and the home, temporary and app-data folders. A name set by an earlier command, or worked out while the command runs, is still skipped.
- A session’s model and effort are read as soon as the monitor opens. Before, they could take ten seconds to appear.
- Antigravity: with collectors set up, Antigravity no longer asks you about calls its own settings allow. The collector answered each tool call with `ask`, which Antigravity’s hook documentation says prompts for it. It now answers `allow`, which leaves the call to Antigravity’s own rules. Grok Build’s collector answers `allow` too, which changes nothing there but no longer writes a warning to Grok Build’s log on every call. Run **Set Up Collectors…** again to update the collector command.
- On Windows, Wyarden starts when the editor runs as administrator. Before, it stopped with “The monitor profile permissions could not be secured.”
- **Elbow Room**, the look and theme of bands and elbows, has a new name, new colours and new shapes: mint, steel blue, sand and coral blocks on a blue-black ground, and every corner that was round is now cut at 45 degrees. The frame, the rails, the lamps and the panels work as before. If you had chosen it under its old name, it stays chosen, and the colours you edited for it move to its new id in your settings, once.
- Elbow Room: the workspace chips stay on one line and scroll sideways. Without a condensed font, as on many Linux systems, they wrapped onto a second line and made the scene shorter.
- **Status** says when each collector last sent an event. When a collector is set up but nothing has arrived from it for two minutes while its provider’s sessions work, the monitor says so once, with **Open Status**. A session started before setup has to be restarted. Before, a collector that failed on every event, as Claude Code’s did in 0.6.7, still showed as installed.
- Alerts, off until you turn them on in the gear’s settings. **Agent waits for you** shows a notice when a session starts waiting for your permission or your answer, with **Show** to go to it. **Two agents write one file** warns when two sessions have written the same file. Each notice comes once, in the window whose folder the session works in, or in the hub’s window for a session in no open folder. The settings are kept under **Wyarden 3D Monitor › Alerts**.
- macOS, experimental: the monitor finds idle Codex, Grok Build and Antigravity sessions on a Mac too, as it does on Linux, from the process list and the session files each process holds open. It has not been tried on a real Mac yet. Tests run on macOS as well, but a failure there does not stop a release yet.
- **Wyarden 3D Monitor: Show Demo** plays five invented sessions in three windows in a tab of its own, the story the website shows. An empty monitor offers it with one button. The demo answers itself: nothing in it reaches the hub or comes from your agents.
- **Ctrl+F**, or **/**, finds a node by name: a session (by provider, tab title or folder), a subagent, a tool, a file or an MCP server. **Enter** selects the match and moves the view to it.
- After an update, the first window you reload takes the hub over from a window that still runs the older version, so you no longer have to reload every window for the new hub. This works from 0.6.10 on: a 0.6.9 hub stays until its own window reloads.
- With your system set to reduce motion, the **Motion** button reads **Motion off**, with the reason in its tooltip. Before, its longer label cut the look’s name short in a narrow tab.
- **Wyarden 3D Monitor: Replay a Recent Session…** lists the Claude Code sessions that have ended, newest first, by the title their record gives them. The one you pick opens in a tab of its own, rebuilt from its record with the record’s own times. A bar steps through it, plays it at 1×, 4× or 16× its own pace, and goes back to any point. The list is read from the records on disk when you ask, so a session from yesterday is there after a restart. Only Claude Code sessions can be replayed so far, without their subagents’ own calls.
- A session’s details say how full its context is, in tokens, read from its record for Claude Code, Codex, Grok Build and Antigravity. Codex also records its context’s size, so its sessions show the share used, as in **64k of 256k tokens (25 %)**.
- Gemini CLI, experimental, is a fifth provider. It was built from Gemini CLI 0.62.0's code and documentation and has not been tried with a live Gemini CLI session yet. A session shows while its record in `~/.gemini/tmp` changes, with its conversation, commands, thinking, model and edits. **Set Up Collectors…** adds command hooks to `~/.gemini/settings.json` for its calls and turns; they never approve or deny a call, and Gemini CLI runs them only in folders it trusts. Antigravity’s files are not touched.

## 0.6.9

- A new look, **Elbow Room**. Each session is a panel in a frame of bands and elbows. Its agent is the block in the corner, in its provider’s colour, and its subagents are the blocks up the side. Tools and resources stand in grids that grow upward. The MCP servers are dials on a rail below, and a call to one runs to it in square lines. **Wide panels** gives the columns more room, and **One panel** shows the selected session alone.
- A new theme, **Elbow Room**: flat coloured blocks on a dark ground, in condensed capitals. It changes the page round the scene as well as the colours. The bar becomes a band of blocks with an elbow at its left, a rail runs under the workspace chips and down the side panel, and each toggle has a lamp that lights when it is on. Every look can wear it, and each agent keeps its provider’s colour. The frame powers up when you choose the theme. Turn **Motion** on for blinking lamps, a light that runs along the rail and a readout in the corner of the scene.
- In a narrow tab the bar keeps to one line in every look. Before, **Motion** broke over two lines in most looks, which made the scene shorter and left no room for the title.
- Every conversation message, shell command, tool call, thought and file edit in the inspector shows when it happened. Work that is happening now says **Running now** with how long it has run, and an agent shows what it is doing and since when. The new gear in the top right corner, next to **Motion**, opens the settings: time and age, time only, age only or off; a 24-hour or 12-hour clock; seconds; and local time or UTC. The settings are kept in your editor settings under **Wyarden 3D Monitor › Timestamps**.
- **Edit colours** in the settings panel gives you a colour picker for each colour of the theme on screen: the page, the classes, the providers and the states. A colour shows in the scene while you choose it and is kept in your editor settings. **Reset colours…** restores the theme’s own colours, and **Open settings file…** opens the theme in your settings file for the colours that have no picker. **All settings…** opens every Wyarden 3D Monitor setting in your editor.
- A file or folder an agent uses outside its session’s folder keeps its whole path (`~/…` under your home folder). Each one has its own node, its edit history and diffs, and opens with **Ctrl+Enter**. Before, only the name was kept, so files with the same name shared one node that had no history. The local hub now holds these paths.
- A tool call older than the last 4 MiB of a long session shows its input and result. The inspector reads the whole record for it instead of showing **Input not recorded**.
- **Conversation**, **Terminal** and **Tool activity** have **Load earlier**, which reads the part of the session before the one shown, as far back as its start.
- A session that works in a folder no editor window has open is shown. Before, it was left out and its activity was discarded. It is under **All**, the chip that was **All open**, which now counts every live session, and under a new **Other folders** chip. It is named after its folder with **no window**. **Choose Workspace** lists **Other folders** too.
- The files and folders a shell command names are shown, connected to the shell tool: what the command reads, writes, removes, copies or redirects to. This covers Claude Code’s Bash and PowerShell tools and the shell tools of Codex, Grok Build and Antigravity. A name is kept only when it is on disk, or when the command clearly creates or removes it. The command’s text is still not kept. What a script or program opens by itself is not seen.

## 0.6.8

- On Windows, the Claude Code collector starts Node.js directly with an argument list. The earlier command line failed on every event where Claude Code runs hooks through Git Bash, so the monitor received no Claude Code events. Run **Set Up Collectors…** again to replace it, then start a fresh Claude Code session.

## 0.6.7

- Every look uses the same mouse controls. Left-drag rotates, the mouse wheel zooms toward the pointer, and right-drag pans. Star Chart also supports keyboard movement from its starting view.
- The inspector shows why an agent is waiting, opens subagent activity sooner, and preserves separate replies that use the same wording.
- Collector commands verify the local hub before sending event data. Run **Set Up Collectors…** again to update older collectors, then restart the affected providers and review any pending Codex hooks in `/hooks`.
- File actions check the resolved workspace path. The monitor applies stricter permissions to its local configuration and limits the amount of recorded activity it loads for display.

## 0.6.6

- Click a Claude Code or Codex subagent to read its recorded conversation, shell commands and output, and tool inputs and results. Thinking summaries remain available when recorded.
- Switch between sessions without waiting for the previous subagent transcript or tool lookup. An unchanged conversation or terminal readout stays in place during scene updates.
- Workspace files have individual nodes with recorded edit history, diffs and timestamps.
- Agent captions can use a second row when space is tight. The renderer reuses stationary geometry, combines solid-colour fills and caches repeated quiet status marks. Tiny file nodes keep their outlines and hit areas when zoomed out.

## 0.6.5

- The inspector opens on the work itself. File changes show the recorded diff, web searches show the query and returned URLs and results, and tool selections show the recorded request and response.
- Select an agent to read its conversation, shell commands and output, or recorded tool activity in the monitor. Thinking remains available below the conversation.

## 0.6.4

- Show the recorded command line for Codex Bash calls.

## 0.6.3

- Removed the List view and footer from the monitor. The scene supports keyboard navigation and announces the selected node and collector status to screen readers.

## 0.6.2

- Floor layouts reuse the projected corners and hit areas of stationary nodes during live updates. Camera movement, resizing, and changes to a node’s size or position refresh its geometry.

## 0.6.1

- The status line under the scene is gone for good. The hub's and the collectors' state is still said to a screen reader, and **Wyarden 3D Monitor: Status** prints it in the Output panel.

## 0.6.0

- Less text in the scene. Zoomed out, each session is named only by its model and effort ("Opus 5.5 · xhigh"), never by its provider. Zoom in a little and the first 30 characters of its title appear under that; closer still, its state and the names of tools, files and MCP servers. A look's own words, such as workspace names, come in with the titles. Pointing at a node still shows all of it.
- The hub reads each session's model and effort from the tool's own record: Claude Code's transcript, Codex's rollout file, Grok Build's `summary.json`, and Antigravity's transcript, where the level is part of the model's name.
- One click on any node gives the inspector's whole readout. Only an agent takes a double-click, which shows that session in VS Code. The inspector's "In VS Code" section is gone.
- The list is folded away at every width; **List** opens it over the scene. The figures strip under the scene is gone, and the status line shows only when the hub has a problem or a collector needs a step.
- The wheel zooms toward the pointer, so zooming in reaches any part of the scene. Apiary and Event Horizon now turn, tilt, pan and zoom freely: drag turns, Shift-drag or the right button pans.
- Loom: files, addresses and context lie on lanes of their own beside each thread, at 60 % of their old size.
- On Linux, open Codex desktop sessions appear in their own workspaces even when the shared Codex app server is unavailable. Wyarden reads the working directory for each open thread from the local Codex index.

## 0.5.5

[Download and release notes](https://github.com/r-spring/wyarden/releases/tag/v0.5.5)

- 0.5.5: four looks, each a space of its own. Abacus is a counting frame: drag slides the rods, the wheel steps from rod to rod, and selecting pivots onto a bead. Apiary is a honeycomb: drag looks across the comb, the wheel widens the lens, and selecting focuses a cell. Loom is a warp of cloth: drag pans along it, the wheel zooms, and selecting steps behind an agent. Switchboard is a jack bay: drag slides the strips, the wheel flies up and down the cords, and selecting aims at a jack. Each is its own theme.

## 0.5.4

[Download and release notes](https://github.com/r-spring/wyarden/releases/tag/v0.5.4)

- 0.5.4: on Linux, an open Grok Build or Antigravity session shows in the monitor while it is idle, and after an editor window was reloaded. Before, these two were known only from their hooks, so a session that was open but had not just acted was missing. The hub now also lists the sessions whose own files a Grok Build or Antigravity process holds open, every 3 seconds while a monitor is open. A session found this way stays until its process lets go of the file, not until 30 minutes of silence.

## 0.5.3

Every entry from here down to 0.1.4 is in this release. [Download and release notes](https://github.com/r-spring/wyarden/releases/tag/v0.5.3)

- 0.5.3: the build released on GitHub. It is the same monitor as 0.5.2 under a new number; nothing behaves differently.
- 0.5.2: a new setting, `wyardenMonitor.showSessionCommand`, names a command of another extension that can show a session Wyarden cannot, such as one a board runs on its own card. When a double-click finds no terminal or tab, the window that owns the agent's folder runs that command with `{ agent, session, cwd }`. It is empty by default and only your user settings can set it.
- 0.5.2: a double-click on a Codex, Grok Build or Antigravity agent now shows its session, as it did for Claude Code, also when the agent is in another editor window. An open Codex chat tab is shown, and a session of any of the three that runs in an editor terminal has that terminal shown (Linux: found from the process that holds the session's own file open). Before, these agents only brought their window forward. Grok Build and Antigravity have no tab for one session, so outside a terminal they still only bring the window forward.
- 0.5.1: the VSIX carries what an extension gallery shows beside the listing: links to the source, the issues and wyarden.com, a banner colour, and this changelog. The README has pictures of the 0.5 monitor. Nothing in the monitor behaves differently.
- 0.5.0: looks and colours are chosen apart. **Look** picks the layout and shapes (15 looks); **Theme** beside it picks the colours (16 themes), and any look can wear any theme. Each look offers its three best themes first and remembers your pick; until you pick, it follows the editor's light or dark theme. **Edit colours…** copies a theme's colours into the new user setting `wyardenMonitor.themes` and opens it, so you can change any colour or add themes of your own. The duplicate looks are gone: NEXUS mock-up and Glasshouse mock-up were removed, Glasshouse is now a theme on NEXUS, and the looks once named for their colours are named for their layout (Glass Tower, Board, Score, Arena, Star Chart). The header no longer says "Working mock-up".
- 0.4.1: pointing at a Codex agent shows its tab's title, as it already did for Claude Code. Wyarden reads the title from Codex's own `session_index.jsonl`, so it works without Codex's shared app server. Pointing at any agent also shows the call it is making now, or the last one it made and whether it failed.
- 0.4.0: each kind of tool call has its own shape and colour in every look: read, edit, search, run a command, web, start a subagent, ask you and MCP resource. Any other tool keeps the look's own shape. The legend lists them under **Tools**. A failed tool or MCP server has a small cross inside it. Select it, or its agent, to see **Failed calls**: when each call failed, which tool, the files it touched and why (error, denied or interrupted). The monitor never keeps a call's output, so the error message itself is not shown.
- 0.4.0: a **3D Monitor** sidebar, with its own activity bar icon, lists the monitor's commands; click a row to run it, or right-click any row for all of them. Hovering over **3D Monitor** in the status bar shows the same commands as links. VS Code lets an extension give a status bar item no right-click menu, so the hover stands in for one.
- 0.4.0, fixes from a whole-repo audit. **Security: the Antigravity collector no longer approves every tool call.** Its `PreToolUse` answer was `allow`, which Antigravity reads as "approve without asking"; it is now `ask`, which leaves the call to Antigravity's own permission rules. The local collector command is now `collector-v2.js`: run **Set Up Collectors…** again after updating, then approve the changed commands in Codex's `/hooks`. Also: on Windows a double-click opens a Claude Code chat-panel session again; a file or folder name cut right after a space no longer drops its events or its whole session; Codex's approval status no longer starts a Codex process every 8 seconds; F and R in the scene frame new sessions again; a session left out past twelve columns takes the next column that frees up, also after **Tidy**; Claude Code transcripts in folders with very long paths are found; a call whose end a transcript jump skipped is ended as unknown rather than left running; and a recorded control request can no longer be replayed to the monitor, so reload every editor window after updating.
- 0.3.0: each of the 16 newer looks now has a 3D space of its own, where 0.2.0 drew every look on the same floors and columns. A look's space says where things stand, how a call is drawn, how the view turns, drags and zooms, what selecting does, and what the two view buttons do and are called. Circuit City is a street map, Skyline a street of towers, Paper a page of music, Control Room a wall chart, Event Horizon a tunnel, Signal House a house plan. In every look nothing moves by itself, and a state is still a mark and a word. NEXUS and Glasshouse are unchanged.
- 0.2.1: the **Thinking** section now works for Codex, Grok Build, and Antigravity agents too; their reasoning is read from each tool's own record of the session, by the editor window that opened the monitor, and written nowhere. Codex keeps reasoning text only while its reasoning summaries are on (`model_reasoning_summary`); in the Codex sessions measured, every turn since October ran with them off, so those show a count and no text.
- 0.2.0 adds live Codex, Grok Build, and Antigravity sessions alongside Claude Code. The collector setup command previews the required provider configuration. The status command shows whether each provider is configured and whether Codex is waiting for hook approval.
- 0.2.0 also has 18 looks for the scene, where there were two. **Look** in the bar opens the list, and **‹** and **›** step through them. Until you choose one, the editor's theme picks NEXUS or Glasshouse. A look changes colours, shapes, lettering and a still backdrop; it moves nothing.

- 0.1.7: select a Claude Code agent to see the thinking its session has done, newest first, in a **Thinking** section under its details; it is read by the editor window that opened the monitor and by no other, kept current while the agent stays selected, and written nowhere. In the 14 transcripts measured, most thinking left only a count; in six probe sessions, Claude Code wrote the text only when started with `--thinking-display summarized`.
- 0.1.6 opens **3D Monitor** in a dedicated floating window. Open files, reveal searched folders, and show agent sessions across open workspaces from that window.
- 0.1.5: a new version number for the same code as 0.1.4, so that an installed copy can be told from an older 0.1.4 build. Nothing behaves differently.
- 0.1.4: the output channel no longer logs "onState failed: ReferenceError" each time the extension starts. Nothing else was affected.

## 0.1.3 preview

- First public preview of the standalone Wyarden 3D Monitor.
- See active Claude Code sessions and subagents alongside the tools, files, URLs, and MCP servers they use.
- Switch among open editor windows or use **All open**. Transcript mode works as soon as you install the extension. Optional collectors add direct call events after approval.
- Identify agents by provider colour and shape, see the window name on the tile, and point to an agent to see the session title.
- Open a session from its agent node when Wyarden can confirm its terminal or Claude Code panel is in the current window.
- Switch between NEXUS and Glasshouse, choose a file from the scene, and open it beside the monitor.

[Download and release notes](https://github.com/r-spring/wyarden/releases/tag/v0.1.3)

## Earlier prototypes

Versions 0.1.0 through 0.1.2 introduced the live Claude Code feed, the per-window scene, and the provider colours shown in the monitor.
