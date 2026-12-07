// A process and its ancestors: the pure walk, the three systems' readers, and runs against real
// processes. Every pid, start time, process name and path below is invented, except in the "real"
// tests, which start Node processes and files of their own and end them.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');

const { ancestors, walk, MAX_DEPTH, parseWindows, parseStat, readLinux, powershellCall, parsePs, parseLsof, psCall, lsofCall } = require('../lib/procs.js');

/** A table from [pid, parent, start?] rows. */
const table = rows => new Map(rows.map(([pid, parent, start]) => [pid, start === undefined ? { parent } : { parent, start }]));
/** A straight line of `n` processes: 1000 is the youngest, each parent is 1 higher and started earlier. */
const line = n => table(Array.from({ length: n }, (_, i) => [1000 + i, i === n - 1 ? 0 : 1001 + i, 5000 - i]));

/* ---------- walk ---------- */

test('walk: a plain chain, nearest first, ending where the parent is 0', () => {
  const t = table([[40, 30], [30, 20], [20, 10], [10, 0]]);
  assert.deepEqual(walk(40, t), [40, 30, 20, 10]);
  assert.deepEqual(walk(20, t), [20, 10]);
  assert.deepEqual(walk(10, t), [10]);
});

test('walk: at most MAX_DEPTH long, or the depth it is given when that is 1 to MAX_DEPTH', () => {
  assert.equal(MAX_DEPTH, 16);
  const t = line(30);
  assert.equal(walk(1000, t).length, MAX_DEPTH);
  assert.deepEqual(walk(1000, t), Array.from({ length: 16 }, (_, i) => 1000 + i));
  assert.deepEqual(walk(1000, t, 3), [1000, 1001, 1002]);
  assert.deepEqual(walk(1000, t, 1), [1000]);
  assert.equal(walk(1000, t, MAX_DEPTH).length, MAX_DEPTH);
  // Anything else, a larger whole number too, is MAX_DEPTH: no chain is ever longer.
  for (const depth of [0, -1, 1.5, '3', 17, 1000, NaN, Infinity, null, 3n]) {
    assert.equal(walk(1000, t, depth).length, MAX_DEPTH, 'depth ' + String(depth));
  }
  assert.equal(walk(1000, line(5)).length, 5, 'a shorter line is not padded');
  assert.equal(walk(1000, line(5), 1000).length, 5);
});

test('walk throws only what its table throws; ancestors catches it', async () => {
  const hostile = new Map([[40, { parent: 30 }], [30, { parent: 0 }]]);
  hostile.get = () => { throw new Error('invented failure'); };
  const poisoned = new Map([[40, { get parent() { throw new Error('invented failure'); } }]]);
  for (const t of [hostile, poisoned]) {
    assert.throws(() => walk(40, t), /invented failure/);
    assert.deepEqual(await ancestors(40, { platform: 'linux', readTable: () => t }), { chain: [40], known: false });
  }
  // Odd but harmless tables and rows do not make it throw.
  for (const t of [null, undefined, 7, 'x', {}, [], new Map([[40, null]]), new Map([[40, 7]]), new Map([[40, { parent: {} }]])]) {
    assert.deepEqual(walk(40, t), [40]);
  }
});

test('walk: a cycle ends the chain before a pid repeats', () => {
  assert.deepEqual(walk(1, table([[1, 2], [2, 3], [3, 1]])), [1, 2, 3]);
  assert.deepEqual(walk(5, table([[5, 5]])), [5]);
  assert.deepEqual(walk(7, table([[7, 8], [8, 9], [9, 8]])), [7, 8, 9]);
});

test('walk: a parent that is not in the table is not taken', () => {
  assert.deepEqual(walk(40, table([[40, 30]])), [40]);
  assert.deepEqual(walk(40, table([[40, 30], [30, 20]])), [40, 30]);
  assert.deepEqual(walk(99, table([[40, 30]])), [99], 'a pid that is not in the table is the whole chain');
});

test('walk: a parent that started after its child is a stranger with a reused pid, and is refused', () => {
  // 50 started at 200; the process now holding pid 60 started at 300, so it cannot be 50's parent.
  assert.deepEqual(walk(50, table([[50, 60, 200], [60, 70, 300], [70, 0, 100]])), [50]);
  // Above a good link, the same rule holds: 60 is a real parent of 50, 70 is a stranger to 60.
  assert.deepEqual(walk(50, table([[50, 60, 200], [60, 70, 150], [70, 0, 180]])), [50, 60]);
});

test('walk: a parent that started at the same time, earlier, or at an unknown time is taken', () => {
  assert.deepEqual(walk(50, table([[50, 60, 200], [60, 0, 200]])), [50, 60], 'equal');
  assert.deepEqual(walk(50, table([[50, 60, 200], [60, 0, 199]])), [50, 60], 'earlier');
  assert.deepEqual(walk(50, table([[50, 60, 200], [60, 0]])), [50, 60], 'parent unknown');
  assert.deepEqual(walk(50, table([[50, 60], [60, 0, 900]])), [50, 60], 'child unknown');
  assert.deepEqual(walk(50, table([[50, 60, 0], [60, 0, 900]])), [50, 60], 'a start of 0 is unknown');
  for (const bad of ['12a', '', 1.5, -3, NaN, Infinity, -1n, null, {}, [300], true]) {
    assert.deepEqual(walk(50, table([[50, 60, 200], [60, 0, bad]])), [50, 60], 'not a start time: ' + String(bad));
  }
});

test('walk: start times as bigint, number and string compare as whole numbers, even past 2^53', () => {
  for (const [p, c] of [[300n, 200n], [300, 200], ['300', '200'], ['300', 200n], [300n, '200'], [300, '200']]) {
    assert.deepEqual(walk(50, table([[50, 60, c], [60, 0, p]])), [50], typeof p + ' after ' + typeof c);
    assert.deepEqual(walk(50, table([[50, 60, p], [60, 0, c]])), [50, 60], typeof c + ' before ' + typeof p);
  }
  // Two FILETIMEs 100 ns apart. As Numbers they are the same value, so only an exact compare refuses this.
  const child = '133100000000000320', later = '133100000000000321';
  assert.equal(Number(child), Number(later));
  assert.deepEqual(walk(50, table([[50, 60, child], [60, 0, later]])), [50]);
  assert.deepEqual(walk(50, table([[50, 60, BigInt(child)], [60, 0, later]])), [50]);
});

