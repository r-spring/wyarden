# Adding a Provider to Wyarden 3D Monitor

This guide explains how to add a new local coding-agent provider (for example OpenCode, GitHub Copilot CLI, Cursor Agent, or Aider) to Wyarden while keeping its three hard invariants intact:

1. **Zero runtime dependencies** — Node.js built-ins only (`node:fs`, `node:path`, `node:crypto`, `node:http`, etc.). No npm packages, no native addons, no build step.
2. **Strict loopback privacy boundary** — raw hook payloads and local session transcripts are redacted at the boundary (`lib/provider-router.js` and `lib/thinking.js`); no prompts, assistant replies, shell command text, file contents, credentials, or arbitrary tool arguments ever enter the hub model or leave the machine.
3. **The 20-look freeze** — adding a provider must never require editing the 20 shipped looks (`media/look-*.js`) or breaking `test/looks.test.js`.

Use `lib/providers/gemini.js` and `lib/providers/gemini-config.js` as the reference template for a clean, modern command-hook + local-record provider.

---

## 1. Choose a Provider ID

Pick a short, lowercase alphabetic id (`^[a-z]+$`, e.g. `opencode`, `copilot`, `cursor`, `aider`). The hub's ingress routes (`/wyarden-monitor/h/<token>/<agent>` and `/v1/collect/<agent>`) and node ids (`a:<agent>:<session>`) require lowercase letters only.

---

## 2. Required Files and Contracts

### Core adapter and collector config

| File | Responsibility |
|---|---|
| `lib/providers/<id>.js` | Provider adapter (`createAdapter()`), optional live-session discovery (if the tool writes session files without holding open file handles, like `liveGeminiSessions`), and re-exports of config helpers (`configDirs`, `planConfig`, `status`, `EVENTS`). Add `// @ts-check` and list the file in `jsconfig.json`. |
| `lib/providers/<id>-config.js` | Discovers config directories (`configDirs({ home, env })`), plans hook installation/removal purely without disk writes (`planConfig(hub, { dirs, mode, commandFor })`), and rolls up status (`status(dirs, hub, options)`). Must return `install.js`-compatible change records (see `CONFIG_CHANGE_KEYS` in `lib/provider-router.js`). |

#### Adapter contract (`lib/provider-router.js`)

`createAdapter(options)` returns a plain object validated and frozen by `createProviderRouter`:

```js
{
  provider: '<id>',                 // must be in lib/contract.js AGENTS
  routes: ['<id>'],                 // authenticated ingress labels; may include 'claude' for compatible hook formats
  matches(payload, context) {},     // boolean — identify the provider from payload shape, NEVER trust context.route alone
  normalise(payload, context) {},   // canonical record | null
  planConfig(hub, options) {},      // optional, pure — returns install.js change records, never writes to disk
  forget(key) {},                   // optional — drops per-session bounded state when a session ends
  size() {}                         // optional — count of tracked sessions for diagnostics
}
```

- **Routes are ingress labels, not identity.** `createProviderRouter.feed()` requires `matches(payload, context) === true` for **exactly one** adapter; 0 or 2+ matches drop the payload. Guard against foreign shapes (see `FOREIGN` in `lib/providers/gemini.js` and `lib/normalise.js`) so a payload from another provider can never match two adapters.
- **Canonical record shape.** `normalise()` must return `{ agent, session, key: agent + ':' + session, cwd, root, source, events }` where every key and every event field conforms strictly to `RECORD_KEYS`, `EVENT_KEYS`, `contract.safeId`, `contract.safeName`, `contract.keptPath`, `contract.cleanUrl`, and `Model.validate(event)`. `lib/provider-router.js` rejects unknown keys and copies only allow-listed fields.
- **Bounded memory.** Cap per-adapter `sessions` and per-session `calls` maps (e.g. `MAX_SESSIONS = 200`, `MAX_CALLS = 200`) and implement `forget(key)`.

### Shared registration points

