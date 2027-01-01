# Wyarden user guide

> **This guide is for version 1.3.0, the editor extension.** From 3.0.0 on, Wyarden is an Entomatica add-on without stores, collectors or a hub: see the [README](../README.md) to install it. Moving around the scene and the looks and themes work as described here.

Use Wyarden to see coding-agent activity in the folders you have open in VS Code or VSCodium. The screenshots show synthetic sessions. Look at a download’s release notes for the features shipped in that version. [GitHub releases](https://github.com/r-spring/wyarden/releases)

- [Install](#1-install-wyarden)
- [See your first session](#2-see-your-first-session)
- [Read the scene and inspector](#read-and-navigate-the-scene)
- [Set up collectors by provider](#optional-collectors)
- [Troubleshoot](#troubleshoot)
- [Update or uninstall](#update-or-uninstall)

## 1. Install Wyarden

Wyarden officially supports Windows and Linux, with VS Code 1.88 or later, VSCodium, or an equivalent Code – OSS build. macOS is not officially supported: any macOS process-discovery code is best-effort only and untested on real Mac hardware. Install Wyarden in each editor profile whose windows you want to monitor.

### From your editor’s extension store

1. Open **Extensions** in the activity bar or press **Ctrl+Shift+X**.
2. Search for `r-spring.wyarden-monitor-3d`. Confirm the name is **Wyarden 3D Monitor** and the publisher is **r-spring**.
3. Click **Install**. Open the extension’s details page to check its installed version.

[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=r-spring.wyarden-monitor-3d) · [Open VSX](https://open-vsx.org/extension/r-spring/wyarden-monitor-3d)

### From a GitHub release

1. On the latest release page, expand **Assets** and download `wyarden-monitor-3d-<version>.vsix`. Save `SHA256SUMS` in the same directory if you want to verify the package.
2. In the editor, press **F1**, type **Extensions: Install from VSIX…**, and select that command.
3. Choose the downloaded `.vsix` and confirm. Open Extensions to check the installed version.

[Latest GitHub release](https://github.com/r-spring/wyarden/releases/latest)

To check the download on Windows, open PowerShell in the download folder. Replace the angle-bracketed version in the filename with the one you downloaded. Compare the hash with the line for that file in `SHA256SUMS`.

~~~powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\wyarden-monitor-3d-<version>.vsix
Get-Content -LiteralPath .\SHA256SUMS
~~~

On Linux, open a terminal in the same folder and run `sha256sum -c SHA256SUMS`. The line for your VSIX should end in `OK`.

### From the source checkout

Install Git and a current Node.js LTS. Clone the repository, change into it, and run the packer.

~~~sh
git clone https://github.com/r-spring/wyarden.git
cd wyarden
node ui-concepts/monitor-3d-live/tools/pack.js
~~~

The output names the `.vsix` in `ui-concepts/monitor-3d-live/dist/`. Use **Extensions: Install from VSIX…** to install it. To use the editor CLI, run the command for your editor from the repository root. These filenames match source version 1.1.0.

~~~sh
code --install-extension ui-concepts/monitor-3d-live/dist/wyarden-monitor-3d-1.1.0.vsix
codium --install-extension ui-concepts/monitor-3d-live/dist/wyarden-monitor-3d-1.1.0.vsix
~~~

## 2. See your first session

1. Open a project with **File → Open Folder…** in your editor. Start or resume a coding-agent session in that folder or one of its subfolders. A separate terminal works when it shares the editor’s environment and the provider’s session files.
2. Click **3D Monitor** in the status bar. You can also press **F1** and run **Wyarden 3D Monitor: Open**. A **3D Monitor** icon in the activity bar opens the command list.
3. Click **All** to see every live session. Each named chip represents one editor window and may contain several folders. **Other folders** appears when a session works in a folder that no window has open, and shows those sessions. Use **Wyarden 3D Monitor: Choose Workspace** for the same choices in the Command Palette.
4. Ask the agent to read a small project file, such as `README.md`. Its node shows up in the scene when Wyarden observes the session. If tool calls are missing, complete the collector steps for that provider and run the task again.

To see the monitor at work before your own agents run, choose **Show a demo** in an empty monitor, or run **Wyarden 3D Monitor: Show Demo**. It plays invented sessions in a tab of its own. Nothing in the demo comes from your agents or reaches the hub.

To look back at a session that has ended, run **Wyarden 3D Monitor: Replay a Recent Session…** and pick it from the list. The list shows ended sessions whose records are on this computer across Claude Code (including its subagents’ own calls), Codex, Grok Build, Antigravity and Gemini CLI, newest first, without the ones still running. Each is named by the title its record gives it, or by its folder, never by a prompt. The replay opens in a tab of its own, rebuilt from the record through the same normaliser and under the same privacy rules as the live monitor. The bar along the bottom plays it, changes its speed, jumps between highlighted markers for failures, waits, clashes and subagent bursts, exports a privacy-redacted `.wyarden-replay.json` bundle, and goes back to any point. A very long record is replayed from part way in, and the bar says so. You can reopen exported bundles later with **Wyarden 3D Monitor: Import Redacted Replay…**.

[![All open selected above four demo sessions in the NEXUS view](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-overview.webp)](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-overview.webp)

A window’s chip shows the sessions whose working directory is inside one of its folders; Wyarden uses the nearest open folder that contains it. A session in a linked Git worktree of an open repository is grouped under that repository’s window chip too, even when the worktree folder itself is not open in an editor window. A session anywhere else, in a folder that no window has open and that is not a linked worktree of one, is under **All** and **Other folders**, named after its folder with **no window**. To move an unrelated folder under a window’s chip, use **File → Add Folder to Workspace…** or open the folder in another window with Wyarden enabled. When the editor runs in a remote host — such as **WSL**, **SSH** or a **Container** — Wyarden runs in that remote extension environment and shows a remote-host badge in the monitor bar and in **Status** so you can tell which host’s sessions you are watching (toggleable with `wyardenMonitor.remote.showHostSummary`).

## Read and navigate the scene

- **Move around in any look.** Left-drag to rotate, scroll the mouse wheel to zoom in or out, and right-drag to pan horizontally or vertically.
- **Resize the details panel.** Drag the line between the scene and the details panel. Double-click it to go back to the original size.
- **Find an agent.** In NEXUS and Board, each provider has a distinct shape. Agents and subagents are named only while you hover over them: an agent shows its model, its effort level below that, its title and its current or most recent call. An open ring means working and a filled dot means done. As you zoom in, tools, files and servers are labelled. **Frame all** brings the session nodes back into view.
- **Find by name.** Press **Ctrl+F** or **/** and type a model and effort together, such as **Astra xhigh**. You can also search for a provider, tab title, folder, subagent, tool, file or MCP server. **Up** and **Down** move through the matches, **Enter** selects one and moves the view to it, and **Escape** closes the box.
- **Follow its calls.** The lines connect agents to their tools, MCP servers, and touched resources. Hovering or selecting brightens the related connections. Select a workspace file for its edit history, or a tool or server for its calls. **Earlier** and **Later** move between calls on a tool.
- **Return to work.** Double-click an agent or press **Ctrl+Enter** to bring its editor window forward. Wyarden also shows the matching session’s terminal or known chat panel when it can identify it. **Ctrl+Enter** on a file opens it beside the monitor. Wyarden asks before opening a URL.

- **Filter and pin sessions.** Use the **Filter** button in the top bar to show **All**, **Active**, or **Attention** sessions, filter by provider, or collapse subagents into their parent sessions. You can also **Pin** any selected session from the top bar or filter popover so busy background agents never shift it out of the leading columns.

### Inspect an agent or subagent

Select an agent or subagent to see its compact summary strip (duration, turns, tool counts, failure rate, subagent count, context usage and peak, and top touched files), then choose **Conversation** for recorded prompts and replies, **Terminal** for recorded shell commands and output, or **Tool activity** for individual calls. Each tab opens on the newest part of the session. Choose **Load earlier** at the end of a list to read the part before it, as far back as the start of the session. Subagents show their own session records when available across Claude Code, Codex, Grok Build, Antigravity and Gemini CLI. Double-click a subagent to return to its parent session’s editor window.

A session’s details also show how full its context window is, read in tokens from the session record across all five providers (Claude Code, Codex, Grok Build, Antigravity and Gemini CLI). When a provider records the model’s context limit (as Codex does), Wyarden uses that number; otherwise it falls back to the model’s documented window size when known so it can still show the share used. Once context usage reaches `75 %`, the agent node in the 3D scene also shows a subtle context-pressure arc using your theme’s working (`75 %–84 %`) or attention (`>= 85 %`) colour.

[![Conversation tab with a checkout question and the agent’s reply](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-conversation.webp)](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-conversation.webp)

[![Terminal tab showing a Node test command and two passing tests](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-terminal.webp)](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-terminal.webp)

Each message, command, call, thought and edit shows when it happened. Something that is happening now says **Running now** with how long it has run, and the agent’s name says what it is doing and since when. Click the gear in the top right corner of the monitor, next to **Motion**, to choose how times are written: time and age, time only, age only or off; a 24-hour or 12-hour clock; seconds; and local time or UTC. Your choices are kept in your user settings under **Wyarden 3D Monitor › Timestamps**. **All settings…** in the same panel opens every Wyarden 3D Monitor setting.

The same panel turns on five opt-in alerts, all off at first: **Agent waits for you** shows a notice when a session starts waiting for your permission or your answer (**Show** goes to its window and, when Wyarden can find it, its terminal or chat); **Two agents write one file** warns when two sessions have written the same file; **Context nears limit (85 %)** warns when a session’s context usage reaches 85 % of its window; **Repeated tool failures** warns after consecutive failed tool or MCP calls in one session; and **Long task finishes (2 min+)** notifies when a turn that ran for at least two minutes ends. When **Repeated tool failures** or **Context nears limit (85 %)** is enabled and an active session hits that threshold, a quiet counter appears in the status bar as well. With collectors set up, they also work while no monitor tab is open. Each notice comes once, in the window whose folder the session works in, or in the window that runs the hub for a session in no open folder. The settings are kept under **Wyarden 3D Monitor › Alerts**.

**Thinking** displays recorded reasoning summaries for the selection when its provider left readable text. Claude Code transcripts and Codex turns can record counts without text. Codex depends on its reasoning-summary setting. Grok Build, Antigravity and Gemini CLI may record thinking for some calls. If Wyarden cannot find the session record, it keeps looking while that session is selected.

### Inspect a file or tool

Each workspace file has its own icon. Select it for an ordered **Clash timeline** when multiple agents edited the same file (with one-click buttons to jump to each writer session) and that agent’s recorded edits to the file, newest first, with diffs and timestamps when the provider supplies them. A file or folder outside the session’s folder has its own icon too, labelled with its whole path (`~/…` when it is under your home folder). Select it for the same edit history, or press **Ctrl+Enter** to open it. The files and folders a shell command names show up too, connected to the shell tool: what the command reads, writes, removes, copies or redirects to. Wyarden keeps a name only when it is on disk, or when the command clearly creates or removes it. A path held in a variable is followed when the command sets the variable itself, when it is the name of a loop, or when it is your home, temporary or app-data folder. The instruction files a Claude Code or Grok Build session loaded, such as `CLAUDE.md` or `AGENTS.md`, show up as files it read, connected to no tool. A command that wrote, moved or removed a file is in that file’s edit history as **Changed by a command**, with the command in place of a diff. An MCP tool, or another tool Wyarden has no list for, shows a file or folder when one of its arguments is that file’s whole path. Select a shell tool for its command and output, or a web search tool for the query and returned results. If a Codex turn ends before a tool reports a result, its call shows **end not observed** until a result arrives.

[![The checkout file’s edit history with a diff showing added and removed lines](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-file-diff.webp)](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-file-diff.webp)

### Change the look or colours

Choose **Look** for the arrangement and **Theme** for its palette. Click a name to open the list or use the arrow buttons to step through choices. The same theme can be used with any look. A look follows the editor’s light or dark setting until you choose a theme for it.

Click the gear and choose **Edit colours**, or choose **Theme → Edit colours…**, for a colour picker for each colour of the theme on screen: the page, the classes, the providers and the states. A colour shows in the scene while you choose it, and Wyarden keeps it in `wyardenMonitor.themes` in your user settings. **Reset colours…** restores the shipped colours. **Open settings file…** copies the whole theme into that setting and opens it, for the colours that have no picker. There you can also add a new name and set its `base` to a shipped theme to create your own. [Browse the looks](https://wyarden.com/#looks)

## Optional collectors

Collectors give Wyarden direct events from providers. Claude Code can also supply **derived** activity from its transcript and from each subagent’s own record, and a reachable Codex app server can report loaded threads before hooks fire. A Gemini CLI session shows without a collector while its record in `~/.gemini/tmp` has changed in the last 10 minutes.

1. Start each provider you want to monitor at least once so its profile exists.
2. Press **F1** and run **Wyarden 3D Monitor: Set Up Collectors…**.
3. Review the proposed files. Choose **Show every change** to inspect the redacted previews, then confirm the changes you want to apply.
4. Follow the restart or approval steps below. Run **Wyarden 3D Monitor: Status** to check each provider’s state, then ask your agent to read a file in an open folder.

| Provider | What Wyarden adds | What to do next |
| --- | --- | --- |
| Claude Code | Monitor entries in discovered profiles’ `settings.json`. | Start a fresh Claude Code session after setup if events still show as **derived**. |
| Codex | Wyarden command hooks in the Codex profile’s `hooks.json`. | Restart Codex, open `/hooks`, review and approve the Wyarden entries, and start or resume your session. |
| Grok Build | `hooks/wyarden-monitor.json` in the Grok profile. | Restart Grok Build and start a turn. Review the provider’s workspace trust prompt if it appears. |
| Antigravity | A `wyarden-monitor-antigravity` group in `~/.gemini/config/hooks.json`. | Restart Antigravity and start a turn. Review the provider’s workspace trust prompt if it appears. |
| Gemini CLI | `wyarden-monitor` command hooks under `hooks` in `~/.gemini/settings.json`. | Restart Gemini CLI and start a turn. Gemini CLI runs hooks only in folders it trusts. |

Collector commands require Node.js 18 or later on the editor’s PATH and Windows PowerShell on Windows. On Linux, Wyarden can discover idle Grok Build and Antigravity sessions (best-effort process-discovery code also exists for macOS, which is not officially supported and untested on real Mac hardware). On Linux it can also look up Codex threads when the editor runtime can read the local SQLite index.

Collector commands verify the local Wyarden hub before sending event data. If you previously set up HTTP collectors, run **Set Up Collectors…** again and restart those provider sessions to replace the older entries. Keep an editor window with Wyarden open to receive events. To remove Wyarden’s entries, use **Wyarden 3D Monitor: Remove Collectors**, review the preview, confirm, and restart the providers.

## Privacy and local state

- The shared hub listens on loopback where the editor extension runs. It holds scene metadata such as names, relative paths, times and call outcomes. For a file or folder an agent used outside its session’s folder, it holds the whole path, so that the monitor can tell two files with one name apart and open them.
- The hub does not hold a shell command’s text. It holds the paths of the files and folders the command names. To find them, it checks which of the command’s words are files or folders on this machine’s disk. For a variable, it uses the value the command itself gives it, and does not keep that value. From the environment it looks up only the home, temporary and app-data folders, never another variable. It never looks up a path on another machine.
- From a session’s record the hub reads which instruction files the session loaded, and keeps their paths. It does not keep their content.
- The hub does not hold a tool’s arguments either. From a tool it has no list for, such as an MCP tool, it keeps an argument only when the argument is, whole, the path of a file or folder on this machine’s disk. It keeps an address without its query.
- The editor reads the last 4 MiB of a parent agent’s record for its conversation, commands and thinking, and an earlier part each time you choose **Load earlier**. For a call’s details it reads the last 4 MiB, then the whole record when the call is older than that. It scans the selected subagent’s record and the selected file’s edit history for matching entries, then limits the amount shown. The text stays in the selected monitor window and clears when selection changes. Some fields may be unavailable.
- Wyarden writes connection information in `~/.wyarden-monitor/hub.json` and remembers the view and workspace scope in the editor. It pauses session and transcript polling when no monitor tab is open.
- Opening a session from its node checks the local process list to find its terminal or chat. The lookup keeps the results in memory while it runs.

Use demo sessions or redact prompts, session titles, commands, output and private paths before sharing screenshots or logs. [Privacy and security policy](https://github.com/r-spring/wyarden/blob/main/SECURITY.md)

## Troubleshoot

| What you see | What to check |
| --- | --- |
| No **3D Monitor** command | Confirm `r-spring.wyarden-monitor-3d` is installed and enabled in the active editor profile. Try **Developer: Reload Window** after active work finishes. |
| A session is missing | Try **All**: it shows every live session, and **Other folders** shows those in a folder that no window has open. Run **Wyarden 3D Monitor: Status**. Restart the provider after collector setup and send a small task. For Codex, check `/hooks` approval. |
| A Git worktree’s session is not under its project’s chip | A linked Git worktree whose `.git` points back to an open repository groups under that repository’s chip. If it is a separate clone or its parent repository is not open in any window, look under **All** or **Other folders**, or add the folder to an editor workspace. |
| Claude Code calls say **derived** | Wyarden is using the transcript. Install collectors and start a fresh session for direct events. |
| A tool or shell command has few details | Check what the provider recorded. A shell call lists the files and folders its command names that are on disk. It does not list what a script or program opens by itself, or a path held in a variable that an earlier command set or that is worked out while the command runs. An MCP tool lists a file only when an argument is the file’s whole path. For an older message, command or call, choose **Load earlier** in the session’s tab. |
| Double-click opens the window only | Wyarden found the workspace but could not match the terminal or chat, and a message in that window says so. Usually the session runs in the background (a board's helper run, `codex exec`) or has ended. A Codex thread that Codex's app server runs opens in Codex's chat tab, if the Codex extension is installed in that window. |
| Connected windows disagree after updating | One connected window runs the hub used by the others. From 0.6.10, the first window you reload after an update takes the hub over from an older one. From 0.6.9 or earlier, reload every window with Wyarden once its work finishes. |
| An Antigravity session stays after exit | Without an end event, an idle Antigravity conversation can remain visible for up to 30 minutes. |

To report a problem, run **Wyarden 3D Monitor: Status** and note your extension and editor versions, operating system, provider and the steps that reproduce it. Sanitize anything you share. [Open a GitHub issue](https://github.com/r-spring/wyarden/issues/new/choose)

## Update or uninstall

Update through the extension store you installed from, or install a newer VSIX. Reload each connected editor window after its active work finishes. After updating from 0.3.0 or earlier with collectors configured, run **Set Up Collectors…** again and review the updated entries in Codex’s `/hooks`.

To uninstall, run **Remove Collectors** if you enabled them, restart the affected providers, and uninstall Wyarden from each editor profile. To clear its local hub state, close the relevant windows and remove the `~/.wyarden-monitor` directory.

[Wyarden on GitHub](https://github.com/r-spring/wyarden) · [Changelog](https://github.com/r-spring/wyarden/blob/main/CHANGELOG.md)