test('walk: a pid or a parent that is not a positive whole number', () => {
  const t = table([[40, 30], [30, 0]]);
  for (const bad of [0, -1, 1.5, '40', NaN, null, undefined, 2 ** 53]) assert.deepEqual(walk(bad, t), [], String(bad));
  // The odd parent has a row of its own, so only the "positive whole number" rule can refuse it.
  for (const parent of [0, -1, 1.5, '30', null, undefined, 2 ** 53]) {
    assert.deepEqual(walk(40, new Map([[40, { parent }], [parent, { parent: 0 }]])), [40], 'parent ' + String(parent));
  }
  assert.deepEqual(walk(40, null), [40]);
  assert.deepEqual(walk(40, [[40, { parent: 30 }]]), [40], 'an array is not a table');
  assert.deepEqual(walk(40, new Map([[40, 30], [30, { parent: 0 }]])), [40], 'a row that is not an object');
});

/* ---------- ancestors, with injected tables ---------- */

test('ancestors: a pid that is not a positive whole number gives an empty chain and known false', async () => {
  let reads = 0;
  const readTable = () => { reads++; return table([[1, 0]]); };
  for (const bad of [0, -1, 1.5, '12', NaN, undefined, null, 2 ** 53, 12n]) {
    assert.deepEqual(await ancestors(bad, { platform: 'win32', readTable }), { chain: [], known: false }, String(bad));
  }
  assert.equal(reads, 0, 'nothing is read for a bad pid');
});

test('ancestors: a system that is not Windows, Linux or macOS is not known, and nothing is read', async () => {
  let reads = 0;
  const readTable = () => { reads++; return table([[40, 30], [30, 0]]); };
  for (const platform of ['freebsd', 'aix', '', 'Win32', 'Darwin']) {
    assert.deepEqual(await ancestors(40, { platform, readTable }), { chain: [40], known: false }, platform);
  }
  assert.equal(reads, 0);
});

test('ancestors: a reader that throws, rejects, or gives no table, or an empty one, is not known', async () => {
  const readers = {
    throws: () => { throw new Error('invented failure'); },
    rejects: async () => { throw new Error('invented failure'); },
    'gives null': () => null,
    'gives an empty Map': () => new Map(),
    'gives a plain object': () => ({ get: () => ({ parent: 0 }) }),
    'gives an array': () => [[40, { parent: 30 }]]
  };
  for (const platform of ['win32', 'linux', 'darwin']) {
    for (const [name, readTable] of Object.entries(readers)) {
      assert.deepEqual(await ancestors(40, { platform, readTable }), { chain: [40], known: false }, platform + ': ' + name);
    }
  }
});

test('ancestors: never rejects, whatever its table does', async () => {
  const throwing = new Map([[40, { parent: 30 }]]);
  throwing.get = () => { throw new Error('invented failure'); };
  const poisoned = new Map([[40, { get parent() { throw new Error('invented failure'); } }]]);
  const cases = [
    [40, { platform: 'win32', readTable: () => throwing }],
    [40, { platform: 'linux', readTable: () => poisoned }],
    [40, { platform: 'win32', readTable: () => Promise.reject(new Error('invented')) }]
  ];
  for (const [pid, options] of cases) assert.deepEqual(await ancestors(pid, options), { chain: [40], known: false });
});

test('ancestors on Windows: the chain, and the start of the pid itself as a FILETIME string', async () => {
  const t = table([[40, 30, '133100000000000300'], [30, 20, '133100000000000200'], [20, 0, '133000000000000100']]);
  assert.deepEqual(await ancestors(40, { platform: 'win32', readTable: () => t }),
    { chain: [40, 30, 20], known: true, start: '133100000000000300', unit: 'filetime' });
  assert.deepEqual(await ancestors(30, { platform: 'win32', readTable: async () => t }),
    { chain: [30, 20], known: true, start: '133100000000000200', unit: 'filetime' });
  // A stranger that took the parent's pid after the child started.
  assert.deepEqual(await ancestors(40, { platform: 'win32', readTable: () => table([[40, 30, '200'], [30, 0, '300']]) }),
    { chain: [40], known: true, start: '200', unit: 'filetime' });
});

test('ancestors on Linux: the chain, and the start of the pid itself in clock ticks', async () => {
  const t = table([[40, 30, '700'], [30, 1, '600'], [1, 0, '5']]);
  assert.deepEqual(await ancestors(40, { platform: 'linux', readTable: () => t }), { chain: [40, 30, 1], known: true, start: '700', unit: 'ticks' });
  assert.deepEqual(await ancestors(30, { platform: 'linux', readTable: () => t }), { chain: [30, 1], known: true, start: '600', unit: 'ticks' });
  assert.deepEqual(await ancestors(40, { platform: 'linux', readTable: () => table([[40, 30, '700'], [30, 1, '900']]) }),
    { chain: [40], known: true, start: '700', unit: 'ticks' });
});

test('ancestors: start and unit are there together or not at all; a missing process still is known', async () => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    // No start for the pid (none, 0, not digits), or the pid not in the list: both keys are left out, and known stays true.
    for (const start of [undefined, 0, '0', 'x1', 1.5]) {
      const r = await ancestors(40, { platform, readTable: () => table([[40, 30, start], [30, 0, '100']]) });
      assert.deepEqual(r, { chain: [40, 30], known: true }, platform + ' start ' + String(start));
      assert.equal('start' in r || 'unit' in r, false);
    }
    assert.deepEqual(await ancestors(99, { platform, readTable: () => table([[40, 30, '100']]) }), { chain: [99], known: true }, platform + ': not in the list');
    // Not known at all: neither key.
    assert.deepEqual(await ancestors(40, { platform, readTable: () => new Map() }), { chain: [40], known: false });
  }
});

/* ---------- Windows: the PowerShell call and its output ---------- */

test('Windows output: three numbers per line; other lines are skipped; CRLF; an empty output', () => {
  const out = '0 0 0\r\n11 0 133000000000000010\r\n' +
    '7101 11 133000000000000500\r\n' +
    '  7202 7201 133100000000000100  \r\n' +
    '7303 7202 133100000000000200\n' +
    '\r\n' +
    '7 8\r\n' +              // two numbers
    '7 8 9 10\r\n' +         // four
    '7 x 9\r\n' +            // not a number
    '-7 8 9\r\n' +           // a sign
    '7 8 1.5\r\n' +          // a fraction
    'Get-CimInstance : invented error\r\n' +
    '#< CLIXML\r\n';
  const t = parseWindows(out);
  assert.deepEqual([...t.entries()], [
    [0, { parent: 0 }],
    [11, { parent: 0, start: '133000000000000010' }],
    [7101, { parent: 11, start: '133000000000000500' }],
    [7202, { parent: 7201, start: '133100000000000100' }],
    [7303, { parent: 7202, start: '133100000000000200' }]
  ]);
  for (const empty of ['', '\r\n', '\r\n\r\n', 'nothing here', null, undefined]) assert.equal(parseWindows(empty).size, 0, JSON.stringify(empty));
});

