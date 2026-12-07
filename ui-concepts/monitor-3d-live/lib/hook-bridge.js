// @ts-check
/* Copied as-is to the monitor's profile. Keep this entry point independent of the installed VSIX path. */
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');

const CODEX_EVENTS = Object.freeze(['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'Stop', 'Interrupt',
  'PreToolUse', 'PostToolUse', 'PermissionRequest', 'SubagentStart', 'SubagentStop']);
const ANTIGRAVITY_EVENTS = Object.freeze(['SessionStart', 'PreInvocation', 'PostInvocation', 'PreToolUse', 'PostToolUse', 'Stop']);
const CLAUDE_EVENTS = Object.freeze(['UserPromptSubmit', 'Stop', 'StopFailure', 'PreToolUse', 'PostToolUse',
  'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied', 'Notification', 'SubagentStart', 'SubagentStop']);
const GROK_EVENTS = Object.freeze(['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'Stop', 'StopFailure', 'StopCancelled',
  'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionDenied', 'Notification']);
const GEMINI_EVENTS = Object.freeze(['SessionStart', 'SessionEnd', 'BeforeAgent', 'AfterAgent', 'BeforeTool', 'AfterTool',
  'Notification']);
const EVENTS = Object.freeze({ claude: CLAUDE_EVENTS, codex: CODEX_EVENTS, grok: GROK_EVENTS, antigravity: ANTIGRAVITY_EVENTS,
  gemini: GEMINI_EVENTS });
const MAX_BYTES = 8 * 1024 * 1024; // Drop hook input or output larger than 8 MiB, like the hub.
const INPUT_MS = 400;
const POST_MS = 350;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const grokNames = new Map(GROK_EVENTS.flatMap(name => [[name, name], [name[0].toLowerCase() + name.slice(1), name],
  [name.replace(/[A-Z]/g, (letter, index) => (index ? '_' : '') + letter.toLowerCase()), name]]));
const grokEventName = value => grokNames.get(value);

function tagHookPayload(event, payload) {
  if (!ANTIGRAVITY_EVENTS.includes(event) || !object(payload) ||
      (Object.hasOwn(payload, 'hookEventName') && payload.hookEventName !== event)) return null;
  return { ...payload, hookEventName: event };
}

function hookAcknowledgement(event) {
  // 'allow' leaves the call to Antigravity's own rules: it "allows the tool call to proceed, delegating to the next hook
  // or default policy" (https://antigravity.google/docs/hooks). 'auto_approve' is the answer that skips the prompt, and
  // 'ask' prompts even where the default policy would not. An empty decision failed with "unknown pre-tool hook
  // decision" before agy handled it (its changelog), and {} was denied in agy 1.5.x print mode.
  if (event === 'PreToolUse') return { decision: 'allow' };
  if (event === 'Stop') return { decision: 'stop' };
  return {};
}

function readInput(input) {
  return new Promise(resolve => {
    const done = value => { clearTimeout(timer); input.destroy(); resolve(value); };
    const timer = setTimeout(() => done(null), INPUT_MS);
    const chunks = [];
    let size = 0;
    input.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BYTES) done(null);
      else chunks.push(chunk);
    });
    input.once('error', () => done(null));
    input.once('end', () => done(Buffer.concat(chunks, size)));
  });
}

function forward(provider, hub, body) {
  return new Promise(resolve => {
    const route = '/v1/collect/' + provider;
    const nonce = Math.floor(Date.now() / 1000).toString(36) + '-' + crypto.randomBytes(18).toString('base64url');
    // The copied bridge is standalone. Keep these two HMAC inputs in sync with contract.js.
    const mac = text => crypto.createHmac('sha256', hub.control).update(text).digest('base64url');
    const proof = Buffer.from(mac('hub\n' + nonce));
    const req = http.request({ host: '127.0.0.1', port: hub.port, method: 'POST', agent: false,
      path: route, headers: {
        Expect: '100-continue',
        Authorization: 'Wyarden ' + nonce + '.' + mac('request\nPOST\n' + route + '\n' + nonce),
        'Content-Type': 'application/json'
      } }, res => res.destroy());
    let verified = false;
    req.on('information', info => {
      if (info.statusCode !== 103 || typeof info.headers['x-wyarden-proof'] !== 'string') return;
      const received = Buffer.from(info.headers['x-wyarden-proof']);
      verified = proof.length === received.length && crypto.timingSafeEqual(proof, received);
    });
    req.once('continue', () => {
      if (verified) req.end(body);
      else req.destroy();
    });
    const timer = setTimeout(() => req.destroy(), POST_MS);
    req.once('error', () => {});
    req.once('close', () => { clearTimeout(timer); resolve(); });
    req.flushHeaders();
  });
}

async function run(provider, event) {
  const valid = Object.hasOwn(EVENTS, provider) && EVENTS[provider].includes(event);
  try {
    if (!valid) return;
    const input = await readInput(process.stdin);
    if (!input) return;
    const raw = JSON.parse(input.toString('utf8'));
    if (!object(raw)) return;
    const eventKey = provider === 'grok' || provider === 'antigravity' ? 'hookEventName' : 'hook_event_name';
    const observed = provider === 'grok' ? grokEventName(raw[eventKey]) : raw[eventKey];
    if (Object.hasOwn(raw, eventKey) && observed !== event) return;
    const payload = provider === 'antigravity' ? tagHookPayload(event, raw) : { ...raw, [eventKey]: event };
    if (!payload) return;
    const file = path.join(__dirname, 'hub.json');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 4096) return;
    if (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077))) return;
    const hub = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (hub.v !== 1 || !Number.isInteger(hub.port) || hub.port < 1024 || hub.port > 65535 ||
        typeof hub.control !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(hub.control)) return;
    const body = Buffer.from(JSON.stringify(payload));
    if (body.length <= MAX_BYTES) await forward(provider, hub, body);
  } catch { /* A monitoring failure never changes the provider's action or prints a diagnostic. */ }
  finally {
    // Grok Build: 'allow' "means only 'not blocked' — it does not auto-approve" (its hooks guide). 'defer' would do the
    // same but writes a warning naming the hook to Grok's log on every call.
    // Gemini CLI: {} sets no decision. In 0.62.0 only 'deny' (alias 'block'), 'ask' or continue:false change a call:
    // its BeforeTool check (evaluateBeforeToolHook, packages/core/src/scheduler) goes on unless a hook blocks or stops,
    // and its Scheduler._processToolCall then runs its own policy check (checkPolicy) whatever the hook said. Its
    // docs/hooks/reference.md: "decision: Set to "deny" (or "block") to prevent the tool from" running.
    const answer = valid && provider === 'antigravity' ? hookAcknowledgement(event) :
      valid && provider === 'grok' && event === 'PreToolUse' ? { decision: 'allow' } : {};
    process.stdout.write(JSON.stringify(answer) + '\n');
  }
}

if (require.main === module) void run(...process.argv.slice(2));

module.exports = { EVENTS, tagHookPayload, hookAcknowledgement, grokEventName, forward };
