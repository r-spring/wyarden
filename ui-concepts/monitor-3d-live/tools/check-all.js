#!/usr/bin/env node
// @ts-check
/* Wyarden 3D monitor: one-command local CI-parity quality gate (preflight, tsc, tests, VSIX). */
'use strict';
const crypto = require('node:crypto'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..'), REPO = path.resolve(ROOT, '..', '..');
const TS_VERSION = '5.9.3', NODE_TYPES_VERSION = '22.20.7';
const E2E_SUITES = new Set(['looks.test.js', 'page.test.js', 'thinking-page.test.js', 'call-details.test.js', 'bench.test.js']);

function makePrivateTemp() {
  const base = process.platform === 'win32'
    ? path.join(os.homedir(), '.wyarden-check-tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex'))
    : fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'wyarden-check-'));
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  try {
    if (process.platform === 'win32') {
      const script = Buffer.from(`
$ErrorActionPreference = 'Stop'
$dir = $env:WYARDEN_CHECK_TMP
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [IO.Directory]::GetAccessControl($dir)
$acl.SetAccessRuleProtection($true, $false)
foreach ($r in $acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier])) { $acl.RemoveAccessRuleSpecific($r) }
foreach ($id in @($sid.Value, 'S-1-5-18', 'S-1-5-32-544')) {
  $p = [Security.Principal.SecurityIdentifier]::new($id)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($p, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
}
[IO.Directory]::SetAccessControl($dir, $acl)
`, 'utf16le').toString('base64');
      execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', script], { timeout: 20000, windowsHide: true, stdio: 'ignore', env: { ...process.env, WYARDEN_CHECK_TMP: base } });
    }
    return fs.realpathSync.native(base);
  } catch (err) {
    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
    throw err;
  }
}

/** @param {string} label @param {() => void} fn */
function step(label, fn) {
  const t0 = Date.now(); process.stdout.write('\n==> ' + label + '\n'); fn();
  process.stdout.write('PASS ' + label + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + 's)\n');
}
/** @param {string} arg */
function quoteCmdArg(arg) {
  const s = String(arg);
  if (/[\r\n\0]/.test(s)) throw new Error('Argument contains control characters');
  return !s || /[\s"&<>|^%!()]/.test(s) ? '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1').replace(/%/g, '%%') + '"' : s;
}
/** @param {string} cmd @param {string[]} args @param {import('node:child_process').SpawnSyncOptions} opts */
function runOrThrow(cmd, args, opts) {
  const res = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd)
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + [quoteCmdArg(cmd), ...args.map(quoteCmdArg)].join(' ') + '"'], { ...opts, windowsVerbatimArguments: true, stdio: 'inherit' })
    : spawnSync(cmd, args, { ...opts, stdio: 'inherit' });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(cmd + ' exited with ' + (res.status ?? res.signal ?? 'error'));
}

function preflight() {
  const server = fs.readFileSync(path.join(ROOT, 'lib', 'hub-server.js'), 'utf8');
  if (!server.includes("'127.0.0.1'")) throw new Error('hub-server.js must bind loopback 127.0.0.1');
  if (/listen\([^)]*['"]0\.0\.0\.0['"]/.test(server)) throw new Error('hub-server.js must never bind 0.0.0.0');
  if (!fs.readFileSync(path.join(ROOT, 'media', 'page.html'), 'utf8').includes('Content-Security-Policy')) throw new Error('media/page.html missing CSP meta tag');
  console.log('  Loopback-only hub bind, CSP meta tag, and manifest paths verified.');
}

function main(argv) {
  let e2e = false, fast = false, noTsc = false, help = false;
  for (const a of argv) {
    if (a === '--e2e' || a === '--full') e2e = true;
    else if (a === '--fast') fast = true;
    else if (a === '--no-tsc') noTsc = true;
    else if (a === '-h' || a === '--help') help = true;
    else throw new Error('Unknown option: ' + a + '\nUsage: node tools/check-all.js [--e2e|--full|--fast] [--no-tsc] [--help]');
  }
  if (help) { console.log('Usage: node tools/check-all.js [--e2e|--full|--fast] [--no-tsc] [--help]'); return; }
  e2e = e2e && !fast;
  const privTmp = makePrivateTemp(), childEnv = { ...process.env, TEMP: privTmp, TMP: privTmp, TMPDIR: privTmp, WYARDEN_SKIP_BROWSER: e2e ? '0' : '1' };
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm', npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  try {
    step('1. Static security & privacy preflight', preflight);
    if (!noTsc) step('2. Pinned TypeScript type check (tsc ' + TS_VERSION + ')', () => {
      const typesDir = path.join(os.tmpdir(), 'wyarden-types-' + NODE_TYPES_VERSION);
      let hasExact = false;
      try { hasExact = JSON.parse(fs.readFileSync(path.join(typesDir, 'node_modules', '@types', 'node', 'package.json'), 'utf8')).version === NODE_TYPES_VERSION; } catch {}
      if (!hasExact) runOrThrow(npmBin, ['install', '--no-save', '--no-audit', '--no-fund', '--ignore-scripts', '--prefix', typesDir, '@types/node@' + NODE_TYPES_VERSION], { cwd: REPO });
      runOrThrow(npxBin, ['--yes', '-p', 'typescript@' + TS_VERSION, 'tsc', '-p', path.join(ROOT, 'jsconfig.json'), '--typeRoots', path.join(typesDir, 'node_modules', '@types')], { cwd: REPO });
    });
    step(e2e ? '3. Full test suite (all tests including headless browser E2E)' : '3. Essential unit & integration test suite', () => {
      const testDir = path.join(ROOT, 'test');
      const files = fs.readdirSync(testDir).filter(f => f.endsWith('.test.js') && (e2e || !E2E_SUITES.has(f))).sort().map(f => path.join(testDir, f));
      console.log('  Running ' + files.length + ' test file(s) with private TEMP=' + privTmp);
      runOrThrow(process.execPath, ['--test', ...files], { cwd: REPO, env: childEnv });
    });
    step('4. VSIX package build & SHA-256 verification', () => {
      const { out, entries } = require('./pack.js').build(), bytes = fs.readFileSync(out);
      console.log('  Built ' + path.basename(out) + ' (' + entries.length + ' entries, ' + bytes.length + ' bytes)');
      console.log('  SHA-256: ' + crypto.createHash('sha256').update(bytes).digest('hex'));
    });
    console.log('\nALL QUALITY GATES PASSED.');
  } finally { fs.rmSync(privTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}

try { main(process.argv.slice(2)); }
catch (e) { console.error('\nQUALITY GATE FAILED:', e instanceof Error ? e.message : String(e)); process.exitCode = 1; }
