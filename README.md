<p align="center">
<a href="https://robertspring.ca"><img src="https://img.shields.io/badge/robertspring.ca-5B5BD6?style=for-the-badge&logo=firefoxbrowser&logoColor=white" alt="My website: robertspring.ca"></a>
<a href="https://buymeacoffee.com/r.spring"><img src="https://img.shields.io/badge/Buy_me_a_beer-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black" alt="Buy me a beer"></a>
<a href="https://ko-fi.com/rspring"><img src="https://img.shields.io/badge/Ko--fi-FF5E5B?style=for-the-badge&logo=kofi&logoColor=white" alt="Support me on Ko-fi"></a>
<a href="https://github.com/sponsors/r-spring"><img src="https://img.shields.io/badge/Sponsor_on_GitHub-EA4AAA?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="Sponsor on GitHub"></a>
<a href="https://github.com/r-spring/wyarden"><img src="https://img.shields.io/badge/Star_this_repo-24292F?style=for-the-badge&logo=github&logoColor=white" alt="Star this repo"></a>
</p>
<p align="center">
  <img src="media/wyarden-icon.png" width="76" height="76" alt="">
</p>

<h1 align="center">Wyarden 3D Monitor</h1>

<p align="center"><strong>See your coding agents at work — natively inside Entomatica.</strong></p>
<p align="center">A native <a href="https://entomati.ca">Entomatica</a> Add-on (Protocol v2) rendering live coding agents, subagents, tools, MCP servers, file clashes, and context pressure in 3D across all trusted boards.</p>

<a href="docs/img/wyarden-overview.webp"><img src="docs/img/wyarden-overview.webp" alt="Wyarden’s NEXUS view with live coding agent sessions above their tools, files and MCP servers." width="100%"></a>

## Architecture

Wyarden is a native **Entomatica Add-on v2** (`id: "entomatica.wyarden"`, `mode: "hybrid"`). Entomatica's Rust engine serves as the single motherboard for session discovery, provider observation, subagent tracking, file-clash detection, on-demand inspection, and safe session focusing — so Wyarden ships with **zero standalone hooks, zero collector installers, zero separate VS Code extension, and zero npm dependencies**.

- **Embedded Entomatica Panel (`ui/page.html` + `media/`):** Opens directly inside Entomatica as a floating window, editor tab, or sidebar view with live `--ea-*` theme synchronization and all 17 curated looks & 21 themes.
- **Board UI Slots (`bar.pill` & `card.badge`):** Live status pill in the Entomatica bar (one-click open) plus per-card badges for file clashes, tool failure streaks, and high context usage.
- **Optional Loopback Browser View (`lib/web-server.js`):** Serves the identical live monitor on `127.0.0.1` with a per-run 256-bit bearer token and single-use SSE tickets for CLI-only Entomatica users and multi-monitor setups (disable with `--no-web`).
- **Reusable Bus v2 JS SDK (`lib/bus-client.js`):** Zero-dependency NDJSON IPC client for Unix sockets and Windows named pipes (`~/.entomatica/addons/bus.json`), built to be reused by future Entomatica Add-ons (Ento-zen, BattleRoyale, etc.).

## Quick Start

Requires [Entomatica](https://entomati.ca) and Node.js 22+.

```sh
# 1. Link this checkout directly into Entomatica (or install from a packed bundle)
entomatica addons link "/path/to/wyarden"

# 2. Enable Wyarden on all trusted boards. Each --grant allows one capability; it needs them all
entomatica addons enable entomatica.wyarden --all-boards --auto-start \
  --grant board.tasks --grant board.processes --grant board.activity --grant board.multi \
  --grant telemetry.usage --grant inspect.ondemand --grant action.focus --grant ui.slots --grant ui.panel

# 3. Start Wyarden (ensures the Entomatica Add-on Bus is running)
entomatica addons start entomatica.wyarden
```

Then click the **3D** pill in Entomatica's bar or run **Entomatica: Open Add-on Panel** in VS Code.

## Development & Quality Gate

```sh
# Run security/manifest preflight, pinned TypeScript check, unit tests, and deterministic archive build
node tools/check-all.js

# Run unit tests directly
node --test test/*.test.js

# Build deterministic Add-on v2 zip archive (dist/entomatica.wyarden-<version>.zip)
node tools/pack-addon.js
```

## License

GPL-3.0-only. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
