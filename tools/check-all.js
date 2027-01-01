#!/usr/bin/env node
// @ts-check
/* Wyarden 3D monitor (Entomatica Add-on v2): one-command local CI-parity quality gate.
 *
 *   node tools/check-all.js            essential gate: preflight + tsc + fast tests + add-on package + SHA-256
 *   node tools/check-all.js --e2e      full gate: includes headless-browser E2E & benchmark suites
 *   node tools/check-all.js --no-tsc   skip pinned TypeScript check (offline mode)
 *
 * Zero npm dependencies inside the repo.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const TS_VERSION = '5.9.3';
const NODE_TYPES_VERSION = '22.20.7';
const E2E_SUITES = new Set(['looks.test.js', 'page.test.js', 'thinking-page.test.js', 'bench.test.js', 'e2e-full-audit.test.js']);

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
  return !s || /[\s"&<>|^%!()]/.test(s) ? '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1').replace(/%/g, '%%') + '"' : s;
}

/** @param {string} cmd @param {string[]} args @param {import('node:child_process').SpawnSyncOptions} opts */
function runOrThrow(cmd, args, opts) {
  const win = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);
  const res = win
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + [quoteCmdArg(cmd), ...args.map(quoteCmdArg)].join(' ') + '"'], { ...opts, windowsVerbatimArguments: true, stdio: 'inherit' })
    : spawnSync(cmd, args, { ...opts, stdio: 'inherit' });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(cmd + ' exited with status ' + res.status);
}

function preflight() {
  const webServer = fs.readFileSync(path.join(ROOT, 'lib', 'web-server.js'), 'utf8');
  if (!webServer.includes("'127.0.0.1'")) throw new Error('lib/web-server.js must bind loopback 127.0.0.1');
  if (/listen\([^)]*['"]0\.0\.0\.0['"]/.test(webServer)) throw new Error('lib/web-server.js must never bind 0.0.0.0');
  const html = fs.readFileSync(path.join(ROOT, 'ui', 'page.html'), 'utf8');
  if (!html.includes('Content-Security-Policy')) throw new Error('ui/page.html missing CSP meta tag');
  const pack = require('./pack-addon.js');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const errs = pack.validateManifest(manifest, ROOT);
  if (errs.length) throw new Error('manifest.json invalid: ' + errs.join('; '));
  console.log('  Loopback-only browser bind, CSP meta tag, and Entomatica Add-on v2 manifest verified.');
}

function main(argv) {
  const unknown = argv.find(a => !['--e2e', '--full', '--fast', '--no-tsc', '--allow-untracked'].includes(a));
  if (unknown) throw new Error('Unknown option: ' + unknown + '\nUsage: node tools/check-all.js [--e2e|--full|--fast] [--no-tsc] [--allow-untracked]');
  const e2e = (argv.includes('--e2e') || argv.includes('--full')) && !argv.includes('--fast');
  const noTsc = argv.includes('--no-tsc');
  const allowUntracked = argv.includes('--allow-untracked');
  const childEnv = { ...process.env, WYARDEN_SKIP_BROWSER: e2e ? '0' : '1' };
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';

  step('1. Static security, CSP & manifest v2 preflight', preflight);

  if (!noTsc) {
    step('2. Pinned TypeScript type check (tsc ' + TS_VERSION + ')', () => {
      const typesDir = path.join(os.tmpdir(), 'wyarden-types-' + NODE_TYPES_VERSION);
      let hasExact = false;
      try { hasExact = JSON.parse(fs.readFileSync(path.join(typesDir, 'node_modules', '@types', 'node', 'package.json'), 'utf8')).version === NODE_TYPES_VERSION; } catch {}
      if (!hasExact) {
        runOrThrow(npmBin, ['install', '--no-save', '--no-audit', '--no-fund', '--ignore-scripts', '--prefix', typesDir, '@types/node@' + NODE_TYPES_VERSION], { cwd: ROOT });
      }
      runOrThrow(npxBin, ['--yes', '-p', 'typescript@' + TS_VERSION, 'tsc', '-p', path.join(ROOT, 'jsconfig.json'), '--typeRoots', path.join(typesDir, 'node_modules', '@types')], { cwd: ROOT });
    });
  }

  step(e2e ? '3. Full test suite (including headless browser E2E)' : '3. Essential unit & integration test suite', () => {
    const testDir = path.join(ROOT, 'test');
    const files = fs.readdirSync(testDir)
      .filter(f => f.endsWith('.test.js') && (e2e || !E2E_SUITES.has(f)))
      .sort()
      .map(f => path.join(testDir, f));
    console.log('  Running ' + files.length + ' test file(s)');
    runOrThrow(process.execPath, ['--test', ...files], { cwd: ROOT, env: childEnv });
  });

  step('4. Entomatica Add-on v2 package build & SHA-256 verification', () => {
    const pack = require('./pack-addon.js');
    const { out, entries, sha256, bytes } = pack.build({ allowUntracked });
    console.log('  Built ' + (out ? path.basename(out) : 'archive') + ' (' + entries.length + ' entries, ' + bytes + ' bytes)');
    console.log('  SHA-256: ' + sha256);
  });

  console.log('\nALL QUALITY GATES PASSED.');
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error('\nQUALITY GATE FAILED:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
