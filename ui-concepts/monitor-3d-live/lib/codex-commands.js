'use strict';

const fs = require('node:fs/promises');
const { LIMITS, readRange } = require('./thinking.js');

const TOOL = /^t:codex:([A-Za-z0-9_-]{1,128}):Bash$/;
const CALL = /^[A-Za-z0-9_.:-]{1,80}$/;
const MAX_CALLS = 114;   // the model keeps 64 open calls and 50 recent completions
const MAX_COMMAND = 4000;
const secretArgument = /(?:\b[\w-]*(?:password|token|secret|api[_-]?key)\s*=|(?:^|\s)--?[\w-]*(?:password|token|secret|api[_-]?key)\s+|\bauthorization:\s*(?:basic|bearer)\s+|:\/\/[^\s/@]+:[^\s/@]+@|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;

function commandRequest(message) {
  const target = typeof message.target === 'string' && TOOL.exec(message.target);
  if (!target || !Number.isSafeInteger(message.request) || !Array.isArray(message.calls) ||
      !message.calls.length || message.calls.length > MAX_CALLS ||
      !message.calls.every(id => typeof id === 'string' && CALL.test(id))) return null;
  return { session: target[1], request: message.request, calls: message.calls };
}

function commandText(command) {
  if (Array.isArray(command) && command.length && command.every(arg => typeof arg === 'string')) {
    const [file, flag, source] = command;
    const shell = file.split(/[\\/]/).pop();
    const wrapped = command.length === 3 && (
      (/^(?:powershell|pwsh)(?:\.exe)?$/i.test(shell) && /^(?:-command|-c)$/i.test(flag)) ||
      (/^(?:bash|sh|zsh|dash|fish|ksh)(?:\.exe)?$/i.test(shell) && /^(?:-[a-z]*c[a-z]*|--command)$/i.test(flag)) ||
      (/^cmd(?:\.exe)?$/i.test(shell) && /^\/c$/i.test(flag))
    );
    command = wrapped ? source : command.map(arg => !arg || /[\s"']/u.test(arg) ? JSON.stringify(arg) : arg).join(' ');
  }
  if (typeof command !== 'string' || !command.trim()) return '';
  if (secretArgument.test(command)) return '';
  return command.length > MAX_COMMAND ? command.slice(0, MAX_COMMAND - 1) + '…' : command;
}

/** Read only the requested native execution IDs from the selected session's recent local record. */
async function readCommands(file, session, calls) {
  const found = [];
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return found;
    const start = Math.max(0, stat.size - LIMITS.lookback);
    const from = Math.max(0, start - 1);
    const lines = (await readRange(file, from, stat.size - from)).toString('utf8').split('\n');
    if (start) lines.shift();
    const wanted = new Set(calls);
    for (let i = lines.length - 1; i >= 0 && wanted.size; i--) {
      if (!lines[i].includes('"CommandExecution"')) continue;
      let row;
      try { row = JSON.parse(lines[i]); } catch { continue; }
      const event = row?.payload, item = event?.item;
      if (row?.type !== 'event_msg' || event?.thread_id !== session ||
          !['item_started', 'item_completed'].includes(event.type) ||
          item?.type !== 'CommandExecution' || !wanted.delete(item.id)) continue;
      const command = commandText(item.command);
      if (command) found.push([item.id, command]);
    }
  } catch { /* a missing or unreadable record has no display text */ }
  return found;
}

module.exports = { commandRequest, readCommands };
