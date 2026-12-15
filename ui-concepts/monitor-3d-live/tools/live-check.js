// @ts-check
/* Wyarden 3D monitor: pre-release live collector check (--within, --run, --dir). */
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const C = require('../lib/contract.js'), collectors = require('../lib/collectors.js'), install = require('../lib/install.js');
const { createHubClient } = require('../lib/hub-client.js'), { geminiDir } = require('../lib/providers/gemini-config.js');

const promptFor = fileName => 'Read ' + fileName + ' and reply with its first line only.';
function runsFor(fileName) {
  const prompt = promptFor(fileName);
  return { claude: ['claude', ['-p', prompt]], codex: ['codex', ['exec', '--skip-git-repo-check', prompt]], grok: ['grok', ['-p', prompt]], gemini: ['gemini', ['-p', prompt]] };
}
const RUNNABLE = new Set(Object.keys(runsFor('README.md')));
const TRUST_LEVELS = new Set(['TRUST_FOLDER', 'TRUST_PARENT', 'DO_NOT_TRUST']);

function parseArgs(argv, known = Object.keys(collectors.providers)) {
  let within = 30, run = false, dir = null, error = null, help = false;
  const asked = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') help = true;
    else if (a === '--within') within = i + 1 < argv.length ? Number(argv[++i]) : NaN;
    else if (a.startsWith('--within=')) within = Number(a.slice(9));
    else if (a === '--run') run = true;
    else if (a === '--dir') { if (i + 1 >= argv.length || !argv[i + 1]) { error = '--dir needs a folder path.'; break; } dir = argv[++i]; }
    else if (a.startsWith('--dir=')) { dir = a.slice(6); if (!dir) { error = '--dir needs a folder path.'; break; } }
    else if (a.startsWith('-')) { error = 'Unknown option: ' + a; break; }
    else asked.push(a);
  }
  const unknown = asked.filter(p => !known.includes(p));
  if (!help && !error && (!(Number.isFinite(within) && within > 0) || unknown.length)) {
    error = 'Usage: node tools/live-check.js [' + known.join('|') + ' ...] [--within minutes] [--run] [--dir folder]' + (unknown.length ? '\nUnknown: ' + unknown.join(', ') : '');
  }
  if (!help && !error && dir !== null) {
    const resolved = path.resolve(dir);
    let st = null; try { st = fs.statSync(resolved); } catch {}
    if (!st || !st.isDirectory()) error = 'Not an existing folder: ' + dir; else dir = resolved;
  }
  return help ? { within, run, dir, asked, error, help: true } : { within, run, dir, asked, error };
}

function prepareWorkDir(userDir) {
  if (!userDir) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyarden-live-'));
    fs.writeFileSync(path.join(dir, 'README.md'), 'Wyarden live check\n');
    return { dir, fileName: 'README.md', ownedDir: true, cleanup: () => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {} } };
  }
  let hasReadme = false; try { hasReadme = fs.statSync(path.join(userDir, 'README.md')).isFile(); } catch {}
  if (hasReadme) return { dir: userDir, fileName: 'README.md', ownedDir: false, cleanup: () => {} };
  const fileName = 'wyarden-live-check-README.md', target = path.join(userDir, fileName);
  let created = false;
  try { fs.writeFileSync(target, 'Wyarden live check\n', { flag: 'wx' }); created = true; } catch (err) { if (!err || err.code !== 'EEXIST') throw err; }
  return { dir: userDir, fileName, ownedDir: false, cleanup: () => { if (created) try { fs.rmSync(target, { force: true, maxRetries: 5, retryDelay: 50 }); } catch {} } };
}

function isGeminiFolderTrusted(dir, geminiHome = geminiDir()) {
  if (typeof dir !== 'string' || !dir || typeof geminiHome !== 'string' || !geminiHome) return false;
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(path.join(geminiHome, 'trustedFolders.json'), 'utf8').replace(/^\ufeff/, '')); } catch { return false; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const rawTarget = C.isAbsolute(dir) ? dir : path.resolve(dir), targetFlavour = C.flavour(rawTarget), targetReal = C.realOf(rawTarget);
  let bestLen = -1, bestTrust = null;
  for (const [rulePath, trust] of Object.entries(parsed)) {
    if (!TRUST_LEVELS.has(trust) || typeof rulePath !== 'string' || !C.isAbsolute(rulePath) || C.flavour(rulePath) !== targetFlavour) continue;
    const lex = C.lexical(rulePath), eff = C.realOf(trust === 'TRUST_PARENT' ? targetFlavour.dirname(lex) : lex);
    if (!C.isInside(eff, targetReal)) continue;
    if (eff.length > bestLen || (eff.length === bestLen && trust === 'DO_NOT_TRUST')) { bestLen = eff.length; bestTrust = trust; }
  }
  return bestTrust === 'TRUST_FOLDER' || bestTrust === 'TRUST_PARENT';
}

function describeSetupState(state, bridgeChange) {
  if (state === 'bridge-unavailable') {
    if (bridgeChange?.error) return 'bridge-unavailable (' + bridgeChange.error + ')';
    if (bridgeChange && !bridgeChange.exists) return 'bridge-unavailable (collector-v2.js is missing — run Wyarden 3D Monitor: Set Up Collectors…)';
    if (bridgeChange?.changed) return 'bridge-unavailable (collector-v2.js is from an earlier build — install/reload the new build and run Wyarden 3D Monitor: Set Up Collectors…)';
    return 'bridge-unavailable (run Wyarden 3D Monitor: Set Up Collectors…)';
  }
  return state === 'missing' ? 'missing (hooks not installed — run Wyarden 3D Monitor: Set Up Collectors…)' : state;
}