test('Windows output into ancestors: CRLF lines give a chain; an empty output is not known', async () => {
  const out = '7303 7202 133100000000000200\r\n7202 11 133100000000000100\r\n11 0 133000000000000010\r\n';
  assert.deepEqual(await ancestors(7303, { platform: 'win32', readTable: () => parseWindows(out) }),
    { chain: [7303, 7202, 11], known: true, start: '133100000000000200', unit: 'filetime' });
  for (const empty of ['', '\r\n', 'not three numbers\r\n']) {
    assert.deepEqual(await ancestors(7303, { platform: 'win32', readTable: () => parseWindows(empty) }), { chain: [7303], known: false });
  }
});

test('Windows: PowerShell by its full path in the system folder, a constant encoded command, no shell', () => {
  const tail = '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  assert.equal(powershellCall({ SystemRoot: 'D:\\WinInvented' }).file, 'D:\\WinInvented' + tail);
  assert.equal(powershellCall({}).file, 'C:\\Windows' + tail);
  for (const bad of ['', 'Windows', '.\\here', '\\\\server\\share', null]) assert.equal(powershellCall({ SystemRoot: bad }).file, 'C:\\Windows' + tail, String(bad));
  const call = powershellCall({ SystemRoot: 'C:\\Windows' });
  assert.deepEqual(call.args.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand']);
  assert.equal(call.args.length, 5);
  const command = Buffer.from(call.args[4], 'base64').toString('utf16le');
  assert.match(command, /Get-CimInstance -ClassName Win32_Process /);
  assert.match(command, /\$_\.CreationDate\.ToFileTimeUtc\(\)/);
  assert.match(command, /"\$\(\$_\.ProcessId\) \$\(\$_\.ParentProcessId\) \$t"/);
  assert.deepEqual(powershellCall({ SystemRoot: 'D:\\WinInvented' }).args, call.args, 'the command does not depend on anything');
  assert.deepEqual(call.options, { shell: false, windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' });
});

/* ---------- Linux: /proc/<pid>/stat ---------- */

/** A stat line: 52 fields, each numbered field holding its own number so a wrong index shows. */
const statLine = (pid, name, parent, start) => {
  const fields = Array.from({ length: 52 }, (_, i) => String(i + 1));
  fields[0] = String(pid); fields[1] = '(' + name + ')'; fields[2] = 'S'; fields[3] = String(parent); fields[21] = String(start);
  return fields.join(' ') + '\n';
};

test('Linux stat: the parent and start are counted after the last ")", so a name with ") " and spaces is safe', () => {
  assert.deepEqual(parseStat(statLine(4242, 'invented', 4241, 987654)), { pid: 4242, parent: 4241, start: '987654' });
  assert.deepEqual(parseStat(statLine(4242, 'a) (b c) 9 9', 4241, 987654)), { pid: 4242, parent: 4241, start: '987654' });
  assert.deepEqual(parseStat(statLine(1, 'init', 0, 0)), { pid: 1, parent: 0, start: '0' });
  assert.deepEqual(parseStat('77 (short) S 76 77 77'), { pid: 77, parent: 76 }, 'too few fields: no start');
  for (const bad of ['', 'garbage', '77 short S 76', '77 (x) S x 77', '(x) S 76', null, 77]) assert.equal(parseStat(bad), null, String(bad));
});

test('Linux reader: one file per step, this process\'s own row, null with no /proc', async () => {
  const files = {
    '/proc/self/stat': statLine(900, 'invented-self', 1, 300),
    '/proc/900/stat': statLine(900, 'invented-self', 1, 300),
    '/proc/1/stat': statLine(1, 'init', 0, 1),
    '/proc/40/stat': statLine(40, 'invented-session', 30, 700),
    '/proc/30/stat': statLine(30, 'invented-shell', 900, 600)
  };
  const asked = [];
  const read = file => { asked.push(file); return Object.prototype.hasOwnProperty.call(files, file) ? files[file] : null; };
  const t = readLinux(40, read);
  assert.deepEqual(asked, ['/proc/self/stat', '/proc/40/stat', '/proc/30/stat', '/proc/1/stat'], 'self is read once, as /proc/self');
  assert.deepEqual(walk(40, t), [40, 30, 900, 1]);
  // The start is field 22 of the pid's own file (700), not its parent's or this process's.
  assert.deepEqual(await ancestors(40, { platform: 'linux', readTable: p => readLinux(p, read) }),
    { chain: [40, 30, 900, 1], known: true, start: '700', unit: 'ticks' });
  // A pid whose own stat file cannot be read (it has ended): /proc is there, so the answer is
  // known, the chain is the pid alone, and there is no start.
  assert.deepEqual(await ancestors(55, { platform: 'linux', readTable: p => readLinux(p, read) }), { chain: [55], known: true });
  // No /proc at all.
  assert.equal(readLinux(40, () => null), null);
  assert.deepEqual(await ancestors(40, { platform: 'linux', readTable: p => readLinux(p, () => null) }), { chain: [40], known: false });
  // A long line of processes is read at most MAX_DEPTH files deep (plus /proc/self).
  const deep = []; const deepRead = file => { deep.push(file); if (file === '/proc/self/stat') return statLine(9, 'invented-self', 1, 1); const p = Number(file.split('/')[2]); return statLine(p, 'x', p + 1, 1000 - p); };
  assert.equal(walk(100, readLinux(100, deepRead)).length, MAX_DEPTH);
  assert.equal(deep.length, MAX_DEPTH + 1);
});

/* ---------- macOS: ps and lsof ---------- */

/** A line as macOS's ps writes it: pid and ppid right-aligned in 5, lstart left-aligned in 28, then the program. */
const psLine = (pid, parent, lstart, comm) => String(pid).padStart(5) + ' ' + String(parent).padStart(5) + ' ' + lstart.padEnd(28) + ' ' + comm;
const DEC1 = 'Tue Dec  1 09:10:03 2026', DEC1_MS = '1796116203000';
const ID = '01a2292e-b744-7680-b5c4-1c1be3c3aef8', TWO = '32cdd33e-a0df-4f8e-b9f8-440ef2831bf4', TAIL = 'b744-7680-b5c4-1c1be3c3aef8';
const PS = [
  psLine(0, 0, 'Sun Nov 29 08:00:01 2026', 'kernel_task'),
  psLine(1, 0, 'Sun Nov 29 08:00:01 2026', '/sbin/launchd'),
  psLine(612, 1, 'Sun Nov 29 08:05:12 2026', '/Applications/Visual Studio Code.app/Contents/MacOS/Electron'),
  psLine(640, 612, 'Sun Nov 29 08:05:14 2026', '/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)'),
  psLine(650, 1, 'Mon Nov 30 18:44:20 2026', '/Applications/Codex Desktop.app/Contents/Resources/codex'),
  psLine(701, 640, DEC1, '/bin/zsh'),                                     // the same second as its child: still its parent
  psLine(702, 701, DEC1, '/Users/example/.local/bin/codex'),
  psLine(720, 701, DEC1, '/usr/bin/tail'),
  psLine(730, 701, 'Tue Dec  1 09:12:40 2026', '/Users/example/.grok/bin/grok-1.0.92-darwin-arm64'),
  psLine(740, 612, 'Tue Dec  1 09:20:00 2026', 'agy'),
  psLine(741, 612, 'Tue Dec  1 09:21:00 2026', '/Users/example/.local/bin/agy'),
  psLine(750, 1, 'Tue Dec  1 09:30:00 2026', '(agy)'),                    // arguments not readable: ps shows the name
  psLine(760, 1, 'Tue Dec  1 09:30:00 2026', '/Users/example/.codex/tmp/node'),
  psLine(761, 1, 'Tue Dec  1 09:30:00 2026', '/usr/local/bin/agyx'),
  psLine(800, 900, 'Tue Dec  1 10:00:00 2026', '/bin/sleep'),             // its parent's pid is now a later process's
  psLine(900, 1, 'Tue Dec  1 11:00:00 2026', '/usr/bin/login'),
  '  PID  PPID STARTED                      COMM',                        // a header
  'garbage',
  '  703   702',
  '  704   702 ' + DEC1.padEnd(28),                                       // no program
  '    x   702 ' + DEC1.padEnd(28) + ' /bin/x',                           // not a pid
  '  705   702 mar. déc.  1 09:10:03 2026 /bin/x',                        // another language's date
  psLine(706, 702, 'Mon Feb 31 09:10:03 2026', '/bin/sleep'),             // no such day: no start
  psLine(707, 702, 'Tue Foo  1 09:10:03 2026', '/bin/sleep'),             // no such month
  psLine(708, 702, 'Tue Dec  1 25:10:03 2026', '/bin/sleep'),             // no such hour
  psLine(709, 702, DEC1, '/bin/sleep') + '\r',                            // CRLF
  ''
].join('\n');

test('macOS ps output: pid, parent, lstart as UTC milliseconds, and the program to the end of the line; other lines are skipped', () => {
  const t = parsePs(PS);
  assert.deepEqual([...t.keys()], [0, 1, 612, 640, 650, 701, 702, 720, 730, 740, 741, 750, 760, 761, 800, 900, 706, 707, 708, 709]);
  assert.deepEqual(t.get(702), { parent: 701, start: DEC1_MS, comm: '/Users/example/.local/bin/codex' });
  assert.deepEqual(t.get(0), { parent: 0, start: '1795939201000', comm: 'kernel_task' });
  assert.deepEqual(t.get(640), { parent: 612, start: '1795939514000',
    comm: '/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)' }, 'a path with spaces');
  for (const pid of [706, 707, 708]) assert.deepEqual(t.get(pid), { parent: 702, comm: '/bin/sleep' }, 'a date that does not exist: ' + pid);
  assert.deepEqual(t.get(709), { parent: 702, start: DEC1_MS, comm: '/bin/sleep' });
  for (const empty of ['', '\n', 'nothing here', null, undefined]) assert.equal(parsePs(empty).size, 0, JSON.stringify(empty));
});

test('macOS ps output into ancestors: the chain, a stranger refused, and the start of the pid itself in lstart-ms', async () => {
  const readTable = () => parsePs(PS);
  assert.deepEqual(await ancestors(702, { platform: 'darwin', readTable }),
    { chain: [702, 701, 640, 612, 1], known: true, start: DEC1_MS, unit: 'lstart-ms' });
  assert.deepEqual(await ancestors(800, { platform: 'darwin', readTable }), { chain: [800], known: true, start: '1796119200000', unit: 'lstart-ms' });
  assert.deepEqual(await ancestors(706, { platform: 'darwin', readTable }), { chain: [706, 702, 701, 640, 612, 1], known: true }, 'no start of its own');
  assert.deepEqual(await ancestors(99, { platform: 'darwin', readTable }), { chain: [99], known: true }, 'not in the list');
  for (const empty of ['', 'not ps output\n']) {
    assert.deepEqual(await ancestors(702, { platform: 'darwin', readTable: () => parsePs(empty) }), { chain: [702], known: false });
  }
});

test('macOS: ps and lsof by their full paths, no shell, the C locale and UTC, the Windows query\'s limits', () => {
  const env = { PATH: '/invented/bin', LC_ALL: 'fr_FR.UTF-8', TZ: 'Europe/Paris' };
  const options = { shell: false, windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: { PATH: '/invented/bin', LC_ALL: 'C', TZ: 'UTC' } };
  assert.deepEqual(psCall(env), { file: '/bin/ps', args: ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'comm='], options });
  assert.deepEqual(lsofCall([650, 702], env), { file: '/usr/sbin/lsof', args: ['-nP', '-w', '-Fpfn', '-p', '650,702'], options });
  assert.equal(env.LC_ALL, 'fr_FR.UTF-8', 'the environment it is given is not changed');
});

const ROLLOUT = '/Users/example/Library/Application Support/Codex/sessions/2026/12/01/rollout-2026-12-01T09-10-03-' + ID + '.jsonl';
const GROK = '/Users/example/.grok/sessions/%2FUsers%2Fexample%2FMy%20Projects%2Fshop/' + ID;
const AG = '/Users/example/.gemini/antigravity';
const LSOF = [
  'n/orphan before any process',
  'p702', 'fcwd', 'n/Users/example/My Projects/shop', 'ftxt', 'n/Users/example/.local/bin/codex', 'f0', 'n/dev/ttys004', 'f25', 'n' + ROLLOUT,
  'p650', 'fcwd', 'n/', 'f31', 'n' + ROLLOUT, 'f32', 'n->0x1234abcd', 'n/a second name for one descriptor',
  'p720', 'fcwd', 'n/Users/example', 'f3', 'n' + ROLLOUT,
  'p730', 'fcwd', 'n/Users/example/My Projects/shop', 'f39', 'f40', 'n/Users/example/.grok/logs/unified.jsonl',
  'f41', 'n' + GROK + '/terminal/call-1.log', 'f42', 'n' + GROK + '/events.jsonl',
  // Mapped into memory (`txt`), not open on a descriptor: not held, as on Linux.
  'p740', 'ftxt', 'n' + AG + '/conversations/' + TWO + '.db', 'f12', 'n' + AG + '/conversations/' + ID + '.db',
  'f13', 'n' + AG + '/conversations/' + ID + '.db-wal', 'f14', 'n' + AG + '/conversation_summaries.db', 'f15', 'n' + AG + '/log/cli.log',
  'p741', 'fcwd\r', 'n/Users/example/late\r', 'f8', 'n', 'f9\r', 'n' + AG + '/presence/' + TWO + '.lock\r',
  'pabc', 'f7', 'n' + AG + '/presence/' + ID + '.lock',                     // not a pid: its files are no one's
  'p0', 'f7', 'n' + AG + '/presence/' + ID + '.lock',
  'x junk',
  'p702', 'f26', 'n/Users/example/notes.txt',                               // the same process again
  ''
].join('\n');

test('macOS lsof output: grouped by process; only numbered descriptors are open files; a name keeps its spaces; other lines are skipped', () => {
  const open = parseLsof(LSOF);
  assert.deepEqual([...open.keys()], [702, 650, 720, 730, 740, 741]);
  assert.deepEqual(open.get(702), { cwd: '/Users/example/My Projects/shop', files: ['/dev/ttys004', ROLLOUT, '/Users/example/notes.txt'] });
  assert.deepEqual(open.get(650), { cwd: '/', files: [ROLLOUT, '->0x1234abcd'] });
  assert.deepEqual(open.get(730).files, ['/Users/example/.grok/logs/unified.jsonl', GROK + '/terminal/call-1.log', GROK + '/events.jsonl']);
  assert.deepEqual(open.get(740), { files: [AG + '/conversations/' + ID + '.db', AG + '/conversations/' + ID + '.db-wal', AG + '/conversation_summaries.db', AG + '/log/cli.log'] });
  assert.deepEqual(open.get(741), { cwd: '/Users/example/late', files: [AG + '/presence/' + TWO + '.lock'] }, 'CRLF');
  for (const empty of ['', '\n', 'garbage', 'n/orphan\nf3\nn/orphan', null, undefined]) assert.equal(parseLsof(empty).size, 0, JSON.stringify(empty));
});

test('heldSessions on macOS: ps names the tools\' processes, lsof their open files; the same whole-id rules as on Linux', async () => {
  const { heldSessions, holder } = require('../lib/procs.js');
  const calls = [];
  const run = call => { calls.push(call); return call.file === '/bin/ps' ? PS : LSOF; };
  const mac = { platform: 'darwin', run };
  assert.deepEqual(heldSessions(undefined, mac), [
    { agent: 'codex', session: ID, pid: 650, cwd: '/' },
    { agent: 'grok', session: ID, pid: 730, cwd: '/Users/example/My Projects/shop' },
    { agent: 'antigravity', session: ID, pid: 740, cwd: undefined },
    { agent: 'antigravity', session: TWO, pid: 741, cwd: '/Users/example/late' }
  ]);
  // lsof is asked only about the tools' processes, lowest first: not tail, node under .codex, or agyx.
  assert.deepEqual(calls.map(c => c.file), ['/bin/ps', '/usr/sbin/lsof']);
  assert.deepEqual(calls[0].args, psCall().args);
  assert.deepEqual(calls[1].args, lsofCall([650, 702, 730, 740, 741, 750]).args);
  assert.equal(holder('codex', ID, undefined, mac), 650);
  assert.equal(holder('codex', TAIL, undefined, mac), undefined, 'the end of another thread\'s id is not that thread');
  assert.equal(holder('grok', 'terminal', undefined, mac), undefined);
  assert.equal(holder('antigravity', TWO, undefined, mac), 741);
  // No tool runs: lsof is not run.
  calls.length = 0;
  assert.deepEqual(heldSessions(undefined, { platform: 'darwin', run: call => { calls.push(call); return psLine(10, 1, DEC1, '/bin/zsh'); } }), []);
  assert.equal(calls.length, 1);
  // ps or lsof gives nothing, or the runner throws: none, and no throw.
  for (const bad of [() => null, () => '', call => (call.file === '/bin/ps' ? PS : null), () => { throw new Error('invented failure'); }]) {
    assert.deepEqual(heldSessions(undefined, { platform: 'darwin', run: bad }), []);
  }
  // The hub's way (`later`): it never waits. It gets the last answer, and one look runs in the background at a time.
  {
    let asked = 0;
    const slow = call => { asked++; return new Promise(resolve => setTimeout(() => resolve(call.file === '/bin/ps' ? PS : LSOF), 20)); };
    const later = { platform: 'darwin', later: true, run: slow };
    assert.deepEqual(heldSessions(undefined, later), [], 'no answer has come back yet');
    assert.deepEqual(heldSessions(undefined, later), [], 'and a second look is not started while the first runs');
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(asked, 2, 'one ps and one lsof');
    assert.equal(heldSessions(undefined, later).length, 4, 'now the last answer');
  }
  // A folder that is given is read as /proc on every system, so ps and lsof are not run.
  calls.length = 0;
  assert.deepEqual(heldSessions(require('node:path').join(require('node:os').tmpdir(), 'wyarden-no-such-proc-7c1e'), mac), []);
  assert.equal(calls.length, 0);
});

test('macOS ps parsing: locale overrides, leap years, epoch boundary, localized dates, and 1-second PID reuse guard', async () => {
  // LC_ALL=C and TZ=UTC override LANG, LC_TIME, and local TZ without mutating the caller's env.
  const localizedEnv = { LANG: 'de_DE.UTF-8', LC_TIME: 'ja_JP.UTF-8', TZ: 'Asia/Tokyo' };
  const call = psCall(localizedEnv);
  assert.equal(call.options.env.LC_ALL, 'C');
  assert.equal(call.options.env.TZ, 'UTC');
  assert.equal(localizedEnv.LC_ALL, undefined);
  assert.equal(localizedEnv.TZ, 'Asia/Tokyo');

  const lines = [
    psLine(1, 0, 'Thu Feb 29 00:00:00 2024', '/sbin/launchd'),             // valid leap day
    psLine(10, 1, 'Sat Feb 29 00:00:00 2025', '/bin/zsh'),                 // invalid non-leap day: start omitted
    psLine(11, 1, 'Thu Jan  1 00:00:00 1970', '/bin/sh'),                  // epoch 0: start omitted
    psLine(12, 1, 'Wed Dec 31 23:59:59 1969', '/bin/sh'),                  // before epoch: start omitted
    psLine(13, 1, 'Thu Jan  0 12:00:00 2026', '/bin/sh'),                  // day 0: start omitted
    psLine(20, 1, 'Tue Dec  1 09:10:03 2026', '/bin/zsh'),                 // parent at 09:10:03
    psLine(21, 20, 'Tue Dec  1 09:10:03 2026', '/Users/example/.local/bin/codex'), // same second: valid parent
    psLine(22, 23, 'Tue Dec  1 09:10:03 2026', '/Users/example/.local/bin/agy'),   // child at 09:10:03
    psLine(23, 1, 'Tue Dec  1 09:10:04 2026', '/usr/bin/login'),           // 1 second AFTER child: reused PID
    '  30     1 Di  1 Dez 09:10:03 2026 /bin/german',                      // German localized lstart skipped
    '  31     1 火 12  1 09:10:03 2026 /bin/japanese',                     // Japanese localized lstart skipped
    '  32     1 mar. déc.  1 09:10:03 2026 /bin/french',                   // French localized lstart skipped
    '   ',
    ''
  ].join('\n');
  const parsed = parsePs(lines);
  assert.equal(parsed.get(1).start, String(Date.UTC(2024, 1, 29, 0, 0, 0)));
  for (const pid of [10, 11, 12, 13]) assert.equal(parsed.get(pid).start, undefined, 'invalid or non-positive start for ' + pid);
  for (const pid of [30, 31, 32]) assert.equal(parsed.has(pid), false, 'localized line skipped: ' + pid);

  const readTable = () => parsed;
  assert.deepEqual(await ancestors(21, { platform: 'darwin', readTable }),
    { chain: [21, 20, 1], known: true, start: DEC1_MS, unit: 'lstart-ms' }, 'same-second parent accepted');
  assert.deepEqual(await ancestors(22, { platform: 'darwin', readTable }),
    { chain: [22], known: true, start: DEC1_MS, unit: 'lstart-ms' }, '1-second-later parent refused as reused PID');
  assert.deepEqual(await ancestors(999, { platform: 'darwin', readTable }),
    { chain: [999], known: true }, 'missing process stays known without start/unit');
});

test('macOS lsof parsing & heldSessions: non-file descriptors, deleted/socket filtering, /private/var symlinks, Grok updates.jsonl, Antigravity brain files, and async error recovery', async () => {
  const { heldSessions, holder } = require('../lib/procs.js');
  const THREE = '99aa11bb-22cc-43dd-84ee-55ff66778899';
  const FOUR = '11223344-5566-4777-8888-99aabbccddee';
  const FIVE = 'abcdef01-2345-4678-9abc-def012345678';

  // parseLsof edge cases: bogus/deleted cwd, empty n followed by stray n, sockets/pipes/revoked entries.
  const trickyLsof = [
    'p100', 'fcwd', 'n(unknown)', 'f4', 'n', 'n/stray/after/empty-n', 'f5', 'n/private/tmp/ok.txt',
    'p101', 'fcwd', 'n/private/var/folders/ab/cd/T/gone (deleted)', 'f6', 'n127.0.0.1:51234->127.0.0.1:443',
    'f7', 'n(revoked)', 'f8', 'n/private/tmp/ipc.sock->0x7f8a1234',
    ''
  ].join('\n');
  const open = parseLsof(trickyLsof);
  assert.equal(open.get(100).cwd, undefined, 'non-path cwd ignored');
  assert.deepEqual(open.get(100).files, ['/private/tmp/ok.txt'], 'stray n after empty n ignored');
  assert.equal(open.get(101).cwd, undefined, 'deleted cwd ignored');
  assert.deepEqual(open.get(101).files, ['127.0.0.1:51234->127.0.0.1:443', '(revoked)', '/private/tmp/ipc.sock->0x7f8a1234']);

  // Idle session discovery on darwin with /private/var, /private/tmp, spaces, parent /sessions/ path,
  // Codex rollout, Grok updates.jsonl, Antigravity brain files (cli/desktop/ide), and Gemini CLI (ignored).
  const macPs = [
    psLine(1, 0, 'Sun Nov 29 08:00:01 2026', '/sbin/launchd'),
    psLine(501, 1, DEC1, '/Users/example/.local/bin/codex-aarch64-apple-darwin'),
    psLine(502, 1, DEC1, '/Users/example/.grok/bin/grok-1.0.92-darwin-arm64'),
    psLine(503, 1, DEC1, '/Users/example/.local/bin/agy'),
    psLine(504, 1, DEC1, '(agy)'),
    psLine(505, 1, DEC1, '/usr/local/bin/gemini'),                         // Gemini CLI holds no session file
    ''
  ].join('\n');
  const macLsof = [
    'p501', 'fcwd', 'n/private/tmp/My App',
    'f10', 'n/private/var/folders/ab/cd/T/home/.codex/sessions/2026/12/01/rollout-2026-12-01T09-10-03-' + ID + '.jsonl',
    'f11', 'n/private/var/folders/ab/cd/T/home/.codex/sessions/2026/12/01/rollout-2026-12-01T09-10-03-' + TWO + '.jsonl (deleted)',
    'p502', 'fcwd', 'n/private/var/folders/ab/cd/T/workspace',
    // Parent path itself contains `/sessions/`; lastIndexOf picks the real Grok sessions dir.
    'f20', 'n/private/var/folders/ab/cd/T/sessions/home/.grok/sessions/%2Fprivate%2Fvar%2Ffolders%2Fab%2Fcd%2FT%2Fworkspace/' + TWO + '/updates.jsonl',
    // Deleted file and connected UNIX socket inside a Grok session dir must not match.
    'f21', 'n/private/var/folders/ab/cd/T/.grok/sessions/proj/' + THREE + '/updates.jsonl (deleted)',
    'f22', 'n/private/var/folders/ab/cd/T/.grok/sessions/proj/' + FOUR + '/ipc.sock->0xdeadbeef',
    'f23', 'n->/private/var/folders/ab/cd/T/.grok/sessions/proj/' + FIVE + '/updates.jsonl',
    'p503', 'fcwd', 'n/private/var/folders/ab/cd/T/My Project',
    'f30', 'n/private/var/folders/ab/cd/T/home/.gemini/antigravity/brain/' + THREE + '/.system_generated/logs/transcript_full.jsonl',
    'f31', 'n/Users/example/my-project/brain/' + FOUR + '/notes.md',       // ordinary repo /brain/ is not Antigravity
    'p504', 'fcwd', 'n/private/tmp/cli-work',
    'f32', 'n/private/var/folders/ab/cd/T/home/.gemini/antigravity-cli/brain/' + FOUR + '/transcript.jsonl',
    'f33', 'n/private/var/folders/ab/cd/T/home/.gemini/antigravity-ide/brain/' + FIVE + '/task.md',
    ''
  ].join('\n');

  const macCalls = [];
  const run = call => { macCalls.push(call); return call.file === '/bin/ps' ? macPs : macLsof; };
  const found = heldSessions(undefined, { platform: 'darwin', run });
  assert.deepEqual(macCalls.map(c => c.file), ['/bin/ps', '/usr/sbin/lsof']);
  assert.deepEqual(macCalls[1].args, lsofCall([501, 502, 503, 504]).args, 'gemini is not queried by lsof');
  assert.deepEqual(found, [
    { agent: 'codex', session: ID, pid: 501, cwd: '/private/tmp/My App' },
    { agent: 'grok', session: TWO, pid: 502, cwd: '/private/var/folders/ab/cd/T/workspace' },
    { agent: 'antigravity', session: THREE, pid: 503, cwd: '/private/var/folders/ab/cd/T/My Project' },
    { agent: 'antigravity', session: FOUR, pid: 504, cwd: '/private/tmp/cli-work' },
    { agent: 'antigravity', session: FIVE, pid: 504, cwd: '/private/tmp/cli-work' }
  ]);
  assert.equal(holder('codex', ID, undefined, { platform: 'darwin', run }), 501);
  assert.equal(holder('codex', TWO, undefined, { platform: 'darwin', run }), undefined, 'deleted rollout ignored');
  assert.equal(holder('grok', TWO, undefined, { platform: 'darwin', run }), 502);
  assert.equal(holder('grok', THREE, undefined, { platform: 'darwin', run }), undefined, 'deleted grok file ignored');
  assert.equal(holder('grok', FOUR, undefined, { platform: 'darwin', run }), undefined, 'unix socket ignored');
  assert.equal(holder('grok', FIVE, undefined, { platform: 'darwin', run }), undefined, 'arrow-prefixed entry ignored');
  assert.equal(holder('antigravity', THREE, undefined, { platform: 'darwin', run }), 503);
  assert.equal(holder('antigravity', FOUR, undefined, { platform: 'darwin', run }), 504);
  assert.equal(holder('antigravity', FIVE, undefined, { platform: 'darwin', run }), 504);
  assert.equal(holder('gemini', ID, undefined, { platform: 'darwin', run }), undefined);

  // Missing lsof / non-zero exit with empty output returns [] without throwing.
  assert.deepEqual(heldSessions(undefined, { platform: 'darwin', run: c => (c.file === '/bin/ps' ? macPs : '') }), []);
  assert.deepEqual(heldSessions(undefined, { platform: 'darwin', run: c => { if (c.file === '/usr/sbin/lsof') throw new Error('ENOENT'); return macPs; } }), []);

  // Async (`later: true`) timeout/rejection clears macLast without throwing or wedging subsequent polls.
  let failedRuns = 0;
  const failing = () => { failedRuns++; return Promise.reject(new Error('ETIMEDOUT')); };
  // Wait for any background look from an earlier test to settle before starting this one.
  for (let i = 0; i < 20 && !failedRuns; i++) {
    heldSessions(undefined, { platform: 'darwin', later: true, run: failing });
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.ok(failedRuns >= 1, 'failing async runner executed');
  assert.deepEqual(heldSessions(undefined, { platform: 'darwin', later: true, run: async c => (c.file === '/bin/ps' ? macPs : macLsof) }), [], 'cleared after failure');
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(heldSessions(undefined, { platform: 'darwin', later: true, run: async () => '' }).length, 5, 'recovered on next async poll');
  await new Promise(resolve => setTimeout(resolve, 40));
});

/* ---------- real processes ---------- */

const REAL = process.platform === 'win32' || process.platform === 'linux' || process.platform === 'darwin';
// The grandchild prints its pid and waits; both scripts end themselves after 60 s, so nothing outlives a crashed run.
const GRANDCHILD = 'console.log(process.pid); setTimeout(() => {}, 60000);';
const CHILD = "require('node:child_process').spawn(process.execPath, ['-e', " + JSON.stringify(GRANDCHILD) + "], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true }); setTimeout(() => {}, 60000);";

/** The first line of a stream as a pid; rejects when the process ends first, or after `ms`. */
function firstPid(child, ms) {
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error('no pid within ' + ms + ' ms')), ms);
    child.stdout.on('data', chunk => {
      text += chunk;
      const m = /^(\d+)\r?\n/.exec(text);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error('the child ended first (' + code + ')')); });
  });
}

