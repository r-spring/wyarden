// @ts-check
/* Wyarden 3D monitor: the live check before a release.
 *
 *   node tools/live-check.js                         every provider whose collector is set up on this machine
 *   node tools/live-check.js claude codex            only these (claude, codex, grok, antigravity, gemini)
 *   node tools/live-check.js --within 60             an event in the last 60 minutes counts (default 30)
 *   node tools/live-check.js --run                   first runs one short task in each of Claude Code, Codex, Grok Build and Gemini CLI
 *   node tools/live-check.js --run --dir <folder>    runs --run inside an existing folder (e.g. one Gemini CLI trusts), leaving it intact
 *
 * The tests use recorded and invented events; only a real provider shows that its hooks still reach the hub.
 * Before a release, with the new build installed and the monitor open in an editor window, run one short
 * session in each provider: ask it to read a file and to run one command. Then run this. It asks the running
 * hub what each provider's collector last sent, and reads each provider's collector setup, and prints one line
 * for each provider. It exits with 1 when a provider checked has no recent event.
 *
 * --run does the sessions itself, where it can: in a new temporary folder that holds one README.md (or in the
 * existing folder named by --dir, creating a small disposable wyarden-live-check-README.md only when no README.md
 * exists and removing only that file), it asks `claude -p`, `codex exec`, `grok -p` and `gemini -p` to read that
 * file and give its first line. Each uses a little of that provider's quota. Antigravity has no such mode known
 * here: start its session by hand. Without --run it changes nothing and starts nothing.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const C = require('../lib/contract.js');
const collectors = require('../lib/collectors.js');
const install = require('../lib/install.js');
const { createHubClient } = require('../lib/hub-client.js');
const { geminiDir } = require('../lib/providers/gemini-config.js');

const promptFor = fileName => 'Read ' + fileName + ' and reply with its first line only.';
// The temporary folder is no Git repository, which `codex exec` refuses without its flag. Grok Build's -p asks
// before a tool runs; its PreToolUse hook has fired by then, and that event is what is checked.
function runsFor(fileName) {
  const prompt = promptFor(fileName);
  return {
    claude: ['claude', ['-p', prompt]],
    codex: ['codex', ['exec', '--skip-git-repo-check', prompt]],
    grok: ['grok', ['-p', prompt]],
    gemini: ['gemini', ['-p', prompt]]
  };
}
const RUNNABLE = new Set(Object.keys(runsFor('README.md')));

/** Parse CLI arguments and validate --within, --dir and provider names. */
function parseArgs(argv, known = Object.keys(collectors.providers)) {
  let within = 30, run = false, dir = null, error = null, help = false;
  const asked = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '-h' || argv[i] === '--help') {
      help = true;
    } else if (argv[i] === '--within') {
      within = i + 1 < argv.length ? Number(argv[++i]) : NaN;
    } else if (argv[i].startsWith('--within=')) {
      within = Number(argv[i].slice('--within='.length));
    } else if (argv[i] === '--run') {
      run = true;
    } else if (argv[i] === '--dir') {
      if (i + 1 >= argv.length || !argv[i + 1]) { error = '--dir needs a folder path.'; break; }
      dir = argv[++i];
    } else if (argv[i].startsWith('--dir=')) {
      dir = argv[i].slice('--dir='.length);
      if (!dir) { error = '--dir needs a folder path.'; break; }
    } else if (argv[i].startsWith('-')) {
      error = 'Unknown option: ' + argv[i];
      break;
    } else {
      asked.push(argv[i]);
    }
  }
  const unknown = asked.filter(p => !known.includes(p));
  if (!help && !error && (!(Number.isFinite(within) && within > 0) || unknown.length)) {
    error = 'Usage: node tools/live-check.js [' + known.join('|') + ' ...] [--within minutes] [--run] [--dir folder]' + (unknown.length ? '\nUnknown: ' + unknown.join(', ') : '');
  }
  if (!help && !error && dir !== null) {
    const resolved = path.resolve(dir);
    let st = null;
    try { st = fs.statSync(resolved); } catch { /* handled below */ }
    if (!st || !st.isDirectory()) error = 'Not an existing folder: ' + dir;
    else dir = resolved;
  }
  return help ? { within, run, dir, asked, error, help: true } : { within, run, dir, asked, error };
}

