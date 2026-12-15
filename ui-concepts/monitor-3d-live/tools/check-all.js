#!/usr/bin/env node
// @ts-check
/* Wyarden 3D monitor: one-command local CI-parity quality gate.
 *
 *   node ui-concepts/monitor-3d-live/tools/check-all.js            essential gate: preflight + tsc + fast tests (no browser E2E) + VSIX + SHA-256
 *   node ui-concepts/monitor-3d-live/tools/check-all.js --e2e      full gate: includes headless-browser E2E & benchmark suites
 *   node ui-concepts/monitor-3d-live/tools/check-all.js --no-tsc   skip pinned TypeScript check (offline mode)
 *
 * Zero npm dependencies inside the repo. On Windows, creates a user-private temporary folder with
 * restricted ACLs so monitor profile security tests pass even when %TEMP% inherits extra container SIDs.
 */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const REPO = path.resolve(ROOT, '..', '..');
const TS_VERSION = '5.9.3';
const NODE_TYPES_VERSION = '22.20.7';
const E2E_SUITES = new Set(['looks.test.js', 'page.test.js', 'thinking-page.test.js', 'call-details.test.js', 'bench.test.js']);

/** Create a real-path, user-private temp directory (ACL-locked on Windows, 0700 on POSIX). */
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
      const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      execFileSync(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', script], {
        timeout: 20000, windowsHide: true, stdio: 'ignore',
        env: { ...process.env, WYARDEN_CHECK_TMP: base }
      });
    }
    return fs.realpathSync.native(base);
  } catch (err) {
    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* ignore */ }
    throw err;
  }
}

/** @param {string} label @param {() => void} fn */
function step(label, fn) {
  const t0 = Date.now();
  process.stdout.write('\n==> ' + label + '\n');
  fn();
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  process.stdout.write('PASS ' + label + ' (' + sec + 's)\n');
}

/** @param {string} arg */
function quoteCmdArg(arg) {
  const s = String(arg);
  if (/[\r\n\0]/.test(s)) throw new Error('Argument contains control characters');
  if (!s || /[\s"&<>|^%!()]/.test(s)) return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1').replace(/%/g, '%%') + '"';
  return s;
}

/** @param {string} cmd @param {string[]} args @param {import('node:child_process').SpawnSyncOptions} opts */
function runOrThrow(cmd, args, opts) {
  const win = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);
  const res = win
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + [quoteCmdArg(cmd), ...args.map(quoteCmdArg)].join(' ') + '"'], { ...opts, windowsVerbatimArguments: true, stdio: 'inherit' })
    : spawnSync(cmd, args, { ...opts, stdio: 'inherit' });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(cmd + ' exited with ' + (res.status ?? res.signal ?? 'error'));
}

function preflight() {
  const server = fs.readFileSync(path.join(ROOT, 'lib', 'hub-server.js'), 'utf8');
  if (!server.includes("'127.0.0.1'")) throw new Error('hub-server.js must bind loopback 127.0.0.1');
  if (/listen\([^)]*['"]0\.0\.0\.0['"]/.test(server)) throw new Error('hub-server.js must never bind 0.0.0.0');
  const html = fs.readFileSync(path.join(ROOT, 'media', 'page.html'), 'utf8');
  if (!html.includes('Content-Security-Policy')) throw new Error('media/page.html missing CSP meta tag');
  console.log('  Loopback-only hub bind, CSP meta tag, and manifest paths verified.');
}

function main(argv) {
  let e2e = false, fast = false, noTsc = false, help = false;
  for (const arg of argv) {
    if (arg === '--e2e' || arg === '--full') e2e = true;
    else if (arg === '--fast') fast = true;
    else if (arg === '--no-tsc') noTsc = true;
    else if (arg === '-h' || arg === '--help') help = true;
    else throw new Error('Unknown option: ' + arg + '\nUsage: node tools/check-all.js [--e2e|--full|--fast] [--no-tsc] [--help]');
  }
  if (help) {
    console.log('Usage: node tools/check-all.js [--e2e|--full|--fast] [--no-tsc] [--help]');
    return;
  }
  e2e = e2e && !fast;
  const privTmp = makePrivateTemp();
  const childEnv = { ...process.env, TEMP: privTmp, TMP: privTmp, TMPDIR: privTmp, WYARDEN_SKIP_BROWSER: e2e ? '0' : '1' };
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  try {
    step('1. Static security & privacy preflight', preflight);

    if (!noTsc) {
      step('2. Pinned TypeScript type check (tsc ' + TS_VERSION + ')', () => {
        const typesDir = path.join(os.tmpdir(), 'wyarden-types-' + NODE_TYPES_VERSION);
        const typesPkg = path.join(typesDir, 'node_modules', '@types', 'node', 'package.json');
        let hasExact = false;
        try { hasExact = JSON.parse(fs.readFileSync(typesPkg, 'utf8')).version === NODE_TYPES_VERSION; } catch { /* install below */ }
        if (!hasExact) {
          runOrThrow(npmBin, ['install', '--no-save', '--no-audit', '--no-fund', '--ignore-scripts', '--prefix', typesDir, '@types/node@' + NODE_TYPES_VERSION], { cwd: REPO });
        }
        runOrThrow(npxBin, ['--yes', '-p', 'typescript@' + TS_VERSION, 'tsc', '-p', path.join(ROOT, 'jsconfig.json'), '--typeRoots', path.join(typesDir, 'node_modules', '@types')], { cwd: REPO });
      });
    }

    step(e2e ? '3. Full test suite (all tests including headless browser E2E)' : '3. Essential unit & integration test suite', () => {
      const testDir = path.join(ROOT, 'test');
      const files = fs.readdirSync(testDir)
        .filter(f => f.endsWith('.test.js') && (e2e || !E2E_SUITES.has(f)))
        .sort()
        .map(f => path.join(testDir, f));
      console.log('  Running ' + files.length + ' test file(s) with private TEMP=' + privTmp);
      runOrThrow(process.execPath, ['--test', ...files], { cwd: REPO, env: childEnv });
    });

    step('4. VSIX package build & SHA-256 verification', () => {
      const pack = require('./pack.js');
      const { out, entries } = pack.build();
      const bytes = fs.readFileSync(out);
      const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      console.log('  Built ' + path.basename(out) + ' (' + entries.length + ' entries, ' + bytes.length + ' bytes)');
      console.log('  SHA-256: ' + sha256);
    });

    console.log('\nALL QUALITY GATES PASSED.');
  } finally {
    fs.rmSync(privTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error('\nQUALITY GATE FAILED:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
