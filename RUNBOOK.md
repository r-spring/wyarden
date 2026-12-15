# Wyarden 3D Monitor — Engineering & Operations Runbook

Operational runbook and executable workflows for developing, testing, hardening, packaging, and releasing **Wyarden 3D Monitor** (`r-spring.wyarden-monitor-3d`).

- **Extension root:** `ui-concepts/monitor-3d-live/`
- **Runtime dependencies:** Zero npm dependencies (Node.js LTS built-ins + stable VS Code API only).
- **Supported hosts:** VS Code `^1.88.0`, VSCodium, Code – OSS (Windows & Linux production; macOS not officially supported / best-effort only).
- **Related docs:** [README.md](README.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [docs/wyarden-guide.md](docs/wyarden-guide.md) · [docs/MILESTONES.md](docs/MILESTONES.md) · [ui-concepts/monitor-3d-live/LOOKS.md](ui-concepts/monitor-3d-live/LOOKS.md) · [SECURITY.md](SECURITY.md)

---

## 1. System Architecture & Ownership Map

```text
Editor Windows (extension.js + lib/view.js)
  │  loopback NDJSON stream + signed control requests (HMAC + nonce)
  ▼
Local Hub Worker Thread (lib/hub-server.js + lib/hub-core.js)   ◄── bound strictly to 127.0.0.1
  ├── Shared contract, ACLs, scrubbing:  lib/contract.js
  ├── Provider routing & normalisation:  lib/provider-router.js, lib/normalise.js, lib/arg-paths.js, lib/shell-paths.js
  ├── Providers & collectors (5):        lib/providers/{antigravity,codex,codex-app-server,codex-config,gemini,gemini-config,grok,grok-config}.js
  │                                      lib/install.js, lib/collectors.js, lib/hook-bridge.js
  ├── Session discovery & readers:       lib/discover.js, lib/procs.js, lib/transcript.js, lib/session-facts.js,
  │                                      lib/session-content.js, lib/call-details.js, lib/file-history.js,
  │                                      lib/thinking*.js, lib/replay.js, lib/replay-providers.js, lib/replay-export.js
  └── Alerts & window actions:           lib/alerts.js, lib/hub-alerts-state.js, lib/actions.js
  │
  ▼  CSP-locked Webview (media/page.html, nonce-gated scripts only)
Webview Scene & Inspector (media/)
  ├── 3D Engine & Layout:                media/engine*.js, media/layout.js, media/model.js, media/nav.js
  ├── Page Chrome & Inspector:           media/page*.js, media/host-feed.js, media/demo-*.js, media/replay-host.js
  ├── Looks (17, frozen) & Themes (21):  media/look-*.js, media/looks.js, media/themes.js, media/style.css, media/chrome-elbows.css
  └── Extension Icons:                   media/wyarden-icon.png (256×256 RGBA), media/wyarden-activity.svg (24×24 monochrome)
```

### What Ships in the VSIX vs. Development-Only Files

`ui-concepts/monitor-3d-live/tools/pack.js` uses an **explicit allow-list** (`package.json`, `extension.js`, `README.md`, `lib/`, `media/`, plus root `LICENSE` and `CHANGELOG.md`).

- **Never shipped:** `test/`, `tools/`, `jsconfig.json`, `LOOKS.md`, `docs/`, `RUNBOOK.md`, `.github/`.
- **Strict pack guard:** `tools/pack.js` refuses to build if any **untracked file** exists inside a shipped directory (`lib/`, `media/`). Never leave temporary files in `media/` or `lib/`.

---

## 2. Workflow 1 — Fast Local Dev & Quality Gate

Run the unified CI-parity quality gate from the repository root:

```sh
# Essential CI-parity gate (~15s): preflight + pinned tsc (49 files) + fast unit/integration suites (no browser E2E) + VSIX + SHA-256
node ui-concepts/monitor-3d-live/tools/check-all.js

# Full E2E gate (~2 min): includes headless-browser look & page suites and benchmark checks
node ui-concepts/monitor-3d-live/tools/check-all.js --e2e

# Synthetic benchmarks (hub ingest, replay parse, 500-node Canvas2D draw)
node ui-concepts/monitor-3d-live/tools/bench.js
```

### Targeted Test Commands

```sh
# Single test file
node --test ui-concepts/monitor-3d-live/test/assets.test.js
node --test ui-concepts/monitor-3d-live/test/pack.test.js

# Manual VSIX build only
node ui-concepts/monitor-3d-live/tools/pack.js
```

> **Windows workstation note (`%TEMP%` ACL trap):** `lib/contract.js` enforces strict Windows ACL checks on the monitor profile directory (`WYARDEN_MONITOR_HOME`), refusing any folder writable by another SID. If `%TEMP%` on a Windows developer machine inherits write ACEs from WSL, Docker, or Windows Sandbox SIDs, running `node --test` directly against `%TEMP%` fails ~12 ACL-protected hub tests. **`tools/check-all.js` handles this automatically** by creating a temporary ACL-locked user-private directory under `%USERPROFILE%`, setting `TEMP`/`TMP`/`TMPDIR` to its real path, and cleaning it up on exit.

---

## 3. Workflow 2 — Zero-Build JSDoc Type Checking (`tsc`)

All **37** modules in `lib/` and `lib/providers/`, `extension.js`, **4** core `media/` modules, and all **6** scripts in `tools/` (**49 `.js` files total**, plus dev-only ambient declarations under `types/`) are checked with `// @ts-check` and `ui-concepts/monitor-3d-live/jsconfig.json` (`target: "es2023"`, zero build step, zero repo `node_modules`).

### Running Type Check Standalone

**PowerShell (Windows):**
```powershell
$types = "$env:TEMP\wyarden-types"
npm install --no-save --no-audit --no-fund --ignore-scripts --prefix $types "@types/node@22.20.7"
npx --yes -p typescript@5.9.3 tsc -p ui-concepts/monitor-3d-live/jsconfig.json --typeRoots "$types\node_modules\@types"
```

**Bash (Linux / macOS):**
```sh
types="${TMPDIR:-/tmp}/wyarden-types"
npm install --no-save --no-audit --no-fund --ignore-scripts --prefix "$types" @types/node@22.20.7
npx --yes -p typescript@5.9.3 tsc -p ui-concepts/monitor-3d-live/jsconfig.json --typeRoots "$types/node_modules/@types"
```

### Onboarding a New Module

1. Place `// @ts-check` on line 1 (or line 2 immediately after `#!/usr/bin/env node`).
2. Add the relative path to `ui-concepts/monitor-3d-live/jsconfig.json` under `"files"`.
3. Run `node ui-concepts/monitor-3d-live/test/assets.test.js` (enforces 100% coverage of `lib/` and `lib/providers/`).

---

## 4. Workflow 3 — Adding or Updating a Coding-Agent Provider

Every provider integrates through four clean boundaries:

1. **Config & collector planner** (`lib/providers/<name>-config.js` or inside `<name>.js`):
   - Discovers config directory (`configDirs`), plans additive/reversible hook edits (`planConfig`), reports installation/approval state (`status`), and preserves unrelated user hooks byte-for-byte.
2. **Event adapter** (`lib/providers/<name>.js`):
   - Normalises native hook payloads into Wyarden contract events (`session.start`, `tool.start`, `tool.end`, `mcp.start`, `resource.touch`, `wait.start`, `wait.end`, `session.end`).
   - Enforces privacy: keep only validated disk paths, scrubbed URLs (`cleanUrl`), and safe names (`safeName`). Never retain raw prompts, secrets, or arbitrary argument text in hub events.
3. **Registration** (`lib/collectors.js`, `lib/provider-router.js`, `lib/thinking-formats.js`, `lib/call-details.js`, `lib/file-history.js`, `lib/session-facts.js`).
4. **Tests & live check:**
   - Add synthetic fixture unit tests in `test/<name>-provider.test.js` and privacy assertions in `test/privacy.test.js`.
   - Before marking a provider non-experimental, verify live hook delivery with `node ui-concepts/monitor-3d-live/tools/live-check.js --run <name>`.

---

## 5. Workflow 4 — Icons, Webview Assets & Looks Freeze Policy

### Extension Icons

| Asset | Purpose | Strict Requirements (enforced by `test/assets.test.js`) |
| :--- | :--- | :--- |
| `media/wyarden-icon.png` | VS Code Marketplace (`128×128`), Extensions list (`42×42`), GitHub README (`76×76`) | `256×256` RGBA PNG (`bitDepth=8`, `colorType=6`), transparent outer corners, `<= 150 KB`, high contrast on `#040b12` banner and Dark/Light VS Code |
| `media/wyarden-activity.svg` | VS Code Side Panel / Activity Bar (`24×24` monochrome mask) | `viewBox="0 0 24 24"`, pure vector paths (`stroke="#000"`, `stroke-width="1.5"`), zero `<script>`, `<image>`, `<foreignObject>`, or external URLs, `<= 4 KB` |

### Looks & Themes Freeze (Effective December 2026)

- The **20 looks** (`media/look-*.js`) and **21 themes** are **frozen** (`CONTRIBUTING.md`). Do not add new looks or themes unless the owner explicitly lifts the freeze.
- Any change to scene node kinds, states, or marks must pass `node --test ui-concepts/monitor-3d-live/test/looks.test.js` across all 20 looks and all 21 themes. See [LOOKS.md](ui-concepts/monitor-3d-live/LOOKS.md) for the exact mesh/palette/contrast contract (WCAG 4.5:1 floor for `captionNode`).

---

## 6. Workflow 5 — Security & Privacy Invariant Audit

Run before every release or any change touching `lib/contract.js`, `lib/hub-server.js`, `lib/hub-client.js`, `lib/install.js`, `lib/view.js`, or `media/page.html`:

1. **Loopback-only networking:** `hub-server.js` binds strictly to `127.0.0.1` on an ephemeral private port (`21000–29999`), never `0.0.0.0`.
2. **Mutual hub authentication.** Windows sign requests with fresh nonces. On each connection they verify the hub's proof before sending workspace, lookup or action details and check the proof again on the response. A window can ask an older authenticated hub to hand over using just the build number. Reload older windows if handover fails.
3. **Profile file permissions:** `hub.json` and monitor home are protected via POSIX `0600`/`0700` or Windows ACL checks (`lib/contract.js`).
4. **No secret or prompt retention in hub state:** Verify `test/privacy.test.js` and `test/thinking-privacy.test.js` pass 100%.
5. **Strict Webview CSP:** `media/page.html` enforces `Content-Security-Policy` with per-load cryptographic nonces on every `<script>` tag; no `eval`, no external network loads.
6. **Untrusted workspace safety:** `extension.js` reads no workspace settings and executes nothing from workspace folders (`untrustedWorkspaces.supported: true`).

---

## 7. Workflow 6 — Release, Trusted Publishing & Rollback

### Pre-Release Checklist

1. Bump `"version"` in `ui-concepts/monitor-3d-live/package.json` (`X.Y.Z`).
2. Add a matching `## X.Y.Z` section to root `CHANGELOG.md` (used verbatim by `.github/workflows/release.yml` for GitHub release notes).
3. Run the full local quality gate:
   ```sh
   node ui-concepts/monitor-3d-live/tools/check-all.js
   ```
4. Install the built `ui-concepts/monitor-3d-live/dist/wyarden-monitor-3d-<version>.vsix` in a clean editor profile, reload, open **Wyarden 3D Monitor**, and run:
   ```sh
   node ui-concepts/monitor-3d-live/tools/live-check.js --run
   ```
   Confirm **PASS** for every installed provider (note: Gemini CLI requires `--dir <trusted-folder>` for hook execution; Antigravity sessions are started manually).
5. Push to `main`. `.github/workflows/release.yml` automatically:
   - Runs `.github/workflows/test.yml` (Linux + Windows required; macOS advisory + `tsc` type check).
   - Builds the VSIX on a GitHub-hosted runner, generates `SHA256SUMS` and signs a build attestation. Before creating the GitHub release, it checks the checksum and verifies that this repository's Release workflow built that file from the expected commit on `main`.
   - Each store job checks that the tag still identifies the verified commit and the downloaded VSIX still matches the verified digest. The jobs publish to **Open VSX** and **VS Code Marketplace** using OIDC trusted publishing.

### Post-Release Verification & Rollback

- **Verify stores:** Download public VSIX assets from GitHub Releases, VS Code Marketplace, and Open VSX and compare their SHA-256 digests against `SHA256SUMS`.
- **Sync website:** Rebuild and deploy the `wyarden.com` demo copy from the released `media/` folder.
- **Retry a partial store failure.** Run **Actions → Release → Run workflow** on `main` with the existing tag. A retry verifies the original attestation against that tag's commit. Investigate any mismatch before proceeding. For an older release without an attestation, cut a new patch from reviewed source. Never sign a downloaded package to unblock a retry.
- **Rollback / Hotfix:** VS Code Marketplace and Open VSX do not support mutating an already-published version. Cut a forward patch version (`X.Y.(Z+1)`), revert the offending commit(s), update `CHANGELOG.md`, run `check-all.js`, and push to `main`.

---

## 8. Workflow 7 — Troubleshooting & Incident Playbook

| Symptom | Root Cause | Resolution |
| :--- | :--- | :--- |
| `The monitor profile permissions could not be secured.` in local Windows tests | `%TEMP%` inherits write ACEs from another SID (WSL/Sandbox/container) | Run tests through `node ui-concepts/monitor-3d-live/tools/check-all.js`, which creates a private ACL-locked temp folder automatically |
| `refuses a local untracked file in a shipping directory` in `pack.test.js` / `pack.js` | Untracked file left inside `lib/` or `media/` | Run `git status` and remove or move untracked files out of shipped folders |
| Collector shows `installed` but **Status** warns it is silent | Provider session started before `Set Up Collectors…`, or CLI folder untrusted (Gemini CLI) | Restart the provider session; for Codex approve entries in `/hooks`; for Gemini CLI trust the workspace folder; re-run `tools/live-check.js` |
| Hub stays on an older version after VSIX update | Pre-0.6.10 hub does not support automatic handover | Reload the editor window that owns the old hub (0.6.10+ hands over automatically on first reloaded window) |
| Headless browser test fails on Linux/Windows/macOS | Missing Chrome/Edge binary or realpath mismatch on `TEMP` | Ensure Chrome or Edge is installed and resolve `TEMP`/`TMP`/`TMPDIR` with `fs.realpathSync.native(os.tmpdir())` (automated in `check-all.js` and `test.yml`) |
| `tsc` fails with `Property 'findLast' does not exist` | `jsconfig.json` target set below `es2023` | Keep `"target": "es2023"` in `ui-concepts/monitor-3d-live/jsconfig.json` (matches Node 22 LTS) |
