// @ts-check
'use strict';
const { spawn } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const C = require('../contract.js');

const MAX_THREADS = 64, MAX_LINE = 512 * 1024;

function proxyWire(child, receive, close, ready, isClosed, writeRaw) {
  const key = randomBytes(16).toString('base64');
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  let buffer = Buffer.alloc(0), opened = false, parts = [], bytes = 0;
  const frame = (data, opcode) => {
    if (isClosed()) return;
    const size = data.length, header = Buffer.alloc(size < 126 ? 6 : 8), mask = randomBytes(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | (size < 126 ? size : 126);
    if (size >= 126) header.writeUInt16BE(size, 2);
    mask.copy(header, header.length - 4);
    for (let i = 0; i < size; i++) data[i] ^= mask[i % 4];
    writeRaw(Buffer.concat([header, data]));
  };
  child.stdout.on('data', chunk => {
    if (isClosed()) return;
    buffer = Buffer.concat([buffer, chunk]);
    if (!opened) {
      const cut = buffer.indexOf('\r\n\r\n');
      if (cut === -1) { if (buffer.length > 8192) close(); return; }
      if (cut > 8192) return close();
      const headers = buffer.subarray(0, cut).toString('ascii').split('\r\n');
      if (!/^HTTP\/1\.1 101\b/.test(headers[0]) || !headers.some(l => l.replace(/^Sec-WebSocket-Accept:\s*/i, '') === accept)) return close();
      buffer = buffer.subarray(cut + 4);
      opened = true;
      ready(true);
    }
    while (buffer.length >= 2) {
      const opcode = buffer[0] & 0x0f, final = (buffer[0] & 0x80) !== 0;
      let size = buffer[1] & 0x7f, header = 2;
      if (buffer[0] & 0x70 || buffer[1] & 0x80) return close();
      if (size === 126 || size === 127) {
        header = size === 126 ? 4 : 10;
        if (buffer.length < header) return;
        if (header === 10 && buffer.readUInt32BE(2) !== 0) return close();
        size = header === 4 ? buffer.readUInt16BE(2) : buffer.readUInt32BE(6);
      }
      if (size > MAX_LINE || (opcode >= 8 && (!final || size > 125))) return close();
      if (buffer.length < header + size) return;
      const data = buffer.subarray(header, header + size);
      buffer = buffer.subarray(header + size);
      if (opcode === 8) return close();
      if (opcode === 9) { frame(Buffer.from(data), 10); continue; }
      if (opcode === 10) continue;
      if ((opcode !== 1 && opcode !== 0) || (opcode === 0) !== (parts.length > 0)) return close();
      if ((bytes += size) > MAX_LINE) return close();
      parts.push(data);
      if (final) { receive(Buffer.concat(parts, bytes).toString('utf8')); parts = []; bytes = 0; }
    }
  });
  writeRaw(`GET / HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\n\r\n`);
  return message => frame(Buffer.from(message), 1);
}

async function appServer(args, { executable = 'codex', env = process.env } = {}, run) {
  const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable);
  if (isBatch && /["%&|<>^!\r\n\0]/.test(executable)) return null;
  const child = isBatch
    ? spawn(env.ComSpec || process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '""' + executable + '" ' + args.join(' ') + '"'],
      { env, windowsHide: true, windowsVerbatimArguments: true, stdio: ['pipe', 'pipe', 'ignore'] })
    : spawn(executable, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = new Promise(resolve => child.once('close', resolve)), pending = new Map();
  let id = 0, closed = false, /** @type {ReturnType<typeof setTimeout> | null} */ killTimer = null, /** @type {(v: boolean) => void} */ ready;
  const connected = new Promise(resolve => { ready = resolve; });
  const close = () => {
    if (closed) return;
    closed = true; ready(false);
    for (const resolve of pending.values()) resolve(null);
    pending.clear();
    try { child.kill(); } catch {}
    if (child.exitCode === null && !child.killed) {
      killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 500);
      killTimer.unref?.();
    }
    child.stdin?.destroy(); child.stdout?.destroy();
  };
  const writeRaw = data => { if (!closed) try { child.stdin.write(data); } catch { close(); } };
  const timer = setTimeout(close, 5000);
  child.once('error', close); child.once('exit', close); child.stdin.on('error', close); child.stdout.on('error', close);
  const receive = line => {
    let reply;
    try { reply = JSON.parse(line); } catch { return; }
    const resolve = pending.get(reply?.id);
    if (resolve) { pending.delete(reply.id); resolve(reply.result ?? null); }
  };
  let write;
  if (args.includes('proxy')) write = proxyWire(child, receive, close, ready, () => closed, writeRaw);
  else {
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    child.stdout.on('data', chunk => {
      if (closed) return;
      buffer += decoder.write(chunk);
      for (let i; (i = buffer.indexOf('\n')) !== -1;) {
        if (i > MAX_LINE) return close();
        receive(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
      }
      if (buffer.length > MAX_LINE) close();
    });
    write = msg => writeRaw(msg + '\n');
    ready(true);
  }
  const send = msg => write(JSON.stringify(msg));
  const request = (method, params) => new Promise(resolve => { if (closed) return resolve(null); pending.set(++id, resolve); send({ id, method, params }); });
  try {
    if (!await connected) return null;
    if (!await request('initialize', { clientInfo: { name: 'wyarden-monitor', version: '1' }, capabilities: { experimentalApi: true } }) || closed) return null;
    send({ method: 'initialized' });
    return await run(request);
  } finally {
    clearTimeout(timer);
    close();
    let waitTimer;
    await Promise.race([exited, new Promise(resolve => { waitTimer = setTimeout(resolve, 1000); waitTimer.unref?.(); })]);
    clearTimeout(waitTimer);
    if (killTimer) clearTimeout(killTimer);
  }
}

/** @param {string} dir @param {{ executable?: string, env?: NodeJS.ProcessEnv }} [options] */
const inspectCodexHooks = (dir, { executable, env = process.env } = {}) =>
  appServer(['app-server'], { executable, env: { ...env, CODEX_HOME: dir } }, req => req('hooks/list', {}));

/** @param {{ executable?: string, env?: NodeJS.ProcessEnv, run?: typeof appServer, retainOnFailure?: boolean }} [options] */
async function liveCodexSessions({ executable, env = process.env, run = appServer, retainOnFailure = false } = {}) {
  const rows = await run(['app-server', 'proxy'], { executable, env }, async request => {
    const list = await request('thread/loaded/list', { limit: MAX_THREADS });
    if (!Array.isArray(list?.data)) return null;
    const ids = [...new Set(list.data.filter(C.isSessionId))].slice(0, MAX_THREADS);
    const threads = await Promise.all(ids.map(threadId => request('thread/read', { threadId, includeTurns: false })));
    if (retainOnFailure && threads.some(r => !r)) return null;
    return threads.flatMap((reply, i) => {
      const t = reply?.thread;
      if (t?.id !== ids[i] || !C.cleanAbs(t.cwd)) return [];
      const st = t.status?.type;
      if (st !== 'idle' && st !== 'active') return [];
      const flags = st === 'active' && Array.isArray(t.status.activeFlags) ? t.status.activeFlags : [];
      const perm = flags.includes('waitingOnApproval'), q = flags.includes('waitingOnUserInput');
      const title = typeof t.name === 'string' ? C.cleanText(t.name, 80) : '';
      return [{ agent: 'codex', session: t.id, cwd: t.cwd, ...(title && { title }),
        status: perm || q ? 'waiting' : st === 'active' ? 'busy' : 'idle', ...(perm && { waitingFor: 'permission' }) }];
    });
  });
  return rows ?? (retainOnFailure ? null : []);
}

module.exports = { inspectCodexHooks, liveCodexSessions };
