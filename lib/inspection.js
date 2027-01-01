// @ts-check
'use strict';

const credentials = /(?:\b[\w-]*(?:password|token|secret|api[_-]?key)\s*=|(?:^|\s)--?[\w-]*(?:password|token|secret|api[_-]?key)\s+|["'](?:password|access[_-]?token|token|client[_-]?secret|secret|api[_-]?key|authorization)["']\s*:|\bauthorization:\s*(?:basic|bearer)\s+|:\/\/[^\s/@:]+:[^\s/@]+@|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const toolKey = v => (typeof v === 'string' ? v.toLowerCase().replace(/[^a-z0-9]/g, '') : '');
const shellTools = new Set(['bash', 'powershell', 'runcommand', 'runterminalcommand', 'execcommand', 'shellcommand', 'shell', 'commandexecution', 'localshellcall', 'runshellcommand']);
const webTools = new Set(['websearch', 'searchweb', 'searchquery', 'websearchcall', 'googlewebsearch']);
const asText = v => (typeof v === 'string' ? v : undefined);

function displayText(value) {
  if (value == null) return undefined;
  let text;
  try { text = typeof value === 'string' ? value : JSON.stringify(value, null, 2); } catch { return undefined; }
  return credentials.test(text) ? null : text;
}

const textBlocks = v => (Array.isArray(v) && v.length && v.every(b => ['text', 'output_text', 'input_text'].includes(b?.type) && typeof b.text === 'string')
  ? v.map(b => b.text).join('\n') : v);

const fileDiff = hunks => (typeof hunks === 'string' ? hunks || undefined : !Array.isArray(hunks) ? undefined : hunks.filter(h => Array.isArray(h?.lines)).map(h =>
  [`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...h.lines.filter(l => typeof l === 'string')].join('\n')).join('\n') || undefined);

function replacements(input) {
  const edits = input?.edits ?? input?.ReplacementChunks ?? input?.Edits ?? [input];
  return Array.isArray(edits) ? edits.map(e => ({
    before: asText(e?.old_string ?? e?.old_str ?? e?.TargetContent ?? e?.Target),
    after: asText(e?.new_string ?? e?.new_str ?? e?.ReplacementContent ?? e?.Replacement)
  })).filter(e => e.before !== undefined || e.after !== undefined) : [];
}

const fileChanges = changes => (Array.isArray(changes) ? changes.filter(object).map(c => [c.path, c])
  : object(changes) ? Object.entries(changes).filter(([, c]) => object(c)) : []);

function searchResults(output, native) {
  const links = new Map();
  let body = textBlocks(output);
  function add(url, title, snippet) {
    if (typeof url !== 'string' || displayText(url) === null) return;
    try { const u = new URL(url); if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return; } catch { return; }
    const res = links.get(url) || (links.set(url, { url }), links.get(url));
    if (typeof title === 'string' && displayText(title) !== null) res.title = title;
    if (typeof snippet === 'string' && displayText(snippet) !== null) res.snippet = snippet;
  }
  function collect(value) {
    const rest = [value];
    while (rest.length) {
      const item = rest.pop();
      if (Array.isArray(item)) for (let i = item.length - 1; i >= 0; i--) rest.push(item[i]);
      else if (object(item)) {
        add(item.url ?? item.link ?? item.href, item.title ?? item.name, item.snippet ?? item.description);
        for (const k of ['results', 'content', 'links', 'sources', 'items']) if (item[k]) rest.push(item[k]);
      } else if (typeof item === 'string') for (const m of item.matchAll(/https?:\/\/[^\s<>"'\]\)]+/g)) add(m[0].replace(/[.,;]+$/, ''));
    }
  }
  collect(native);
  if (typeof body === 'string') {
    body = body.replace(/^Links:[ \t]*(\[[^\r\n]*\])[ \t]*$/gm, (line, json) => {
      let list; try { list = JSON.parse(json); } catch { return line; }
      const before = links.size; collect(list);
      return links.size > before || (Array.isArray(list) && list.every(x => links.has(x?.url))) ? '' : line;
    }).trim();
    collect(body);
  } else collect(body);
  return { links: [...links.values()], body };
}

const FIELD_LABELS = Object.freeze(Object.assign(Object.create(null), {
  file_path: 'File', path: 'Path', url: 'URL', uri: 'URI', query: 'Search query', pattern: 'Pattern', description: 'Purpose', prompt: 'Prompt', command: 'Command'
}));
const fieldLabel = k => FIELD_LABELS[k] ?? k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());

function presentation(fields, tool) {
  const { input, output, native } = fields, name = toolKey(fields.tool ?? tool), sections = [];
  const add = (label, value, kind = 'text') => { const text = displayText(textBlocks(value)); if (text !== undefined) sections.push({ label, text, kind }); };
  const purposeKey = fields.purpose !== undefined || !object(input) ? '' : (['description', 'Description', 'purpose'].find(k => input[k] !== undefined) || '');
  const purpose = fields.purpose !== undefined ? fields.purpose : (purposeKey ? input[purposeKey] : undefined);
  if (typeof purpose === 'string') add('Purpose', purpose);

  if (fields.shell || shellTools.has(name)) {
    add('Command', fields.command ?? (typeof input === 'string' ? input : input?.command ?? input?.CommandLine), 'code');
    add('Output', output, 'code');
    return { type: 'terminal', sections };
  }
  if (webTools.has(name)) {
    const query = typeof input === 'string' ? input : input?.query ?? input?.Query ?? input?.queries ?? input?.search_query;
    add('Search query', Array.isArray(query) ? query.join('\n') : query ?? native?.query);
    const { links, body } = searchResults(output, native?.results);
    add('Search results', body);
    return { type: 'search', sections, links };
  }
  const questions = Array.isArray(input?.questions) ? input.questions : native?.questions;
  if (Array.isArray(questions) && ['askuserquestion', 'askuser', 'requestuserinput'].includes(name)) {
    for (const q of questions) {
      if (typeof q?.question !== 'string') continue;
      add('Question', q.question);
      const ans = object(native?.answers) && Object.hasOwn(native.answers, q.question) ? native.answers[q.question] : undefined;
      if (ans !== undefined) add('Answer', ans);
      else if (Array.isArray(q.options)) add('Options', q.options.map(o => o?.label).filter(Boolean).join('\n'));
    }
    if (!sections.some(s => s.label === 'Answer')) add('Response', output);
    return { type: 'question', sections };
  }
  const file = input?.file_path ?? input?.TargetFile ?? input?.AbsolutePath ?? input?.Path ?? native?.filePath;
  const applied = fileDiff(native?.structuredPatch), beforeAfter = replacements(input);
  const written = input?.content ?? input?.CodeContent ?? input?.Content ?? input?.new_source;
  const patch = (name === 'applypatch' || name === 'filechange') && typeof input === 'string' ? input : undefined;
  if (applied || beforeAfter.length || patch || fields.changes || (file && typeof written === 'string')) {
    add('File', file);
    if (applied) add('Recorded changes', applied, 'diff');
    else if (patch) add('Patch', patch, 'diff');
    else if (fields.changes) {
      for (const [p, c] of fileChanges(fields.changes)) {
        add('File', p);
        if (typeof c.move_path === 'string' && c.move_path) add('Moved to', c.move_path);
        const diff = c.unified_diff ?? c.diff;
        if (typeof diff === 'string') add('Recorded changes', diff, 'diff');
        else if (typeof c.content === 'string') add(c.type === 'delete' ? 'Removed content' : 'Written content', c.content, c.type === 'delete' ? 'remove' : 'add');
      }
    } else if (beforeAfter.length) {
      for (const e of beforeAfter) { if (e.before) add('Before', e.before, 'remove'); if (e.after !== undefined) add('After', e.after, 'add'); }
    } else add('Written content', written, 'add');
    add('Response', output);
    return { type: 'file', sections };
  }
  if (object(input)) {
    if (displayText(input) === null) sections.push({ label: 'Input', text: null, kind: 'text' });
    else for (const [k, v] of Object.entries(input)) if (k !== purposeKey) add(fieldLabel(k), v, ['content', 'patch', 'code'].includes(k) ? 'code' : 'text');
    if (!Object.keys(input).length) add('Input', input);
  } else add('Input', input);
  add('Result', output);
  return { type: 'tool', sections };
}

module.exports = { presentation, displayText, textBlocks, toolKey, shellTools, fileDiff, fileChanges, replacements };