| File | What to add |
|---|---|
| `lib/contract.js` | Add `'<id>'` to `AGENTS`. |
| `media/model.js` | Add `'<id>'` to `AGENT_KINDS` (the webview and hub both validate events and snapshots against this list). |
| `lib/hook-bridge.js` & `lib/install.js` | If the provider uses Wyarden's standalone command bridge (`collector-v2.js`): add `<ID>_EVENTS` to `EVENTS` in `lib/hook-bridge.js`, handle its event-key casing and neutral hook acknowledgement, and **append the previous `lib/hook-bridge.js` LF SHA-256 to `SHIPPED_BRIDGES` in `lib/install.js`** before editing `lib/hook-bridge.js` so existing installations upgrade cleanly. |
| `lib/collectors.js` | Import `lib/providers/<id>.js`, add its entry to `providers` (`label`, `fileIn`, `events`, `command`, `restart`), register it in `adapters()`, and handle any custom config layout in `preview()`. |
| `lib/provider-router.js` | Automatically picks up `contract.AGENTS` and enforces the strict schema; no per-provider code is needed unless a new canonical event field is justified (avoid unless strictly necessary). |
| `lib/hub-server.js` | Only if the provider exposes a non-hook live session source (like `liveGeminiSessions` or `codex-app-server`), wire it into the periodic discovery loop and `core.setLiveSessions(list, t, '<id>')`. |
| `lib/actions.js` | Add a word-boundary regex to `PROVIDER_TERMINAL_NAME` (e.g. `opencode: /\bopencode\b/i`) so double-clicking an agent node without an open-file PID can safely match a single unambiguous terminal in the owning window. Never start, stop, or mutate a session on focus. |

### Optional read-only local-record features (thinking, model/context facts, replay)

These modules run locally inside the extension host or replay picker and read only metadata/reasoning from the provider's own session files:

| File | What to add |
|---|---|
| `lib/thinking-records.js` | Add `'<id>'` to `AGENTS`, resolve its home in `toolHome()`, and implement `<id>Record()` (and subagent lookup if applicable) to locate a session's local record path from `(agent, sessionId)` using metadata/directory scans only. |
| `lib/thinking-formats.js` | Add `'<id>'` to `FORMATS` and a pure reader `{ mark, items, tellsUnrecorded }` to `READERS` that extracts **only** reasoning/thinking text, timestamp, and dedup key (never prompts, answers, or tool arguments). |
| `lib/session-facts.js` | Add `PICK.<id>` (model and optional reasoning effort), `CONTEXT.<id>` (token counts), optional `CONTEXT_WINDOWS` patterns, and `readInstructions` support if the provider logs loaded instruction file paths. |
| `lib/replay.js` | Add `scan<Id>()`, `describe<Id>()`, and a replay translator that maps historical record entries into hook-shaped payloads and feeds them through `createNormaliser()` + `createHubCore()` so replay obeys the exact same privacy boundary as live ingest. |
| `tools/live-check.js` | Add a non-interactive smoke-test command in `runsFor(fileName)` if the CLI supports one-shot prompt execution (like `claude -p`, `codex exec`, `grok -p`, `gemini -p`). |

---

## 3. Privacy and Security Checklist

Every provider PR must satisfy **all** of these checks before merge:

- [ ] **No command text, prompts, or replies.** Never put shell command lines, user prompts, assistant responses, or tool outputs in any event field. For shell tools, extract only existing local paths via `lib/shell-paths.js` (`shellPaths(commandLine(...))`). For prompt events, emit at most `{ chars: prompt.length }` on `turn.start` and `{ asks: boolean }` on `turn.end`.
- [ ] **No arbitrary tool arguments.** Only extract known file/folder paths (passed through `contract.keptPath`), clean HTTP(S) URLs without userinfo/query/fragment (`contract.cleanUrl`), or MCP resource hints (`lib/arg-paths.js`). Hash raw tool inputs with a per-run random salt via `contract.inputHash(name, input, salt)` for start/end pairing; never store the raw input.
- [ ] **Sanitised identifiers and names.** Pass session ids through `contract.isSessionId`, call/turn/subagent ids through `contract.safeId`, tool/server/model/reason names through `contract.safeName`, and titles through `contract.cleanText`.
- [ ] **No network-path disk touches.** Reject UNC/network paths (`contract.isNetworkPath`) and relative or oversized paths (`contract.MAX_PATH`, NUL bytes) *before* calling any `fs` function — touching `\\server\share` from an untrusted payload leaks NTLM/SMB credentials.
- [ ] **Strict `lstat` + `realpath` containment.** In `lib/thinking-records.js`, `lib/replay.js`, and any config/record scanner: never follow symlinks below the provider's sessions directory. Walk with `readdir(..., { withFileTypes: true })`, verify each path step with `lstat`, confirm `realpath` containment (`within(root, file)`), and bound every directory walk with explicit caps (`MAX_*`) and read windows.
- [ ] **Never auto-approve permission hooks.** Wyarden is a read-only observer. In `lib/hook-bridge.js`, pre-tool hooks must return a strictly neutral/pass-through acknowledgement (for example `{}` or a documented non-approving pass-through decision such as `{ decision: 'allow' }` only where the provider explicitly documents that it delegates to default permission prompts and does **not** auto-approve). Verify this against the provider's actual documentation/runtime before shipping.
- [ ] **Safe config edits.** `planConfig()` must be pure (no writes), refuse malformed/non-JSON files rather than corrupting them, leave non-Wyarden hooks and settings untouched, and make `mode: 'remove'` the exact inverse of `mode: 'add'`.
- [ ] **No session mutation on focus.** `lib/actions.js` only shows an already-running terminal/tab or invokes the user's configured `wyardenMonitor.showSessionCommand` — never spawn or resume a provider session.

