<p align="center">
<a href="https://robertspring.ca"><img src="https://img.shields.io/badge/robertspring.ca-5B5BD6?style=for-the-badge&logo=firefoxbrowser&logoColor=white" alt="My website: robertspring.ca"></a>
<a href="https://buymeacoffee.com/r.spring"><img src="https://img.shields.io/badge/Buy_me_a_beer-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black" alt="Buy me a beer"></a>
<a href="https://ko-fi.com/rspring"><img src="https://img.shields.io/badge/Ko--fi-FF5E5B?style=for-the-badge&logo=kofi&logoColor=white" alt="Support me on Ko-fi"></a>
<a href="https://github.com/sponsors/r-spring"><img src="https://img.shields.io/badge/Sponsor_on_GitHub-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="Sponsor on GitHub"></a>
<a href="https://github.com/r-spring/wyarden"><img src="https://img.shields.io/badge/Star_this_repo-24292F?style=for-the-badge&logo=github&logoColor=white" alt="Star this repo"></a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/r-spring/wyarden/main/ui-concepts/monitor-3d-live/media/wyarden-icon.png" width="76" height="76" alt="">
</p>

<h1 align="center">Wyarden 3D Monitor</h1>

<p align="center"><strong>See your coding agents at work — standalone or as a native Entomatica v2 add-on.</strong></p>
<p align="center">Follow Claude Code, Codex, Grok Build, Antigravity and Gemini CLI across your open editor windows, with live child-process trees, clash radar, and streaming session replay.</p>

<p align="center">
  <strong><a href="https://marketplace.visualstudio.com/items?itemName=r-spring.wyarden-monitor-3d">Install in VS Code</a></strong> ·
  <a href="https://open-vsx.org/extension/r-spring/wyarden-monitor-3d">Open VSX</a> ·
  <a href="https://github.com/r-spring/wyarden/releases/latest">Download the VSIX</a> ·
  <a href="https://wyarden.com/">Website</a> ·
  <a href="docs/v2-release-writeup.md">2.0.0 Release Writeup</a>
</p>

<a href="https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-overview.webp"><img src="https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-overview.webp" alt="Wyarden’s NEXUS view with four demo sessions above their tools, files and MCP servers. Each provider has its own colour." width="100%"></a>