/** @param {string[]} providers @param {{ dir?: string | null, geminiHome?: string }} [options] */
function runTasks(providers, { dir: userDir, geminiHome = geminiDir() } = {}) {
  const work = prepareWorkDir(userDir), runs = runsFor(work.fileName);
  try {
    for (const provider of providers) {
      if (!runs[provider]) { console.log('  ' + collectors.providers[provider].label + ': start a short session by hand.'); continue; }
      const geminiTrusted = provider === 'gemini' ? isGeminiFolderTrusted(work.dir, geminiHome) : true;
      if (provider === 'gemini' && !geminiTrusted) {
        console.log('  Gemini CLI: warning — ' + work.dir + ' is not trusted in Gemini CLI (trustedFolders.json).\n    Gemini CLI will NOT fire hooks in this folder until it (or a parent folder) is trusted.\n    Pass --dir <a-trusted-folder>, or open `gemini` once in this folder and trust it.');
      }
      const [command, args] = runs[provider];
      /** @type {import('node:child_process').SpawnSyncOptions} */ const opts = { cwd: work.dir, stdio: 'ignore', timeout: 180000 };
      const r = process.platform === 'win32'
        ? spawnSync([command, ...args.map(a => (/[\s"&<>|^%!()]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a))].join(' '), { ...opts, shell: true })
        : spawnSync(command, args, opts);
      const err = /** @type {NodeJS.ErrnoException | undefined} */ (r.error);
      const outcome = err ? (err.code === 'ETIMEDOUT' ? 'timed out' : 'did not start (' + (err.code || err.name) + ')') : r.status === 0 ? 'task ran' : 'task ended with ' + (r.status ?? r.signal);
      console.log('  ' + collectors.providers[provider].label + ': ' + outcome + (provider === 'gemini' ? (geminiTrusted ? ' (trusted folder)' : ' (untrusted folder — hooks will not fire unless folder trust is disabled)') : ''));
    }
  } finally { work.cleanup(); }
}

async function main(argv) {
  const known = Object.keys(collectors.providers), { within, run, dir, asked, error, help } = parseArgs(argv, known);
  if (help) { console.log('Usage: node tools/live-check.js [' + known.join('|') + ' ...] [--within minutes] [--run] [--dir folder]'); return 0; }
  if (error) { console.error(error); return 2; }
  const hub = C.readHubFile();
  if (!hub) { console.error('No hub file: open the monitor in an editor window first.'); return 2; }
  const client = createHubClient({ window: { id: 'live-check' } });
  let status = await client.status();
  if (!status) { console.error('The hub did not answer: open the monitor in an editor window first.'); return 2; }
  console.log('Hub: build ' + (status.build || 'before 0.6.10') + ', ' + status.windows + ' window(s), up ' + collectors.ago(status.upMs) + '.');
  const bridge = collectors.bridgeFor(C.monitorHome()), setups = {};
  for (const p of asked.length ? asked : known) setups[p] = await collectors.status(p, hub, bridge).catch(() => ({ state: 'unavailable' }));
  let bridgeChange = null;
  if (Object.values(setups).some(s => s.state === 'bridge-unavailable')) try { bridgeChange = install.planBridge(bridge.dir, bridge.file); } catch {}
  const checking = Object.keys(setups).filter(p => asked.length || setups[p].state === 'installed');
  for (const p of Object.keys(setups)) if (!checking.includes(p)) console.log('  skip  ' + collectors.providers[p].label + ': collector ' + describeSetupState(setups[p].state, bridgeChange));
  const started = Date.now();
  if (run && checking.length) {
    console.log('Running one short task in each' + (dir ? ' (in ' + dir + ')' : '') + ':');
    runTasks(checking, { dir });
    await new Promise(r => setTimeout(r, 3000));
    status = (await client.status()) || status;
  }
  const now = Date.now(), limit = within * 60000;
  let failed = 0, checked = 0;
  for (const p of checking) {
    const at = status.hookAt?.[p], age = Number.isFinite(at) && !(run && RUNNABLE.has(p) && at < started) ? now - at : Infinity, ok = age <= limit;
    checked++; if (!ok) failed++;
    console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + collectors.providers[p].label + ': collector ' + describeSetupState(setups[p].state, bridgeChange) + ', ' +
      (Number.isFinite(age) ? 'last event ' + collectors.ago(age) + ' ago' : 'no event since the hub started') +
      (status.unheard?.[p] ? ', ' + status.unheard[p] + ' session(s) working unheard' : ''));
  }
  if (!checked) { console.log('No collector is set up: run Wyarden 3D Monitor: Set Up Collectors… first, or name the providers to check.'); return 1; }
  console.log(failed ? failed + ' of ' + checked + ' failed: run a short session in each, then check again.' : 'All ' + checked + ' passed.');
  return failed ? 1 : 0;
}

module.exports = { parseArgs, prepareWorkDir, runsFor, promptFor, isGeminiFolderTrusted, describeSetupState };
if (require.main === module) main(process.argv.slice(2)).then(c => { process.exitCode = c; }, e => { console.error(e); process.exitCode = 2; });