test('real processes: a grandchild, its parent and this test, nearest first', {
  skip: REAL ? false : 'the process list is read only on Windows, Linux and macOS, and this is ' + process.platform,
  timeout: 60000
}, async t => {
  const child = spawn(process.execPath, ['-e', CHILD], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  let grandchild = 0;
  // Killing the child does not end the grandchild on Windows, so each is ended by its own pid.
  t.after(() => { for (const pid of [grandchild, child.pid]) { try { if (pid) process.kill(pid); } catch { /* already gone */ } } });
  grandchild = await firstPid(child, 20000);
  const before = Date.now();
  const r = await ancestors(grandchild);
  assert.equal(r.known, true);
  assert.deepEqual(r.chain.slice(0, 3), [grandchild, child.pid, process.pid]);
  assert.match(String(r.start), /^\d+$/);
  if (process.platform === 'win32') {
    assert.equal(r.unit, 'filetime');
    // FILETIME: 100 ns units since 1601. 11644473600000 ms lie between 1601 and 1970.
    const started = Number(BigInt(r.start) / 10000n - 11644473600000n);
    assert.ok(started <= before + 1000 && started >= before - 120000, 'started ' + (before - started) + ' ms ago');
  } else if (process.platform === 'darwin') {
    assert.equal(r.unit, 'lstart-ms');
    // Milliseconds since 1970 UTC, in whole seconds: up to 1 s before the true start.
    const started = Number(r.start);
    assert.ok(started <= before + 1000 && started >= before - 120000, 'started ' + (before - started) + ' ms ago');
  } else {
    assert.equal(r.unit, 'ticks');
    // Read by the test itself: field 22 of the grandchild's own stat file, counted after the last ")".
    const stat = fs.readFileSync('/proc/' + grandchild + '/stat', 'utf8');
    const field22 = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    assert.match(field22, /^\d+$/);
    assert.equal(r.start, field22);
  }
});

test('real ps and lsof on macOS: this process\'s row, a file it holds open in a folder with spaces, and its folder', {
  skip: process.platform === 'darwin' ? false : 'macOS only, and this is ' + process.platform
}, t => {
  const os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyarden procs '));
  const fd = fs.openSync(path.join(dir, 'held file.txt'), 'w');
  t.after(() => { fs.closeSync(fd); fs.rmSync(dir, { recursive: true, force: true }); });
  const run = call => spawnSync(call.file, call.args, call.options).stdout;
  const row = parsePs(run(psCall())).get(process.pid);
  assert.equal(row.parent, process.ppid);
  assert.equal(path.posix.basename(row.comm), path.basename(process.execPath));
  const started = Date.now() - process.uptime() * 1000;
  assert.ok(Math.abs(Number(row.start) - started) < 5000, 'lstart is ' + (Number(row.start) - started) + ' ms from this process\'s start');
  const open = parseLsof(run(lsofCall([process.pid]))).get(process.pid);
  assert.ok(open.files.some(f => f.endsWith('/held file.txt') && f.includes('/wyarden procs ')), 'the open file, with its spaces');
  assert.equal(fs.realpathSync(open.cwd), fs.realpathSync(process.cwd()));
});

/* ---------- heldSessions: the sessions whose own files a tool's process holds open ---------- */

test('heldSessions: each session a Codex, Grok Build or Antigravity process holds a file of, by whole id; another program, or another file, is none', { skip: process.platform === 'win32' }, t => {
  const { heldSessions, holder } = require('../lib/procs.js');
  const os = require('node:os'), path = require('node:path');
  const proc = fs.mkdtempSync(path.join(os.tmpdir(), 'wyarden-proc-'));
  t.after(() => fs.rmSync(proc, { recursive: true, force: true }));
  const ID = '01a2292e-b744-7680-b5c4-1c1be3c3aef8', TWO = '32cdd33e-a0df-4f8e-b9f8-440ef2831bf4', TAIL = 'b744-7680-b5c4-1c1be3c3aef8';
  const add = (pid, comm, files, cwd) => {
    fs.mkdirSync(path.join(proc, String(pid), 'fd'), { recursive: true });
    fs.writeFileSync(path.join(proc, String(pid), 'comm'), comm + '\n');
    if (cwd) fs.symlinkSync(cwd, path.join(proc, String(pid), 'cwd'));
    files.forEach((file, i) => fs.symlinkSync(file, path.join(proc, String(pid), 'fd', String(i))));   // dangling: only the name is read
  };
  const rollout = '/home/example/.codex/sessions/2026/11/29/rollout-2026-11-29T14-20-57-' + ID + '.jsonl';
  const grokDir = '/home/example/.grok/sessions/%2Fhome%2Fexample/' + ID;
  add(300, 'codex', ['/dev/null', rollout], '/home/example/a');
  add(200, 'codex', [rollout], '/home/example/b');
  add(400, 'tail', [rollout], '/home/example');                                  // not Codex
  // A file deeper in the session's folder is the same session, not one named after its own folder.
  add(500, 'grok-1.0.92-lin', ['/home/example/.grok/logs/unified.jsonl', grokDir + '/terminal/call-1.log', grokDir + '/events.jsonl'], '/home/example/proj');
  // Antigravity: a working conversation's database (and its -wal, which is not one), an idle one's lock, and files that name none.
  add(600, 'agy', ['/home/example/.gemini/antigravity/conversations/' + ID + '.db', '/home/example/.gemini/antigravity/conversations/' + ID + '.db-wal',
    '/home/example/.gemini/antigravity/presence/' + TWO + '.lock', '/home/example/.gemini/antigravity/conversation_summaries.db', '/home/example/.gemini/antigravity/log/cli.log']);
  add(700, 'agy', ['/home/example/.gemini/antigravity/presence/' + TWO + '.lock'], '/home/example/late');
  fs.mkdirSync(path.join(proc, 'self'));                                         // not a process id
  assert.deepEqual(heldSessions(proc), [
    { agent: 'codex', session: ID, pid: 200, cwd: '/home/example/b' },
    { agent: 'grok', session: ID, pid: 500, cwd: '/home/example/proj' },
    { agent: 'antigravity', session: ID, pid: 600, cwd: undefined },
    { agent: 'antigravity', session: TWO, pid: 600, cwd: undefined }
  ]);
  assert.equal(holder('codex', ID, proc), 200);
  assert.equal(holder('codex', TAIL, proc), undefined, 'the end of another thread\'s id is not that thread');
  assert.equal(holder('grok', 'terminal', proc), undefined);
  assert.equal(holder('antigravity', TWO, proc), 600);
  assert.equal(holder('claude', ID, proc), undefined);
  assert.deepEqual(heldSessions(path.join(proc, 'none')), []);
});

test('Windows: the Antigravity conversations whose presence lock is held, with the folder their transcript names', () => {
  const os = require('node:os'), path = require('node:path');
  const { heldSessions } = require('../lib/procs.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wy-held-'));
  try {
    const root = path.join(home, '.gemini', 'antigravity');
    fs.mkdirSync(path.join(root, 'presence'), { recursive: true });
    for (const id of ['open-1', 'closed-1', 'open-2']) fs.writeFileSync(path.join(root, 'presence', id + '.lock'), '');
    fs.writeFileSync(path.join(root, 'presence', 'not a lock.txt'), '');
    const work = path.join(home, 'work', 'repo');
    const logs = path.join(root, 'brain', 'open-1', '.system_generated', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(logs, 'transcript_full.jsonl'), [
      JSON.stringify({ type: 'USER_INPUT', content: 'hello' }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: path.join(work, 'README.md') } }] }),
      '{"cut off'
    ].join('\n'));
    const looked = [];
    const isHeld = file => { looked.push(path.basename(file)); return !file.includes('closed'); };
    const found = heldSessions(undefined, { platform: 'win32', home, isHeld }).sort((a, b) => a.session.localeCompare(b.session));
    assert.deepEqual(found, [
      { agent: 'antigravity', session: 'open-1', held: true, cwd: work },
      { agent: 'antigravity', session: 'open-2', held: true }
    ], 'a free lock is a closed conversation; one with no transcript yet has no folder');
    assert.deepEqual(looked.sort(), ['closed-1.lock', 'open-1.lock', 'open-2.lock']);
    looked.length = 0;
    heldSessions(undefined, { platform: 'win32', home, isHeld });
    assert.deepEqual(looked.sort(), ['open-1.lock', 'open-2.lock'], 'a lock just found free is not read again at once');
    assert.deepEqual(heldSessions(undefined, { platform: 'win32', home: path.join(home, 'none'), isHeld }), [], 'no Antigravity: none');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