*Wyarden source build with synthetic sessions.* [Releases](https://github.com/r-spring/wyarden/releases)

## What’s new in Wyarden 2.0.0

- **Native Entomatica Add-on System v2 companion & embedded panel (`wyarden.monitor-3d`).** When Entomatica is running, Wyarden connects directly to Entomatica Bus v2 (or runs embedded inside Entomatica as a `ui.panel`) for authoritative live tasks, all **14 `Proc.kind` child-process silhouettes**, task status pips, cross-task **clash radar**, exact one-click session and file focus, pull-only on-demand inspection, declarative top-bar/card slots, and the new **`Entomatica Sync`** live theme.
- **Full standalone support.** Works with or without Entomatica across Claude Code, Codex, Grok Build, Antigravity, and Gemini CLI—with **17 looks**, **21 shipped themes** (plus dynamic `Entomatica Sync`), and **streaming session replay** featuring a configurable **50 MB large-file guard** and **live tail join**.
- **Provider hook collectors are strictly opt-in and off by default.** `wyardenMonitor.collectors.autoUpdate` defaults to `false`. Wyarden never touches your provider hook configs unless you explicitly run **Wyarden 3D Monitor: Set Up Collectors…** and approve the diff preview.

Read the full story in the [Wyarden 2.0.0 Release Writeup](docs/v2-release-writeup.md).

## Start here

1. **Install Wyarden 3D Monitor.** In your editor’s Extensions view, search for `r-spring.wyarden-monitor-3d`. For a downloaded `.vsix`, press **F1** and run **Extensions: Install from VSIX…**. Wyarden officially supports Windows and Linux, with VS Code 1.88 or later or an equivalent VSCodium or Code – OSS build. macOS is not officially supported: any macOS process-discovery code is best-effort only and untested on real Mac hardware.
2. **Open the folder where your agent is working (or start Entomatica).** Press **F1**, run **Wyarden 3D Monitor: Open**, then click **All**. You can also click **3D Monitor** in the status bar. When Entomatica is running, Wyarden passively connects to its local Bus v2 (`wyardenMonitor.entomatica.enabled`, doing nothing when Entomatica is absent). An agent working in a folder no editor window has open, such as a sibling Git worktree, is shown under **All** and under **Other folders**.
3. **Send your agent a small task.** With Entomatica, live tasks, child processes, subagents, and file clashes stream in immediately with zero provider hooks. Standalone, Claude Code and other providers show activity from local records. If you also want direct provider hook events in standalone mode, collectors are **opt-in and off by default**: run **Wyarden 3D Monitor: Set Up Collectors…**, inspect and approve the diff preview, then restart the provider. In Codex, review and approve the Wyarden entries in `/hooks`.

[Follow the illustrated setup guide](https://github.com/r-spring/wyarden/blob/main/docs/wyarden-guide.md) · [Provider setup](https://github.com/r-spring/wyarden/blob/main/docs/wyarden-guide.md#optional-collectors) · [Troubleshooting](https://github.com/r-spring/wyarden/blob/main/docs/wyarden-guide.md#troubleshoot)

## Follow a session

- **See what’s happening.** Choose a workspace chip, **All**, or **Other folders** for sessions in a folder that no window has open. Follow an agent’s connections to its tools, files, MCP servers, and (with Entomatica) live child-process satellites across all 14 `Proc.kind` silhouettes, task pips, and cross-task clash radar. Hover over an agent for its title and latest call.
- **Inspect on demand.** Select an agent, or a subagent, for **Conversation**, **Terminal**, and **Tool activity**. Select a workspace file for its edit history, or a tool for outputs such as shell results and web searches. In Entomatica mode, deep inspection is pull-only on click. Double-click an agent to jump straight back to its editor window, terminal, or chat.
- **Replay long sessions without stalling.** Run **Wyarden 3D Monitor: Replay a Recent Session…** to stream ended or active sessions across all five providers, with a 50 MB guard (Load all, Load the last hour, or Cancel), live tail join for active sessions, and redacted `.wyarden-replay.json` export/import.
- **Choose your view.** **Look** changes the scene’s layout. **Theme** changes its colours. Wyarden ships with **17 looks** and **21 shipped themes**, plus **`Entomatica Sync`** to track your Entomatica board theme automatically.

<p>
  <a href="https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-conversation.webp"><img src="https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-conversation.webp" alt="Conversation tab showing a checkout question and the selected agent’s reply." width="49%"></a>
  <a href="https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-file-diff.webp"><img src="https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-file-diff.webp" alt="File inspector showing the removed and added lines of a checkout total change." width="49%"></a>
</p>

<p>
  <a href="https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-terminal.webp"><img src="https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-terminal.webp" alt="Terminal tab showing a recorded Node test command and its passing output." width="49%"></a>
  <a href="https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-looks.webp"><img src="https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-looks.webp" alt="The same demo sessions in Skyline, Apiary, Orbital and Switchboard." width="49%"></a>
</p>

Wyarden reads session details locally in the editor. The available detail depends on the provider and the records it keeps. [How the inspector and collectors handle local data](https://github.com/r-spring/wyarden/blob/main/docs/wyarden-guide.md#privacy-and-local-state)

## Build from source

Install Git and a current Node.js LTS, then run these commands in a terminal. The packer uses Node’s built-in modules.

~~~sh
git clone https://github.com/r-spring/wyarden.git
cd wyarden
node ui-concepts/monitor-3d-live/tools/pack.js
~~~

Open **Extensions: Install from VSIX…** in your editor and select the `.vsix` printed by the packer from `ui-concepts/monitor-3d-live/dist/`. The same VSIX works in the supported editors on Windows and Linux. For a published version, use the source archive attached to that release. [Build and verification instructions](https://github.com/r-spring/wyarden/blob/main/CONTRIBUTING.md) · [Releases](https://github.com/r-spring/wyarden/releases)

## Project links

[What changed](https://github.com/r-spring/wyarden/blob/main/CHANGELOG.md) · [Report an issue](https://github.com/r-spring/wyarden/issues) · [Report a security issue privately](https://github.com/r-spring/wyarden/security/advisories/new) · [Contribute](https://github.com/r-spring/wyarden/blob/main/CONTRIBUTING.md)

## Support Wyarden

Wyarden is free and open source under GPL-3.0, built and maintained by Robert Spring. Coding agents change every few weeks, and each provider needs its own account, usage and testing time. Donations pay for:

- **Continued development:** new features, fixes and releases.
- **Keeping providers working:** Claude Code, Codex, Grok Build, Antigravity and Gemini CLI, as each one changes.
- **More providers:** adding other coding agents to the supported list. [Ask for yours](https://github.com/r-spring/wyarden/issues/new/choose).

**[Sponsor on GitHub](https://github.com/sponsors/r-spring)**. Installs, stars, bug reports and contributions help too.

### Also from Robert: Entomatica

[Entomatica](https://github.com/r-spring/entomatica) is a VS Code board for coding-agent work. Each task gets its own card, Git branch and worktree. Run Claude Code, Codex, Grok or Antigravity on it, follow the session, and review the changes before they come back into your project. Wyarden shows each card’s agent at work. [Download Entomatica for Windows or Linux](https://github.com/r-spring/entomatica/releases/latest)

[License](https://github.com/r-spring/wyarden/blob/main/LICENSE) · [Robert’s GitHub profile](https://github.com/r-spring)