---

## 4. Provider Colours and the Frozen 20 Looks

The 20 shipped looks (`media/look-*.js`) are frozen. You do **not** need to edit any look file to add a new provider:

- In `media/engine-nodes.js`, every agent and subagent resolves its colour as:
  ```js
  (pal.provider && Object.prototype.hasOwnProperty.call(pal.provider, kind) && pal.provider[kind]) || pal.cls[cls]
  ```
- Any provider id absent from a theme's `palette.provider` map automatically degrades cleanly to `palette.cls.agent` (for top-level agents) and `palette.cls.subagent` (for subagents).
- Look-specific provider accents (`media/look-battle-neon.js`, `media/look-elbows.js`, `media/look-editor-theme.js`) and the legend (`media/page.js`) guard `pal.provider[kind]` the same way and fall back to `pal.cls.agent` (or omit the extra accent stripe) when a provider has no dedicated swatch.
- If you want the legend and inspector to show a friendly display label (instead of the raw lowercase id), add `'<id>': 'Display Name'` to `PROVIDERS` in `media/engine-geometry.js`.
- Only add a new key to `GROUP_KEYS.provider` in `media/themes.js` and the shipped palettes if you are intentionally expanding the theme schema across the board and updating `test/looks.test.js` accordingly; otherwise leave `media/themes.js` and all 20 looks untouched so new providers inherit `cls.agent` / `cls.subagent` cleanly.

---

## 5. Verification Checklist

Run every check below from the repository root before opening a PR:

1. **Type-check (`// @ts-check`, 0 errors):**
   ```powershell
   $types = "$env:TEMP\wyarden-types"
   npx --yes -p typescript@5.9.3 tsc -p ui-concepts/monitor-3d-live/jsconfig.json --typeRoots "$types\node_modules\@types"
   ```
2. **Privacy boundary tests** (confirm no prompts, command text, secrets, or arbitrary args leak through your adapter or thinking reader):
   ```bash
   node --test ui-concepts/monitor-3d-live/test/privacy.test.js ui-concepts/monitor-3d-live/test/thinking-privacy.test.js
   ```
3. **Provider routing & adapter tests** (add `test/<id>-provider.test.js` covering matching, foreign-payload rejection, tool/MCP/subagent/wait normalisation, config plan/remove round-trip, and live discovery):
   ```bash
   node --test ui-concepts/monitor-3d-live/test/provider-routing.test.js ui-concepts/monitor-3d-live/test/<id>-provider.test.js
   ```
4. **Frozen 20-look invariants & full test suite:**
   ```bash
   node --test ui-concepts/monitor-3d-live/test/looks.test.js
   node --test ui-concepts/monitor-3d-live/test/*.test.js
   ```
5. **Real-provider live smoke check** (with the monitor open in an editor window and your new collector installed):
   ```bash
   node ui-concepts/monitor-3d-live/tools/live-check.js --run <id>
   ```
   (Use `--dir <trusted-folder>` if the provider only executes hooks in trusted directories.)
