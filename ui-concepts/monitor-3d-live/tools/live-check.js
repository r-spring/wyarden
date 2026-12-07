// @ts-check
/* Wyarden 3D monitor: the live check before a release.
 *
 *   node tools/live-check.js                      every provider whose collector is set up on this machine
 *   node tools/live-check.js claude codex         only these (claude, codex, grok, antigravity, gemini)
 *   node tools/live-check.js --within 60          an event in the last 60 minutes counts (default 30)
 *   node tools/live-check.js --run                first runs one short task in each of Claude Code, Codex, Grok Build and Gemini CLI
 *
 * The tests use recorded and invented events; only a real provider shows that its hooks still reach the hub.
 * Before a release, with the new build installed and the monitor open in an editor window, run one short
 * session in each provider: ask it to read a file and to run one command. Then run this. It asks the running
 * hub what each provider's collector last sent, and reads each provider's collector setup, and prints one line
 * for each provider. It exits with 1 when a provider checked has no recent event.
 *
 * --run does the sessions itself, where it can: in a new temporary folder that holds one README.md, it asks
 * `claude -p`, `codex exec` and `grok -p` to read that file and give its first line. Each uses a little of
 * that provider's quota. Antigravity has no such mode known here: start its session by hand. Without --run
 * it changes nothing and starts nothing.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const C = require('../lib/contract.js');
const collectors = require('../lib/collectors.js');
const { createHubClient } = require('../lib/hub-client.js');

const PROMPT = 'Read README.md and reply with its first line only.';
// The temporary folder is no Git repository, which `codex exec` refuses without its flag. Grok Build's -p asks
// before a tool runs; its PreToolUse hook has fired by then, and that event is what is checked.
const RUNS = { claude: ['claude', ['-p', PROMPT]], codex: ['codex', ['exec', '--skip-git-repo-check', PROMPT]], grok: ['grok', ['-p', PROMPT]], gemini: ['gemini', ['-p', PROMPT]] };

/** One short task in each provider that has a non-interactive mode, in a new temporary folder. */
function runTasks(providers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyarden-live-'));
  fs.writeFileSync(path.join(dir, 'README.md'), 'Wyarden live check\n');
  try {
    for (const provider of providers) {
      if (!RUNS[provider]) { console.log('  ' + collectors.providers[provider].label + ': start a short session by hand.'); continue; }
      const [command, args] = RUNS[provider];
      // A .cmd shim on Windows needs the shell; the prompt is the only argument with spaces, and it is quoted.
      const win = process.platform === 'win32';
      /** @type {import('node:child_process').SpawnSyncOptions} */
      const options = { cwd: dir, stdio: 'ignore', timeout: 180000 };
      const r = win ? spawnSync([command, ...args.map(a => (a.includes(' ') ? '"' + a + '"' : a))].join(' '), { ...options, shell: true }) : spawnSync(command, args, options);
      const err = /** @type {NodeJS.ErrnoException | undefined} */ (r.error);
      console.log('  ' + collectors.providers[provider].label + ': ' + (err ? 'did not start (' + (err.code || err.name) + ')' : r.status === 0 ? 'task ran' : 'task ended with ' + (r.status ?? r.signal)) +
        // Gemini CLI runs hooks only in a folder it trusts, and this one is new: a FAIL below may mean only that.
        (provider === 'gemini' ? ' (its hooks run only in a trusted folder: if it fails, run a short session by hand in one)' : ''));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function main(argv) {
  let within = 30, run = false;
  const asked = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--within') within = Number(argv[++i]);
    else if (argv[i] === '--run') run = true;
    else asked.push(argv[i]);
  }
  const known = Object.keys(collectors.providers);
  const unknown = asked.filter(p => !known.includes(p));
  if (!(within > 0) || unknown.length) {
    console.error('Usage: node tools/live-check.js [' + known.join('|') + ' ...] [--within minutes] [--run]' + (unknown.length ? '\nUnknown: ' + unknown.join(', ') : ''));
    return 2;
  }
  const hub = C.readHubFile();
  if (!hub) { console.error('No hub file: open the monitor in an editor window first.'); return 2; }
  const client = createHubClient({ window: { id: 'live-check' } });
  let status = await client.status();
  if (!status) { console.error('The hub did not answer: open the monitor in an editor window first.'); return 2; }
  console.log('Hub: build ' + (status.build || 'before 0.6.10') + ', ' + status.windows + ' window(s), up ' + collectors.ago(status.upMs) + '.');

  // Asked by name: checked whatever its setup says. Otherwise only a provider whose collector is set up.
  const bridge = collectors.bridgeFor(C.monitorHome());
  const setups = {};
  for (const provider of asked.length ? asked : known) setups[provider] = await collectors.status(provider, hub, bridge).catch(() => ({ state: 'unavailable' }));
  const checking = Object.keys(setups).filter(p => asked.length || setups[p].state === 'installed');
  for (const p of Object.keys(setups)) if (!checking.includes(p)) console.log('  skip  ' + collectors.providers[p].label + ': collector ' + setups[p].state);
  const started = Date.now();
  if (run && checking.length) {
    console.log('Running one short task in each:');
    runTasks(checking);
    await new Promise(r => setTimeout(r, 3000));          // the last hook's way to the hub
    status = (await client.status()) || status;
  }

  const now = Date.now(), limit = within * 60 * 1000;
  let failed = 0, checked = 0;
  for (const provider of checking) {
    const label = collectors.providers[provider].label, setup = setups[provider];
    const at = status.hookAt && status.hookAt[provider];
    const age = Number.isFinite(at) && !(run && RUNS[provider] && at < started) ? now - at : Infinity;   // with --run, from its task
    checked++;
    const ok = age <= limit;
    if (!ok) failed++;
    console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + label + ': collector ' + setup.state + ', ' +
      (Number.isFinite(age) ? 'last event ' + collectors.ago(age) + ' ago' : 'no event since the hub started') +
      (status.unheard && status.unheard[provider] ? ', ' + status.unheard[provider] + ' session(s) working unheard' : ''));
  }
  if (!checked) { console.log('No collector is set up: run Wyarden 3D Monitor: Set Up Collectors… first, or name the providers to check.'); return 1; }
  console.log(failed ? failed + ' of ' + checked + ' failed: run a short session in each, then check again.' : 'All ' + checked + ' passed.');
  return failed ? 1 : 0;
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { console.error(error); process.exitCode = 2; });
