# Wyarden 3D Monitor — Engineering & Operations Runbook (v2 — Entomatica Add-on)

Operational runbook for developing, testing, verifying, and packaging **Wyarden 3D Monitor** (`entomatica.wyarden`, Entomatica Add-on Protocol v2).

- **Add-on root:** repository root (`manifest.json`, `addon.js`, `lib/`, `ui/page.html`, `media/`)
- **Runtime dependencies:** Zero npm dependencies (Node.js 22+ built-ins only).
- **Host engine:** Entomatica Add-on Bus v2 (Windows named pipes & Linux/POSIX Unix domain sockets).
- **Related docs:** [README.md](README.md) · [CHANGELOG.md](CHANGELOG.md) · [LOOKS.md](LOOKS.md) · [ROADMAP.md](ROADMAP.md) · [SECURITY.md](SECURITY.md)

---

## 1. System Architecture

```text
Entomatica Rust Motherboard (entomatica addons bus)
  │  Unix socket (0600) / Windows named pipe (user-SID DACL) · NDJSON <= 256 KiB
  ▼
Wyarden Add-on Process (addon.js, spawned via entry.node)
  ├── Reusable Bus v2 SDK:         lib/bus-client.js
  ├── Entomatica -> Wyarden glue:  lib/ento-adapter.js
  ├── Pure per-board model store:  lib/hub-core.js, lib/hub-alerts-state.js, lib/alerts.js
  ├── Formatting & persistence:    lib/inspection.js, lib/replay-export.js, lib/prefs.js, lib/contract.js
  └── Optional browser view:       lib/web-server.js (127.0.0.1:0, 256-bit Bearer + single-use SSE tickets)
  │
  ▼  ui.panel.post / ui.slot.update (VS Code panel) OR loopback SSE + POST (browser)
Webview Scene & Inspector (ui/page.html + media/)
  ├── Host bridge:                 media/entomatica-host.js, media/host-feed.js
  ├── 3D Engine & Layout:          media/engine*.js, media/layout.js, media/model.js, media/nav.js
  ├── Page Chrome & Inspector:     media/page*.js, media/demo-*.js, media/replay-host.js
  └── Looks (17) & Themes (21):    media/look-*.js, media/looks.js, media/themes.js, media/*.css
```

### What Ships in the Add-on Package

`tools/pack-addon.js` ships an explicit allow-list (`manifest.json`, `package.json`, `addon.js`, `README.md`, `LICENSE`, `CHANGELOG.md`, `THIRD_PARTY_NOTICES.md`, `lib/`, `ui/`, `media/`) and refuses untracked files by default.

---

## 2. Local Dev with Entomatica

```sh
# Link this checkout directly into Entomatica (live edits without repackaging)
entomatica addons link "/path/to/wyarden"
entomatica addons enable entomatica.wyarden --all-boards --auto-start
entomatica addons start entomatica.wyarden
entomatica addons status entomatica.wyarden
```

---

## 3. Quality Gate & Tests

```sh
# Full CI-parity quality gate: security/manifest preflight + pinned tsc + unit tests + deterministic zip
node tools/check-all.js

# Run core tests directly
node --test test/*.test.js

# Build deterministic Add-on v2 package (dist/entomatica.wyarden-<version>.zip)
node tools/pack-addon.js
```
