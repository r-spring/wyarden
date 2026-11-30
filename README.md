# Wyarden 3D Monitor

Wyarden shows coding agents working in your open workspaces, including sessions launched from a separate terminal. The 3D view connects each session to the tools, files, URLs, and MCP servers its provider reports.

The **0.6.0 source build** supports live **Claude Code, Codex, Grok Build, and Antigravity** sessions. Build the VSIX from this checkout using the commands below. For a published build, check the provider support listed with that release. [Release downloads](https://github.com/r-spring/wyarden/releases) · [User guide](https://github.com/r-spring/wyarden/blob/main/docs/wyarden-guide.md)

![The monitor: four agents, one from each provider, with lines to the tools they are calling and the files they touch](https://raw.githubusercontent.com/r-spring/wyarden/main/docs/img/monitor.png)

The picture shows invented demo sessions. [wyarden.com](https://wyarden.com) has more.

## Install and see the agents already running

1. Install **Wyarden 3D Monitor** from your editor's Extensions view (VS Code Marketplace or Open VSX, `r-spring.wyarden-monitor-3d`), or install a VSIX using **Extensions: Install from VSIX…**. After an update, reload your connected editor windows when their active work is finished.
2. Open the project folder where your agent is running. Agents whose working directory is in an open folder or one of its subfolders are eligible. Open a sibling worktree as an additional folder if its path sits outside the workspace.
3. Click **3D Monitor** in the status bar or run **Wyarden 3D Monitor: Open**. Pick the workspace chip for that editor window or choose **All open**.
4. Run **Wyarden 3D Monitor: Set Up Collectors…** and review the proposed changes. Restart Codex and approve the Wyarden commands in `/hooks`. Restart Grok Build and Antigravity to load their hooks. Give each provider a task in an open project, such as reading a project file. Its name and tool activity appear under that workspace and **All open**.

Claude Code sessions can also appear from their existing session files, with transcript activity marked **derived**. Codex can show threads loaded by a reachable local app server before hook activity arrives. Use collectors on a single-user machine and keep an editor window with Wyarden open. [Collector setup and privacy](https://github.com/r-spring/wyarden/blob/main/docs/wyarden-guide.md#optional-collectors)

## Learn and troubleshoot

- Follow the [user guide](https://github.com/r-spring/wyarden/blob/main/docs/wyarden-guide.md) for the controls, multi-window setup, updates, removal, and troubleshooting.
- See [what is in the current preview](https://github.com/r-spring/wyarden/blob/main/ui-concepts/monitor-3d-live/README.md).
- Report a problem with the Wyarden version, editor version, OS, and steps to reproduce. Share only sanitized logs and screenshots. [Issues](https://github.com/r-spring/wyarden/issues) · [Private security reporting](https://github.com/r-spring/wyarden/security/advisories/new)

## Build from source

Clone the repository. Use a current Node.js LTS from the repository root.

```sh
node ui-concepts/monitor-3d-live/tools/pack.js
node --test "ui-concepts/monitor-3d-live/test/*.test.js"
```

The packer writes one VSIX for all supported hosts under `ui-concepts/monitor-3d-live/dist/`. Install it using the same VSIX command above. The browser-dependent tests use Edge or Chrome when available.

## Support Wyarden

Thank you so much for using Wyarden. Building and maintaining an open-source tool takes a lot of late nights, and every install, star, bug report, and kind word genuinely means the world to me.

Wyarden is and will always be free to use. If it has been helpful in your daily work and you are in a position to support ongoing development, I would be deeply grateful for any contribution—no matter how small:

- **[GitHub Sponsors](https://github.com/sponsors/r-spring)** — one-time or monthly, directly through GitHub

Even if you cannot donate, sharing Wyarden or checking out my other open-source VS Code extension, **[Entomatical](https://github.com/r-spring/entomatical-public)** (a task board for coding agents), is already a huge help. Thank you again for being here and giving my work a try.

## About

Wyarden is maintained by Robert Spring and licensed under the GNU General Public License v3. Entomatical, the separate VS Code task board, has its own source and release guides. [Maintainer](https://github.com/r-spring) · [Changelog](https://github.com/r-spring/wyarden/blob/main/CHANGELOG.md) · [License](https://github.com/r-spring/wyarden/blob/main/LICENSE) · [Entomatical](https://github.com/r-spring/entomatical-public)
