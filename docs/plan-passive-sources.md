# Plan: Wyarden reads each agent passively

Status: plan, not built. Decisions by Robert on 7–8 December 2026. Measured on Windows 11 with Grok Build (`grok.exe`), agy 1.5.25 and the Antigravity extension 1.14.0.

## Goal

Wyarden should watch Claude Code, Codex, Grok Build, Antigravity and Gemini CLI like a hat on top. It reads what each program already offers, and changes nothing inside them.

Today, on Windows, Wyarden learns about Grok Build and Antigravity mostly from hooks. Two problems follow:

- **Hooks are not passive.** They run inside the agent's turn. On 7 December a Wyarden `PreToolUse` hook timed out after 5 s and held up an Antigravity tool call (`~/.gemini/antigravity/log/cli-20261207_145419.log`, 14:57:13).
- **A session known only from hooks vanishes when the hub restarts.** The hub restarts whenever the window hosting it closes or hands over: 14:43, 15:28 and 17:19 on 7 December.

## Decisions

1. **Passive only.** Wyarden reads; it never patches, replaces or hooks into a program's binary. Taps on a program's own server (the Grok leader socket, Antigravity's language-server API) are out.
2. **Independent of any orchestrator.** Wyarden must work alone.
3. **Live feed: each program's own telemetry (OpenTelemetry)**, sent to the Wyarden hub. It is batched and asynchronous: if the hub is down, the program drops the batch and carries on.
4. **"Starting now" for Antigravity comes from its live transcript.** Its telemetry reports a step only when the step ends.
5. **Two modes: live and history.**
   - **Live mode is always on.** The scene shows each session from when Wyarden picked it up, together with what is running now, so a noisy session's past does not flood it.
   - **History mode is switched on for a session.** It opens a timeline of the whole session from its first step, built from that program's own record, which can be rewound and played forward like a film.
   - The timeline's end stays joined to the live session, so it grows while you watch, and one control jumps back to now.
   - This applies to all five programs.
6. **Hooks become optional.** They stay only for signals no other source gives (see Open questions).
7. **Vendor analytics are a separate matter.** They cannot be redirected to Wyarden in a supported way. Turning them off uses each vendor's own switch; blocking them at the network is ruled out.

## Sources for each program

| Program | Is it open? | Live feed | Tool starting now | History from the start |
|---|---|---|---|---|
| Antigravity | Presence lock held (built, see Work 1) | Telemetry: traces and logs, 2 s batches, each step when it ends | Live transcript row with tool name and arguments | `brain/<id>/.system_generated/logs/transcript_full.jsonl` |
| Grok Build | To measure on Windows (Work 7) | Telemetry: logs about 1 s after each event, plus metrics | Telemetry `tool_decision` | Session folder `~/.grok/sessions/<folder>/<id>/` |
| Claude Code | Sessions file (exists) | Transcript tail (exists); telemetry to measure | Transcript `tool_use` | Transcript `.jsonl` |
| Codex | App-server (exists) | App-server (exists); telemetry to measure | App-server | Rollout `.jsonl` |
| Gemini CLI | Its record (exists) | Record; telemetry to measure | To measure | Chats record |

Wyarden already reads all five records: the 1.0.0 Replay feature does, in `lib/replay-providers.js`. Today the live hub uses its reader only for Claude Code.

## What was measured

- **Grok Build telemetry.** The switch is `GROK_EXTERNAL_OTEL=1` plus `OTEL_EXPORTER_OTLP_ENDPOINT`, or `[telemetry]` in `~/.grok/config.toml`, as documented in Grok's own help.
  - A 34 s run with two 7 s shell commands and one file read arrived live with the batch interval set to 1 s.
  - Events arrived about 1 s apart: `session_start`, `user_prompt`, `api_request`, `tool_decision` (shell started at +6.7 s), `tool_result` (+15.7 s), `assistant_response`, `turn_completed` and `session_end`.
  - Each carried the session ID, model, tokens and durations.
  - Protocols: `http/protobuf` or `grpc` only.
- **Antigravity telemetry.** The switches are the `ANTIGRAVITY_OTEL_EXPORTER_OTLP_ENDPOINT`, `_PROTOCOL`, `_INSECURE`, `ANTIGRAVITY_OTEL_TRACES_EXPORTER` and `ANTIGRAVITY_OTEL_LOGS_EXPORTER` environment variables. They are not documented, and no config-file key was found.
  - A 46 s run arrived in 2 s batches; setting a 1 s interval did not change that.
  - Each step arrived once complete, with its type, status, duration, conversation ID, model, tokens, tool name and call ID, along with hook runs and the reason the run ended.
  - A running shell command was silent until it finished.
- **Antigravity live transcript.** Tailing it every 200 ms showed it is written as the work happens:
  - The request for the first shell command was written at +19.4 s and its result at +27.7 s.
  - The second command followed the same pattern: +36.4 s and +44.6 s.
- **Antigravity presence locks.** A conversation's lock is open while the conversation is open: a 1-byte read of an open lock fails with EBUSY.
  - Seen on 7 December: 6 of 74 lock files were open.
  - Reading all 74 took 5 ms.
- **Panel extensions.**
  - Claude Code's panel has `claudeCode.claudeProcessWrapper`, a supported way to start Claude through another program.
  - Codex's `chatgpt.cliExecutable` is for development only.
  - Antigravity's panel offers no such setting.

## Work, in order

1. **Ship the Windows Antigravity lock fix** (branch `task/65f749`). It finds open conversations from their presence locks, so an idle one stays visible and comes back after a hub restart.
2. **Measure Claude Code, Codex and Gemini CLI telemetry** the same way: one run with tools, a local receiver, and arrival times.
3. **Telemetry receiver in the hub.**
   - OTLP/HTTP under the hub's port, with the ingest token in the path, so each program's endpoint is `http://127.0.0.1:<port>/<mark>/o/<token>/<agent>` and its exporter adds `/v1/logs`, `/v1/traces` or `/v1/metrics`.
   - A minimal protobuf reader for the OTLP messages, because Wyarden has no runtime dependencies.
   - A mapping from each program's events to Wyarden's events.
4. **Antigravity live transcript tail**, reusing the replay reader, for "tool starting now".
5. **History mode for live sessions.** It builds on the Replay scrubber and its markers from 1.1.0 (`lib/replay.js`, `lib/replay-providers.js`), which today opens ended sessions only.
   - Opening it on a live session reads that program's record from the first step, then keeps following the live end.
   - It needs controls to rewind, play forward, scrub, and jump back to now.
   - History and live events are matched by step number or call ID, so nothing shows twice.
   - **The 20,000-event cap is lifted** (Robert, 8 December). Replay keeps only a session's last 20,000 events today (`EVENTS_MAX`).
   - **Warn before a large load** (Robert, 8 December).
     - Before reading anything, Wyarden adds up the size on disk of the session's record and its subagents' records.
     - Above a threshold, it asks first. Example: "This session's record is 340 MB. Loading all of it may take about N seconds and use about N MB of memory." The choices are **Load all**, **Load the last hour** and **Cancel**.
     - The threshold is a setting. Proposed default: 50 MB on disk, above 95% of this machine's records (see the table below).
     - The memory estimate comes from Wyarden's normalised events, not the raw text, because tool output is not kept. Measure the ratio once at build time and put it in the estimate.
     - Records are read as a stream, never whole into memory: one Codex record here is 1.5 GB.
   - Record sizes on this machine, 8 December 2026:

     | Program | Median | 95% under | Largest |
     |---|---|---|---|
     | Claude Code | 0.8 MB | 8.7 MB | 151 MB |
     | Codex | 1.9 MB | 19 MB | 1,524 MB |
     | Grok Build | under 0.01 MB | 0.6 MB | 12 MB |
     | Antigravity | under 0.01 MB | 0.4 MB | 8 MB |
   - Live mode keeps today's short read-back at first sight: Claude Code's last 256 KB, up to 150 calls. It also gains the same read-back for the other four, so a session seen late is not empty.
6. **Setup.**
   - **Set Up Collectors…** writes each program's telemetry settings, shown for review as hooks are today.
   - Antigravity's settings are environment variables. They reach the panel's `agy` only after VS Code restarts.
   - Hooks become an option.
7. **Grok Build on Windows: is it open?** Measure whether its session `.lock` files are held while a session is open. All were free when no Grok was running.

## Open questions

- **What does history mode replay: one session, or the whole scene?** That means every session in the workspace on a shared timeline.
- **Live mode's short read-back.** Keep it (last 150 calls), or start live mode strictly from when Wyarden picked the session up?
- **Waiting for you.** Which signals do only hooks give today, such as a permission wait (the **Agent waits for you** alert)? Check each program's telemetry for them before hooks are switched off.
- **Claude Code panel relay.** Should Wyarden use `claudeCode.claudeProcessWrapper` to copy the panel's stream? It would sit in the stream's path, though it changes nothing in it.
- **Vendor analytics.** Should Wyarden's setup offer each vendor's own off switch? Grok's are `GROK_TELEMETRY_ENABLED`, `GROK_TELEMETRY_MIXPANEL_ENABLED` and `GROK_TELEMETRY_TRACE_UPLOAD`. Turning Claude Code's off broke Remote Control on this machine before.

## Found along the way

- **Any newer-build client takes over the live hub.** At 15:28:45 on 7 December, an Antigravity agent in the Wyarden window ran a diagnostic that started a hub client from a 1.1.0 checkout. The running 1.0.0 hub handed over and every session was cleared. A client that is not an editor window should not ask for a handover.
- **The Grok sessions in the Entomatical window are Entomatical's title helpers.** Each runs about 15 s before a new card's Antigravity session starts. Wyarden labels them correctly as Grok.
