# Wyarden 3D Monitor

A live 3D view of Claude Code, Codex, Grok Build and Antigravity activity in your open workspaces. [wyarden.com](https://wyarden.com) has more pictures and the first steps.

![The monitor: four agents, one from each provider, with lines to the tools they are calling and the files they touch](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/monitor.png)

The pictures here show invented demo sessions.

- **What it shows.** Each live session has one column in NEXUS, and a place of its own in every other look (see **Looks and themes**). The view shows subagents, tool calls, files, folders, addresses and MCP servers when the provider reports them. A call is a line from its start to its end.
- **How to read it:** an agent is an icosahedron and a subagent a dodecahedron, both in their provider's colour: Claude orange, Codex blue, Antigravity purple, Grok green. Zoomed out, an agent is named only by its model and effort (since 0.6.0); zoom in for the start of its tab's title, then its state and the names of tools, files and servers. Point at an agent to see more of its title. Select a Claude Code, Codex, Grok Build or Antigravity agent to read the thinking its session has done, under **Thinking** below the inspector (Claude Code since 0.1.7; the other three since 0.2.1). Captions have no background, so they hide nothing.
- **Which sessions.** A provider session belongs to an open workspace that contains its working directory. Wyarden reads Claude Code session files and can discover loaded Codex threads through an available local Codex app server. Grok Build and Antigravity appear when their hooks report activity; on Linux an open session of theirs that is idle appears too, found from the session file its process holds open. Sessions launched in external terminals can also appear.
- **A workspace is a window.** One chip for each open editor window, named as the window is titled. A window that holds several folders (a workspace file) is still one chip.
- **Which editors:** VS Code 1.88 and later, VSCodium and Code - OSS builds based on those versions, on Windows and Linux. One VSIX for all of them.

## Use it

1. Install **Wyarden 3D Monitor** from the Extensions view of each editor you use: it is on the VS Code Marketplace and on Open VSX as `r-spring.wyarden-monitor-3d`. Or download the VSIX from the [releases](https://github.com/r-spring/wyarden/releases) and use **Extensions: Install from VSIX…**. For a source build, run `node ui-concepts/monitor-3d-live/tools/pack.js` from the repository root.
2. Open the project folder that contains your agent's working directory. Add its worktree as a workspace folder if that worktree lives elsewhere.
3. Click **3D Monitor** in the status bar or run **Wyarden 3D Monitor: Open**. Pick a workspace chip or choose **All open**, then wait a few seconds for Wyarden to find the sessions already running there.

The monitor's commands are also in the **3D Monitor** sidebar (its icon is in the activity bar; right-click a row for all of them) and in the hover over **3D Monitor** in the status bar.

**After an update:** a window runs the new version once it has been reloaded (**Developer: Reload Window**), and the list of workspaces comes from whichever window runs the hub. So an update is complete when every window has been reloaded, or the editor restarted. A reload restarts every extension in that window, so do it when no agent there is in the middle of something.

Run **Wyarden 3D Monitor: Set Up Collectors…** to see the changes for the provider profiles already on this machine. **Show every change** opens the remaining redacted previews before confirmation. Start a provider once if its profile has yet to be created. Codex and Antigravity command hooks require Node.js 18 or later on the editor’s PATH and Windows PowerShell on Windows.

| Provider | After confirming setup |
|---|---|
| Claude Code | `settings.json` gets Wyarden’s HTTP hooks. Restart an existing session if its calls are still marked *derived*. Available transcripts still supply derived calls without hooks. |
| Codex | Restart Codex so it sees the commands in `hooks.json`. Open `/hooks`, review and approve the Wyarden commands in Codex, then resume or start a session. The monitor can show loaded app-server threads before native calls arrive. Approval status is checked through the `codex` executable on the editor’s PATH. |
| Grok Build | Restart Grok Build so it loads `hooks/wyarden-monitor.json` in its user profile. Start or continue a turn in an open workspace. |
| Antigravity | Restart Antigravity so it loads the `wyarden-monitor-antigravity` group from `~/.gemini/config/hooks.json`. Start or continue a turn in an open workspace. |

| Command | Does |
|---|---|
| Wyarden 3D Monitor: Open | Opens the floating monitor window. |
| Wyarden 3D Monitor: Choose Workspace | The same choice as the chips, as a list. |
| Wyarden 3D Monitor: Set Up Collectors… | Previews and adds Wyarden hooks in the provider profiles it finds. |
| Wyarden 3D Monitor: Remove Collectors | Previews and removes Wyarden hooks. Restart affected providers to unload hooks. |
| Wyarden 3D Monitor: Status | Prints each collector’s status and the hub’s figures to the Output panel. |

Click a node to select it and read all of it in the inspector: a tool's calls, a resource's live access feed. Only an agent takes a double-click. Press Ctrl+Enter on a file to open it in the workspace editor. For groups with several files, pick the file first. A searched folder opens in the workspace Explorer. Wyarden asks before opening an address in the browser.

**A double-click on an agent activates its workspace** (since 0.1.3; Ctrl+Enter does the same, and a subagent shows the session that started it):

- **Its Claude Code terminal** in the editor that owns it, when the session file names the process.
- **Its Claude Code chat panel** when the session's process can be confirmed in that editor.
- The status bar shows “3D Monitor: looking for the session…” during the lookup. Sessions without a discoverable terminal or panel still take you to their connected workspace.

Use the look and theme switchers, view buttons and keyboard controls in the monitor. **List** opens the same nodes as text over the scene; it starts folded away, and screen readers always have it. A session that starts is framed into view until you move the camera yourself.

## What you can see

A failed tool or MCP server carries a small cross. Select it, or its agent, for **Failed calls**: when each call failed, which tool, the files it touched and why.

![The Bash tool selected, with a cross, and its one failed call listed in the inspector](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/failed-calls.png)

Select an agent to read the thinking its session has done, newest first.

![The Claude agent selected, with three recorded thoughts under Thinking](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/thinking.png)

## Looks and themes

![The 15 looks on the same four sessions](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/looks.jpg)

![The theme list open over the Skyline look, each theme with a strip of its colours](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/themes.png)

Since 0.5.0 a look and its colours are chosen apart. A **look** is where things stand and what shape they are: 19 of them, in four groups (buildings, boards and maps, rings and webs, instruments). The four newest are Abacus, a counting frame; Apiary, a honeycomb; Loom, a warp of cloth; and Switchboard, a jack bay. A **theme** is the colours: 20 of them, and any look can wear any theme. NEXUS keeps the floors and columns; every other look has a space of its own (how a call is drawn, how the view moves, and what the two view buttons are called and do), and switching to one takes the view to its start. A state is never a colour: it is a mark beside the shape and a word in its caption.

- **Look:** the bar says **Look**, then three buttons. The name opens the list; click one, or use the arrow keys and Enter. Escape closes it. **‹** and **›** step to the previous and the next look.
- **Theme:** the same three buttons beside it. The list shows the look's three best themes first, then all the others, each with a strip of its colours. Your pick is kept for that look, also after a reload. Until you pick, a look wears the first of its three that matches the editor's light or dark theme (NEXUS wears Glasshouse in a light editor). **Editor colours** takes the editor's own.
- **Your own colours:** **Edit colours…** under the theme list copies the current theme's colours into your settings (`wyardenMonitor.themes`) and opens settings.json there, with a colour picker on each value. Save and the monitor changes at once. A new key adds a theme of your own, starting from `base`; remove an entry to go back to the shipped colours. The setting is a user setting only: a workspace's settings cannot change it.
- **Since 0.5.0** the old mock-up looks are gone or renamed: NEXUS mock-up and Glasshouse mock-up were removed, Glasshouse is now a theme on NEXUS, and the looks once named for their colours are named for their layout (Glass Tower, Board, Score, Arena, Star Chart).
- **More:** [LOOKS.md](LOOKS.md) is how to write a look or a theme.

## What it does on your machine

- **One connection per window.** Each window tells the hub its folders and keeps one loopback connection open. That connection is how a workspace counts as alive.
- **One hub per machine.** The first window to start runs it in a worker thread listening on `127.0.0.1`. Another window takes over when that window closes. Claude Code files, available Codex discovery and new hook events rebuild the view.
- **Local monitor files.** `~/.wyarden-monitor/hub.json` holds the listener’s port and tokens. Codex and Antigravity share `collector-v2.js` in the same folder so installed hooks survive extension updates. The editor remembers the workspace scope and view.
- **A double-click on an agent checks the process list** to find its terminal or chat panel. For a Codex, Grok Build or Antigravity session on Linux it also reads which of that tool's processes holds the session's own file open (names only; no file is opened). Connected editors can check for the session even with their own monitor closed. The results of the process check are discarded after the lookup.
- **Selecting a Claude Code agent reads its transcript** (since 0.1.7), in the editor window that opened the monitor, for its thinking. The transcript is found once, through Claude Code's session files; then its last 4 MB is read, and read again only when the file's size or time has changed, looked at every 3 seconds while the agent stays selected and that monitor is showing. Nothing of it is kept: the text is shown on that monitor's page and is gone when the selection moves.
- **Selecting a Codex, Grok Build or Antigravity agent reads that tool's own record of the session** (since 0.2.1), the same way, for its reasoning only. The record is found from the session's id by listing folders only; no record is opened to find it: Codex's day folders under `sessions` in its home (`CODEX_HOME`, else `~/.codex`); the folders under `sessions` in Grok Build's home (`GROK_HOME`, else `~/.grok`); Antigravity's `brain` folders under `~/.gemini`. A record not found is looked for again every 15 seconds. Once found, it is read as a transcript is: its last 4 MB, again only when it changed, looked at every 3 seconds. Nothing of it is kept.
- **Polling follows the monitor.** While a monitor shows a workspace, the hub reads Claude Code session files every 3 seconds, on Linux lists which Codex, Grok Build and Antigravity processes hold a session's own file open (process names, their folders and the names of their open files; no file is opened), checks available Codex discovery independently and reads available Claude transcripts every 0.7 seconds. The status bar shows live session counts during polling.
- **Privacy.** A hook payload or a transcript line holds prompts, file contents and command lines. The hub keeps a fixed list of fields and drops the rest before anything is stored or drawn: tool and server names, a path relative to the session's folder (the base name alone for a file outside it), an address without its query, times and results. A name or an id that does not look like one is replaced by a stand-in made from its hash. One text is kept that is the owner's own words: a session's title, as its tab shows it (it is held in memory and shown in the view; it is written nowhere). Since 0.1.7 there is a second exception, and it is not the owner's words: the thinking of the agent you select, a Claude Code agent and, since 0.2.1, a Codex, Grok Build or Antigravity agent too. It is the model's own text, and it can repeat a prompt, a file's content or a command line. The editor window that opened the monitor reads it from the session's transcript or its tool's own record, for that one session, and shows it on that monitor's page as text. It is sent to no hub and no other window, and written nowhere: no file, log, output channel, notification, status bar, or saved state of the editor or the page. It is gone when the selection moves. So check the Thinking section before you share a screenshot or paste it into a bug report.
- **Collector review.** Claude Code profiles include `~/.claude`, folders in `~/.claude-accounts`, and `CLAUDE_CONFIG_DIR` when set. Codex honors `CODEX_HOME` and Grok Build honors `GROK_HOME`. The previews show Wyarden’s own entries and hide settings values and tokens. Wyarden writes after confirmation and preserves other hooks.

To remove everything: run **Remove Collectors**, uninstall the extension, and delete `~/.wyarden-monitor`.

## Known limits

- **Codex Bash commands.** Select a Bash tool to see command text below each call’s time and result. The editor reads the recent part of that Codex session’s local record and holds matching commands in memory for the selected panel.
- **Use collectors on a single-user machine with an editor open.** Raw hook payloads can contain prompts, commands and file contents. While the editor is closed, another local program could take the hub’s port, read the payloads and answer Claude Code’s and Grok Build’s hooks, which those tools act on. Claude transcript discovery remains available without collectors.
- The monitor shows whether collectors are configured and whether Codex is waiting for approval. An already-running session can need a restart before the first hook arrives. The inspector indicates when a session has reported through a hook.
- Wyarden can show a session's terminal for any of the four tools, Claude Code's chat panel, and a Codex chat tab that is already open. Grok Build and Antigravity have no tab of their own for one session, so a session of theirs that runs outside a terminal only brings its editor window forward. On Windows the terminal of a Codex, Grok Build or Antigravity session is not found.
- Another extension can show the sessions Wyarden cannot (a board that runs a session on its own card, for example). Name its command in the setting `wyardenMonitor.showSessionCommand`, in your user settings. When a double-click finds no terminal or tab, the window that owns the agent's folder runs that command with `{ agent, session, cwd }`, and the command answers `true` when it showed the session. The setting is empty by default, and a folder's own settings cannot set it.
- A transcript does not say what a shell command read or wrote, and neither does a hook: a shell call has no file.
- The scene grows as sessions and resources arrive, within the hub’s 500-session retention limit.
- Session endings come from provider hooks or discovery when available. Wyarden drops a hook-only session after 30 minutes without activity if no end arrives.
- A crashed session whose process id was taken by another program can stay listed as alive.
- A remote window (WSL, SSH, a container) runs the extension on the remote side, so it has its own hub and shows that machine's sessions.
- **Cross-workspace actions require the updated extension** in the editor hosting the workspace and the editor hosting the hub.
- **A session in a board card's own terminal** is not a terminal the editor lists, so it cannot be shown from here; a message says so.
- **On Linux a chat panel may be refused.** It is shown only when the start time in the session's file equals the system's for that process. Whether Claude Code writes it so on Linux was not measured; if it does not, the message says the process "could not be confirmed". A terminal is shown either way.
- **A terminal that is still starting** when you double-click is not found: its process id is waited for 1.5 seconds. Double-click again.
- **In the transcripts measured, most thinking left no text.** In six probe sessions, Claude Code wrote the text of its thinking into the transcript only when the session was started with `--thinking-display summarized`, a flag `claude --help` does not list. For a session that has thought without that flag, the Thinking section counts the thoughts and says no text was recorded. Measured on 27 November: in the 14 transcripts measured, 374 of 380 thinking blocks had no text. By its code, Claude Code's own VS Code extension starts its panel sessions with that flag when `showThinkingSummaries` is true in your Claude settings; that was read, not run.
- **Thinking is read for the main session only,** and only from the last 4 MB of its transcript or record. A subagent's thinking is not shown (for Grok Build and Antigravity a subagent's or child conversation's record is not read), and the oldest thinking of a long session is not seen.
- **Codex shows no reasoning text while its reasoning summaries are off.** It keeps a summary only when they are on (`model_reasoning_summary` in its config), and not for every step. On the owner's machine every Codex turn measured since October ran with summaries off, and none of those reasoning records carried text, so for such turns the section counts the reasoning and shows no text. Whether today's model returns text with summaries on was not verified.
- **For Grok Build and Antigravity, "no thinking text" does not mean no thinking.** Their records cannot show reasoning that left no text, so the section counts only what has text.
- **A record that cannot be found shows "not found on disk".** That is so for a Codex thread whose history Codex moved into its own database, and for Codex running inside WSL, whose records would be on a network-style path that is refused on purpose. For Grok Build and Antigravity, that the hook's session id names the record was read in their guides, not measured.
- The tree view, the native context menu, and the three.js renderer are later phases.

## The parts

| File | What |
|---|---|
| `extension.js` | Hub client, commands, floating monitor and status bar item. |
| `lib/contract.js` | The shared rules: the hub's file, collector addresses, paths of both forms, the text that may be kept. |
| `lib/hub-client.js`, `hub-server.js`, `hub-core.js` | The hub: bind or connect and take over; the listener and timers; sessions, workspaces, one model for each scope. |
| `lib/normalise.js`, `lib/providers/` | Provider payloads, redaction and native collector configuration. |
| `lib/discover.js`, `transcript.js` | Live sessions from the CLI's session files; a session's calls from its transcript. |
| `lib/install.js`, `lib/collectors.js`, `lib/hook-bridge.js` | Reviewed setup and removal, collector status and command hook delivery. |
| `lib/view.js`, `actions.js` | The floating webview, its policy and double-click actions. |
| `lib/procs.js` | A process and its ancestors: which terminal, or which window, runs a session. |
| `lib/thinking.js`, `thinking-watch.js` | The selected agent's thinking, read from its transcript or record; the watch that reads it again when the file changes, every 3 seconds at most. |
| `lib/thinking-formats.js`, `thinking-records.js` | What a Codex, Grok Build or Antigravity record holds as reasoning; where that record is, found from the session's id by listing folders. |
| `media/` | The page, views, looks and scene model. |
| `test/` | `node --test "test/*.test.js"` runs everything; the page tests need Edge or Chrome and skip without one. |
| `tools/pack.js` | Makes the VSIX with Node's own zlib. It does not ship. |

## Borrowed code

The page's engine, looks, layout and model started from the simulated mock-up in `ui-concepts/monitor-3d/`, removed on 29 November 2026. Each file names its source, including what it took from the Entridir repository (GPL v3, as this repository), in a comment at its top.

## Support Wyarden

Thank you so much for using Wyarden. Building and maintaining an open-source tool takes a lot of late nights, and every install, star, bug report, and kind word genuinely means the world to me.

Wyarden is and will always be free to use. If it has been helpful in your daily work and you are in a position to support ongoing development, I would be deeply grateful for any contribution—no matter how small:

- **[GitHub Sponsors](https://github.com/sponsors/r-spring)** — one-time or monthly, directly through GitHub

Even if you cannot donate, sharing Wyarden or checking out my other open-source VS Code extension, **[Entomatical](https://github.com/r-spring/entomatical-public)** (a task board for coding agents), is already a huge help. Thank you again for being here and giving my work a try.
