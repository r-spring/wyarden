# Wyarden user guide

Wyarden 0.6.0 shows live Claude Code, Codex, Grok Build, and Antigravity sessions. A session's working directory determines which workspace chip it appears under. **All open** shows the sessions across connected editor windows.

## Install and check the download

For the four-provider source build, run `node ui-concepts/monitor-3d-live/tools/pack.js` from the repository root. The packer writes `wyarden-monitor-3d-0.6.0.vsix` in `ui-concepts/monitor-3d-live/dist/`. In the Command Palette, choose **Extensions: Install from VSIX…** and select that file. After an update, reload each connected window once its active work is finished. Published previews list their own version, supported providers, and downloads. [Release downloads](https://github.com/r-spring/wyarden/releases)

You can also install the 0.6.0 build from a shell in the directory containing the VSIX.

```sh
code --install-extension wyarden-monitor-3d-0.6.0.vsix
codium --install-extension wyarden-monitor-3d-0.6.0.vsix
```

Use the command for your editor. Install the extension in each editor profile whose windows you want Wyarden to see. On Windows, the following command prints the local build's SHA-256. For a published VSIX, compare its hash with the checksum supplied for that version.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\wyarden-monitor-3d-0.6.0.vsix
```

For a release that supplies `SHA256SUMS`, run this command in the download directory.

```sh
sha256sum -c SHA256SUMS
```

## See the agents already running in a workspace

1. In VS Code or VSCodium, open the folder where the agent is working, or a parent folder that contains it.
2. Click **3D Monitor** in the status bar or run **Wyarden 3D Monitor: Open**. Pick the workspace chip above the scene, or choose **All open**.
3. Run **Wyarden 3D Monitor: Set Up Collectors…** for direct provider events. Review the changes, then follow the provider instructions below. Start or resume a session in the open workspace and ask it to read a file there.
4. Select the agent to inspect its calls and resources. Claude Code sessions and loaded Codex app-server threads can appear before a new call. Claude Code activity read from transcripts is marked **derived**.

Run **Wyarden 3D Monitor: Choose Workspace** if you prefer a list. A chip represents a connected editor workspace, which can contain several folders. **All open** combines these scopes. When two open folders overlap, Wyarden uses the closest matching folder. A Git worktree outside those folders has its own path, so add that worktree folder to the workspace or open it in another connected window.

| Session | Where to find it |
| --- | --- |
| Claude Code already running in an open folder or subfolder | Its workspace chip and **All open**. |
| Claude Code launched in a separate terminal | The same workspace chip, provided Wyarden can read its session files and its working directory matches the open folder. |
| Claude Code in WSL, SSH, or a container | The editor environment where the session runs. Each environment has its own session files and hub. |
| Codex | The matching workspace and **All open**. The shared app server can report a loaded thread’s activity. On Linux, Wyarden can also match an open thread to its workspace in Codex’s local index when the editor runtime supports SQLite. Its activity shows as **unclear** until observed. Approved hooks report individual tool calls. |
| Grok Build | The matching workspace and **All open** after the first supported event from a session with the Wyarden hooks loaded. On Linux an open session shows before that, and while it is idle, under the folder its process runs in. |
| Antigravity | The matching workspace and **All open** after its command hook reports a conversation or tool step. On Linux an open conversation shows before that, and while it is idle, under the folder its process runs in. |

## Read and navigate the scene

- In NEXUS, an agent is an icosahedron and a subagent is a dodecahedron. Other looks draw them in their own shapes, and the legend shows which. Zoomed out, each agent is named by its model and effort, such as "Opus 5.5 · xhigh". Zoom in for the first 30 characters of its session title, and closer still for its state, the workspace names and the names of tools, files and servers. The wheel zooms toward the pointer. Point to an agent to see more of its title and the call it is making now, or the last one it made.
- In NEXUS the view arranges each session's activity in a column, with its tools, MCP servers, and resources on floors. Each of the other 18 looks arranges the scene its own way: a street map, a tower, a page of music, a wall chart, and so on. In every look, lines show calls between nodes. As more elements arrive, floor tiles extend and the other looks add rows of elements to their layouts.
- Click any node for its whole readout in the inspector; only an agent takes a double-click. **List** opens the scene as text over it. Click a resource to follow its access feed. Each row shows the observed time, operation, member and source grade, plus the tool, caller and result when available. The newest 50 accesses stay visible even when the resource is idle. For a workspace folder or URL host, the feed includes other sessions in the current scope that accessed the same group. Double-click any element for expanded details. Press **Ctrl+Enter** on a file to open it beside the monitor. For a grouped set of files Wyarden offers a picker. It asks before opening a URL in your browser.
- Since 0.1.7, select a Claude Code agent to see the thinking its session has done, newest first, in the **Thinking** section under its details. It stays current while the agent is selected. In the 14 transcripts measured, most thinking left only a count. In six probe sessions, Claude Code wrote thinking text only when the session was started with the hidden `--thinking-display summarized` flag. For a session that has thought without that flag, the section counts the thoughts and says no text was recorded. A subagent's thinking is not shown.
- Since 0.2.1, select a Codex, Grok Build, or Antigravity agent to see its reasoning in the same **Thinking** section. Wyarden reads it from that tool's own record of the session. What you see depends on the tool:
  - **Codex** keeps reasoning text only while its reasoning summaries are on (the `model_reasoning_summary` setting in Codex's config), and not for every step. With summaries off, the section counts the reasoning and shows no text. In the Codex sessions measured on one machine, every turn since October ran with summaries off.
  - **Grok Build** and **Antigravity** record thinking text for many model calls, not all of them. The section shows the ones with text. When it says there is no thinking text, the agent may still have reasoned.
  - If the section says the record was not found, Wyarden keeps looking for it. A Codex thread whose history Codex has moved into its own database, and Codex running inside WSL, have no record Wyarden can read.
- If a Codex turn ends before its tool reports a result, the inspector shows **end not observed** and clears the open call. A later result updates that same call.
- Double-click an agent or press **Ctrl+Enter** to activate the connected editor window for its closest matching workspace. There it also shows the session's terminal (any of the four tools), Claude Code's chat panel, or an open Codex chat tab, when it can identify that exact session. A subagent takes you to its parent session’s workspace.
- Use **Look** in the bar to change how the scene is laid out, and **Theme** beside it to change its colours; any look can wear any theme (since 0.5.0). Each look but NEXUS arranges the scene its own way and moves the view its own way: dragging, the wheel, and selecting do what suits that look, and the two view buttons beside **Frame all** carry that look's names. NEXUS keeps the floors and columns. The look's name opens a list of 19 looks (Abacus, Apiary, Loom and Switchboard among them), the theme's name a list of 20 themes; **‹** and **›** step through each. The theme list shows the look's three best themes first. Until you pick a theme for a look, it wears the first of those that matches the editor's light or dark theme; after that the tab keeps your choice for that look. New sessions are framed automatically until you move the camera.
- To change a theme's colours, choose **Edit colours…** under the theme list. Wyarden copies that theme's colours into your user settings (`wyardenMonitor.themes`) and opens settings.json there; each value has a colour picker, and the monitor changes as soon as you save. Add an entry under a new name, with `"base"` naming a shipped theme, to make a theme of your own. Delete an entry to get the shipped colours back. Anything the monitor cannot use is listed under the theme list.

## Optional collectors

Run **Wyarden 3D Monitor: Set Up Collectors…**. Wyarden lists changes to the provider profiles found on this machine. Choose **Show every change** to inspect the redacted previews, then confirm. If a provider profile is missing, start that provider once and run setup again. Codex and Antigravity command hooks require Node.js on the editor's PATH and Windows PowerShell on Windows.

| Provider | What setup changes | How to see the next call |
| --- | --- | --- |
| Claude Code | Adds monitor entries to the discovered account `settings.json` files. | Restart an existing session if its calls still show as derived. Transcript discovery also works without setup. |
| Codex | Adds Wyarden command hooks to `hooks.json` in the Codex profile. | Restart Codex, open `/hooks`, review and approve the Wyarden commands, then start or resume a session. |
| Grok Build | Adds `hooks/wyarden-monitor.json` in the Grok profile. | Restart Grok, complete its normal workspace trust review if prompted, and start a turn. |
| Antigravity | Adds the `wyarden-monitor-antigravity` group to `~/.gemini/config/hooks.json`. | Restart Antigravity, complete its normal workspace trust review if prompted, and start a turn. |

Use collectors only on a single-user machine and keep an editor window with Wyarden open. While no editor runs the hub, another program on this machine could take its port, read the payloads and answer Claude Code’s and Grok Build’s hooks, which those tools act on. Providers send their hook payloads to the local hub, where Wyarden filters them for the scene. **Wyarden 3D Monitor: Status** shows the setup state for each provider, including Codex hooks awaiting approval.

To undo the settings changes, run **Wyarden 3D Monitor: Remove Collectors**. Review the target files, confirm, and restart the affected providers.

## Privacy and local state

Wyarden's hub listens on loopback on the machine where the editor extension runs. The monitor filters transcript and hook data to the fields needed by the scene, including names, relative paths, timestamps, and call outcomes. Prompts, file contents, and command lines are dropped from the view, except where an agent's thinking repeats them (see below). Session titles and the **Thinking** section may appear in the view, so check them before sharing a screenshot.

The hub keeps connection details in `~/.wyarden-monitor/hub.json`. The editor remembers the scope and view for each workspace. When no monitor tab is open, Wyarden pauses its session and transcript polling. Remote editor environments have their own sessions and hub.

When you open a session from its agent node, the monitor checks the local process list to match the session to this window. It keeps that information in memory only for the lookup.

Since 0.1.7, when you select a Claude Code agent, the editor window that opened the monitor reads that session's thinking from its Claude Code transcript and shows it in that monitor only. Since 0.2.1 the same holds for a Codex, Grok Build, or Antigravity agent, whose reasoning is read from that tool's own record of the session; Wyarden only lists folders to find that record, and reads nothing from it but the reasoning. Thinking is the model's own text, not yours, and it can repeat a prompt, a file's contents, or a command line. Wyarden sends it neither to another window nor to the shared hub, writes it nowhere, and clears it when you select something else. Check the **Thinking** section before you share a screenshot or paste it into a bug report.

## Troubleshoot

| Symptom | Check |
| --- | --- |
| No **3D Monitor** command | Open **Extensions** in this editor profile and confirm `r-spring.wyarden-monitor-3d` is installed and enabled. Try **Developer: Reload Window** after active work finishes. |
| A session doesn't appear | Open the folder that contains its working directory and try **All open**. Check **Wyarden 3D Monitor: Status** for that provider, restart it after setup, and ask it to read a local project file. For Codex, review the Wyarden entries in `/hooks`. |
| An agent is working in a sibling Git worktree | Add that worktree's folder to the workspace or open it in another window with Wyarden installed. |
| The first calls are marked **derived** | This is expected in transcript mode. After configuring collectors, start a new Claude Code session if you want direct events. |
| Files or commands appear incomplete | The view depends on the events the provider supplies. Shell calls do not say which files a script read or wrote. |
| An agent node can't open its session | Switch to the window that owns the session. Wait a moment if its terminal is still starting. If Wyarden can't match a Claude Code panel to its process, use the editor's existing panel or terminal. |
| New and old windows show different views after an update | Reload every window with the extension, or restart the editor after work finishes. One of the windows hosts the shared hub. |
| A session stays after exit | Claude Code session discovery tracks process exit. Providers with a session-end hook report closure. An Antigravity conversation without an end signal expires after 30 minutes of silence. |

Run **Wyarden 3D Monitor: Status** to open the Output panel. For a bug report, include your editor and extension versions, operating system, transcript or collector mode, and steps to reproduce with a disposable folder. Remove credentials, prompts, session titles, thinking text, and private paths before posting. [Open an issue](https://github.com/r-spring/wyarden/issues)

## Update or uninstall

Install the newer VSIX into each editor profile you use. Reload every active window when convenient so they all run the new version. To remove Wyarden, run **Remove Collectors** first if you enabled them, then uninstall the extension in each profile. After closing the relevant windows, you can remove the `~/.wyarden-monitor` directory to clear Wyarden's hub state.

For optional source builds and the license, see the repository overview. [Wyarden README](https://github.com/r-spring/wyarden#readme)