/** Work folder for --run: a fresh temp folder when none was named, or the caller's existing folder left intact. */
function prepareWorkDir(userDir) {
  if (!userDir) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyarden-live-'));
    fs.writeFileSync(path.join(dir, 'README.md'), 'Wyarden live check\n');
    return { dir, fileName: 'README.md', ownedDir: true, cleanup: () => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* ignore */ } } };
  }
  const readme = path.join(userDir, 'README.md');
  let hasReadme = false;
  try { hasReadme = fs.statSync(readme).isFile(); } catch { /* none */ }
  if (hasReadme) return { dir: userDir, fileName: 'README.md', ownedDir: false, cleanup: () => {} };
  const fileName = 'wyarden-live-check-README.md';
  const target = path.join(userDir, fileName);
  let created = false;
  try {
    fs.writeFileSync(target, 'Wyarden live check\n', { flag: 'wx' });
    created = true;
  } catch (err) {
    if (!err || err.code !== 'EEXIST') throw err;
  }
  return { dir: userDir, fileName, ownedDir: false, cleanup: () => { if (created) try { fs.rmSync(target, { force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* ignore */ } } };
}

const TRUST_LEVELS = new Set(['TRUST_FOLDER', 'TRUST_PARENT', 'DO_NOT_TRUST']);

/**
 * Read-only check of Gemini CLI's <geminiHome>/trustedFolders.json (Gemini CLI 0.62.0 format).
 * Returns true when `dir` is trusted by a matching TRUST_FOLDER or TRUST_PARENT rule and not
 * overridden by a more specific (or equally specific) DO_NOT_TRUST rule; false otherwise.
 */
function isGeminiFolderTrusted(dir, geminiHome = geminiDir()) {
  if (typeof dir !== 'string' || !dir || typeof geminiHome !== 'string' || !geminiHome) return false;
  let parsed;
  try {
    const raw = fs.readFileSync(path.join(geminiHome, 'trustedFolders.json'), 'utf8');
    parsed = JSON.parse(raw.replace(/^\ufeff/, ''));
  } catch { return false; }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return false;

  const rawTarget = C.isAbsolute(dir) ? dir : path.resolve(dir);
  const targetFlavour = C.flavour(rawTarget);
  const targetReal = C.realOf(rawTarget);
  let bestLen = -1;
  let bestTrust = null;

  for (const [rulePath, trustLevel] of Object.entries(parsed)) {
    if (!TRUST_LEVELS.has(trustLevel)) continue;
    if (typeof rulePath !== 'string' || !C.isAbsolute(rulePath)) continue;
    if (C.flavour(rulePath) !== targetFlavour) continue;
    const lexRule = C.lexical(rulePath);
    const effectiveRaw = trustLevel === 'TRUST_PARENT' ? targetFlavour.dirname(lexRule) : lexRule;
    const effectiveReal = C.realOf(effectiveRaw);
    if (!C.isInside(effectiveReal, targetReal)) continue;
    const score = effectiveReal.length;
    if (score > bestLen || (score === bestLen && trustLevel === 'DO_NOT_TRUST')) {
      bestLen = score;
      bestTrust = trustLevel;
    }
  }
  return bestTrust === 'TRUST_FOLDER' || bestTrust === 'TRUST_PARENT';
}

/** Human-readable explanation for a collector setup state in live-check output. */
function describeSetupState(state, bridgeChange) {
  if (state === 'bridge-unavailable') {
    if (bridgeChange && bridgeChange.error) return 'bridge-unavailable (' + bridgeChange.error + ')';
    if (bridgeChange && !bridgeChange.exists) return 'bridge-unavailable (collector-v2.js is missing — run Wyarden 3D Monitor: Set Up Collectors…)';
    if (bridgeChange && bridgeChange.changed) return 'bridge-unavailable (collector-v2.js is from an earlier build — install/reload the new build and run Wyarden 3D Monitor: Set Up Collectors…)';
    return 'bridge-unavailable (run Wyarden 3D Monitor: Set Up Collectors…)';
  }
  if (state === 'missing') return 'missing (hooks not installed — run Wyarden 3D Monitor: Set Up Collectors…)';
  return state;
}

/**
 * One short task in each provider that has a non-interactive mode, in a new temporary folder or --dir.
 * @param {string[]} providers
 * @param {{ dir?: string | null, geminiHome?: string }} [options]
 */
function runTasks(providers, { dir: userDir, geminiHome = geminiDir() } = {}) {
  const work = prepareWorkDir(userDir);
  const runs = runsFor(work.fileName);
  try {
    for (const provider of providers) {
      if (!runs[provider]) { console.log('  ' + collectors.providers[provider].label + ': start a short session by hand.'); continue; }
      const geminiTrusted = provider === 'gemini' ? isGeminiFolderTrusted(work.dir, geminiHome) : true;
      if (provider === 'gemini' && !geminiTrusted) {
        console.log('  Gemini CLI: warning — ' + work.dir + ' is not trusted in Gemini CLI (trustedFolders.json).');
        console.log('    Gemini CLI will NOT fire hooks in this folder until it (or a parent folder) is trusted.');
        console.log('    Pass --dir <a-trusted-folder>, or open `gemini` once in this folder and trust it.');
      }
      const [command, args] = runs[provider];
      // A .cmd shim on Windows needs the shell; the prompt is the only argument with spaces, and it is quoted.
      const win = process.platform === 'win32';
      /** @type {import('node:child_process').SpawnSyncOptions} */
      const options = { cwd: work.dir, stdio: 'ignore', timeout: 180000 };
      const r = win ? spawnSync([command, ...args.map(a => (/[\s"&<>|^%!()]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a))].join(' '), { ...options, shell: true }) : spawnSync(command, args, options);
      const err = /** @type {NodeJS.ErrnoException | undefined} */ (r.error);
      const outcome = err ? (err.code === 'ETIMEDOUT' ? 'timed out' : 'did not start (' + (err.code || err.name) + ')') : r.status === 0 ? 'task ran' : 'task ended with ' + (r.status ?? r.signal);
      console.log('  ' + collectors.providers[provider].label + ': ' + outcome +
        (provider === 'gemini' ? (geminiTrusted ? ' (trusted folder)' : ' (untrusted folder — hooks will not fire unless folder trust is disabled)') : ''));
    }
  } finally { work.cleanup(); }
}

async function main(argv) {
  const known = Object.keys(collectors.providers);
  const { within, run, dir, asked, error, help } = parseArgs(argv, known);
  if (help) { console.log('Usage: node tools/live-check.js [' + known.join('|') + ' ...] [--within minutes] [--run] [--dir folder]'); return 0; }
  if (error) { console.error(error); return 2; }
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
  let bridgeChange = null;
  if (Object.values(setups).some(s => s.state === 'bridge-unavailable')) {
    try { bridgeChange = install.planBridge(bridge.dir, bridge.file); } catch { /* fall back to generic message */ }
  }
  const checking = Object.keys(setups).filter(p => asked.length || setups[p].state === 'installed');
  for (const p of Object.keys(setups)) if (!checking.includes(p)) console.log('  skip  ' + collectors.providers[p].label + ': collector ' + describeSetupState(setups[p].state, bridgeChange));
  const started = Date.now();
  if (run && checking.length) {
    console.log('Running one short task in each' + (dir ? ' (in ' + dir + ')' : '') + ':');
    runTasks(checking, { dir });
    await new Promise(r => setTimeout(r, 3000));          // the last hook's way to the hub
    status = (await client.status()) || status;
  }

  const now = Date.now(), limit = within * 60 * 1000;
  let failed = 0, checked = 0;
  for (const provider of checking) {
    const label = collectors.providers[provider].label, setup = setups[provider];
    const at = status.hookAt && status.hookAt[provider];
    const age = Number.isFinite(at) && !(run && RUNNABLE.has(provider) && at < started) ? now - at : Infinity;   // with --run, from its task
    checked++;
    const ok = age <= limit;
    if (!ok) failed++;
    console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + label + ': collector ' + describeSetupState(setup.state, bridgeChange) + ', ' +
      (Number.isFinite(age) ? 'last event ' + collectors.ago(age) + ' ago' : 'no event since the hub started') +
      (status.unheard && status.unheard[provider] ? ', ' + status.unheard[provider] + ' session(s) working unheard' : ''));
  }
  if (!checked) { console.log('No collector is set up: run Wyarden 3D Monitor: Set Up Collectors… first, or name the providers to check.'); return 1; }
  console.log(failed ? failed + ' of ' + checked + ' failed: run a short session in each, then check again.' : 'All ' + checked + ' passed.');
  return failed ? 1 : 0;
}

module.exports = { parseArgs, prepareWorkDir, runsFor, promptFor, isGeminiFolderTrusted, describeSetupState };

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { console.error(error); process.exitCode = 2; });
}
