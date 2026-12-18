# Wyarden 3D Monitor

**See your coding agents at work.** Wyarden draws live Claude Code, Codex, Grok Build, Antigravity and Gemini CLI sessions as a 3D scene across your open editor windows. Follow calls to tools, files, folders, addresses and MCP servers, then jump from an agent to the editor window where it is working.

![Four synthetic sessions in Wyarden’s NEXUS view, with call lines from agents to tools and files](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-overview.webp)

## Find an idle agent

Look for a green hourglass beside a parent agent or the green **Idle** label in the session list. The green count on a workspace shows how many parents are idle. **All** counts a shared session once. Child agents never contribute to either indicator.

Click a workspace name to filter the scene. Double-click it or press **Alt+Enter** on it to bring its open editor window forward. If that window has closed, Wyarden leaves it closed. **All** and **Other folders** only filter the scene.

## Get started

1. In VS Code or VSCodium, open the project folder where your agent is working. Add a sibling Git worktree as a separate workspace folder if the agent runs there.
2. Click **3D Monitor** in the status bar or press **F1** and run **Wyarden 3D Monitor: Open**. Pick a workspace chip or **All**. To see it at work before your own agents run, run **Wyarden 3D Monitor: Show Demo**. To look back at a Claude Code session that has ended, run **Wyarden 3D Monitor: Replay a Recent Session…**.
3. Ask the agent to read a project file. For direct tool events, run **Wyarden 3D Monitor: Set Up Collectors…**, review the preview, and restart the provider. In Codex, open `/hooks` and review and approve the Wyarden entries.

Wyarden officially supports Windows and Linux with VS Code 1.88 or later, VSCodium, and equivalent Code – OSS builds. macOS is not officially supported: any macOS process-discovery code is best-effort only and untested on real Mac hardware. After updating, reload each editor window when its active work is finished. Check provider setup and approval under **Wyarden 3D Monitor: Status**. [Illustrated setup and troubleshooting](https://github.com/r-spring/wyarden/blob/main/docs/wyarden-guide.md)

## See what a session did

Click an agent for its recorded **Conversation**, **Terminal** or **Tool activity**. Select a workspace file for the agent’s recorded edit history, or a tool for recorded search results, call details or command output. Double-click an agent to show its editor window and, when Wyarden can identify it, its terminal or chat.

![A recorded checkout conversation in the selected agent’s inspector](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/wyarden-conversation.webp)

Use **Look** to change the layout and **Theme** to choose its colours. There are 17 looks and 21 shipped themes. The examples use synthetic sessions. [Screenshot gallery](https://wyarden.com/#looks)

To be told when an agent waits for your permission or answer, or when two agents write the same file, turn on the alerts under the gear next to **Motion**.

## Local session data

Wyarden uses a local hub. The selected inspector reads a file’s edit history or recent session details from the provider’s local record in your editor window. Available detail varies by provider. Use collectors on a single-user machine with an editor window open. To undo changes, run **Wyarden 3D Monitor: Remove Collectors** before uninstalling. [Collector setup](https://github.com/r-spring/wyarden/blob/main/docs/wyarden-guide.md#optional-collectors) · [Privacy and local state](https://github.com/r-spring/wyarden/blob/main/docs/wyarden-guide.md#privacy-and-local-state)

## Support Wyarden

Wyarden is free and built by one person. Donations pay for new features and fixes, for keeping all five providers working as they change, and for adding more coding agents. [Sponsor on GitHub](https://github.com/sponsors/r-spring)

Also from the same maker: [Entomatical](https://github.com/r-spring/entomatical-public), a VS Code board that gives each coding-agent task its own card, Git branch and worktree, so you can review the changes before they land. Wyarden shows each card’s agent at work.

[Website](https://wyarden.com/) · [Source and releases](https://github.com/r-spring/wyarden) · [Issues](https://github.com/r-spring/wyarden/issues) · [GitHub Sponsors](https://github.com/sponsors/r-spring)
