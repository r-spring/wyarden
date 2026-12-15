// @ts-check
'use strict';

const credentials = /(?:\b[\w-]*(?:password|token|secret|api[_-]?key)\s*=|(?:^|\s)--?[\w-]*(?:password|token|secret|api[_-]?key)\s+|["'](?:password|access[_-]?token|token|client[_-]?secret|secret|api[_-]?key|authorization)["']\s*:|\bauthorization:\s*(?:basic|bearer)\s+|:\/\/[^\s/@]+:[^\s/@]+@|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const toolKey = value => typeof value === 'string' ? value.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
const shellTools = new Set(['bash', 'powershell', 'runcommand', 'runterminalcommand', 'execcommand', 'shellcommand', 'shell', 'commandexecution', 'localshellcall',
  'runshellcommand']);
const webTools = new Set(['websearch', 'searchweb', 'searchquery', 'websearchcall', 'googlewebsearch']);
const asText = value => typeof value === 'string' ? value : undefined;

function displayText(value) {
  if (value == null) return undefined;
  let text;
  try { text = typeof value === 'string' ? value : JSON.stringify(value, null, 2); } catch { return undefined; }
  return credentials.test(text) ? null : text;
}

function textBlocks(value) {
  if (!Array.isArray(value) || !value.length || !value.every(block =>
    ['text', 'output_text', 'input_text'].includes(block?.type) && typeof block.text === 'string')) return value;
  return value.map(block => block.text).join('\n');
}

function fileDiff(hunks) {
  if (!Array.isArray(hunks)) return undefined;
  return hunks.filter(hunk => Array.isArray(hunk?.lines)).map(hunk =>
    ['@@ -' + hunk.oldStart + ',' + hunk.oldLines + ' +' + hunk.newStart + ',' + hunk.newLines + ' @@',
      ...hunk.lines.filter(line => typeof line === 'string')].join('\n')).join('\n') || undefined;
}

/** An edit's before and after texts, under each agent's names for them. Antigravity's CLI: `Target` and `Replacement`, alone or in `Edits`. */
function replacements(input) {
  const edits = input?.edits ?? input?.ReplacementChunks ?? input?.Edits ?? [input];
  return Array.isArray(edits) ? edits.map(edit => ({
    before: asText(edit?.old_string ?? edit?.old_str ?? edit?.TargetContent ?? edit?.Target),
    after: asText(edit?.new_string ?? edit?.new_str ?? edit?.ReplacementContent ?? edit?.Replacement)
  })).filter(edit => edit.before !== undefined || edit.after !== undefined) : [];
}

/**
 * Codex's file changes as [path, change] pairs. Its record holds a table from each path to
 * { type, unified_diff | content, move_path } (0.172); a list of { path, diff } is read too.
 */
function fileChanges(changes) {
  if (Array.isArray(changes)) return changes.filter(object).map(change => [change.path, change]);
  return object(changes) ? Object.entries(changes).filter(([, change]) => object(change)) : [];
}

function searchResults(output, native) {
  const links = new Map();
  let body = textBlocks(output);
  function add(url, title, snippet) {
    if (typeof url !== 'string' || displayText(url) === null) return;
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return;
    } catch { return; }
    if (!links.has(url)) links.set(url, { url });
    const result = links.get(url);
    if (typeof title === 'string' && displayText(title) !== null) result.title = title;
    if (typeof snippet === 'string' && displayText(snippet) !== null) result.snippet = snippet;
  }
  function collect(value) {
    // Walk the provider's result objects iteratively so deeply nested tool data stays safe to inspect.
    const rest = [value];
    while (rest.length) {
      const item = rest.pop();
      if (Array.isArray(item)) { for (let i = item.length - 1; i >= 0; i--) rest.push(item[i]); }
      else if (object(item)) {
        add(item.url ?? item.link ?? item.href, item.title ?? item.name, item.snippet ?? item.description);
        for (const key of ['results', 'content', 'links', 'sources', 'items']) if (item[key]) rest.push(item[key]);
      } else if (typeof item === 'string') {
        for (const match of item.matchAll(/https?:\/\/[^\s<>"'\]\)]+/g)) add(match[0].replace(/[.,;]+$/, ''));
      }
    }
  }
  collect(native);
  if (typeof body === 'string') {
    body = body.replace(/^Links:[ \t]*(\[[^\r\n]*\])[ \t]*$/gm, (line, json) => {
      let list;
      try { list = JSON.parse(json); } catch { return line; }
      const before = links.size;
      collect(list);
      return links.size > before || (Array.isArray(list) && list.every(item => links.has(item?.url))) ? '' : line;
    }).trim();
    collect(body);
  } else collect(body);
  return { links: [...links.values()], body };
}

const FIELD_LABELS = Object.freeze(Object.assign(Object.create(null), {
  file_path: 'File', path: 'Path', url: 'URL', uri: 'URI', query: 'Search query',
  pattern: 'Pattern', description: 'Purpose', prompt: 'Prompt', command: 'Command'
}));
const fieldLabel = key => FIELD_LABELS[key] ??
  key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, letter => letter.toUpperCase());

/** Sections contain only the selected payload's display text, never its provider envelope. */
function presentation(fields, tool) {
  const { input, output, native } = fields;
  const name = toolKey(fields.tool ?? tool);
  const sections = [];
  const add = (label, value, kind = 'text') => {
    const text = displayText(textBlocks(value));
    if (text !== undefined) sections.push({ label, text, kind });
  };
  const purposeKey = fields.purpose !== undefined ? '' : (object(input)
    ? (input.description !== undefined ? 'description' : input.Description !== undefined ? 'Description' : input.purpose !== undefined ? 'purpose' : '')
    : '');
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

  const questionInput = Array.isArray(input?.questions) ? input.questions : native?.questions;
  if (Array.isArray(questionInput) && ['askuserquestion', 'askuser', 'requestuserinput'].includes(name)) {
    for (const question of questionInput) {
      if (typeof question?.question !== 'string') continue;
      add('Question', question.question);
      const answer = object(native?.answers) && Object.hasOwn(native.answers, question.question) ? native.answers[question.question] : undefined;
      if (answer !== undefined) add('Answer', answer);
      else if (Array.isArray(question.options)) add('Options', question.options.map(option => option?.label).filter(Boolean).join('\n'));
    }
    if (!sections.some(section => section.label === 'Answer')) add('Response', output);
    return { type: 'question', sections };
  }

  const file = input?.file_path ?? input?.TargetFile ?? input?.AbsolutePath ?? input?.Path ?? native?.filePath;
  const applied = fileDiff(native?.structuredPatch);
  const beforeAfter = replacements(input);
  const written = input?.content ?? input?.CodeContent ?? input?.Content ?? input?.new_source;
  const patch = (name === 'applypatch' || name === 'filechange') && typeof input === 'string' ? input : undefined;
  if (applied || beforeAfter.length || patch || fields.changes || (file && typeof written === 'string')) {
    add('File', file);
    if (applied) add('Recorded changes', applied, 'diff');
    else if (patch) add('Patch', patch, 'diff');
    else if (fields.changes) {
      for (const [path, change] of fileChanges(fields.changes)) {
        add('File', path);
        if (typeof change.move_path === 'string' && change.move_path) add('Moved to', change.move_path);
        const diff = change.unified_diff ?? change.diff;
        if (typeof diff === 'string') add('Recorded changes', diff, 'diff');
        else if (typeof change.content === 'string') add(change.type === 'delete' ? 'Removed content' : 'Written content', change.content, change.type === 'delete' ? 'remove' : 'add');
      }
    } else if (beforeAfter.length) {
      for (const edit of beforeAfter) {
        if (edit.before) add('Before', edit.before, 'remove');
        if (edit.after !== undefined) add('After', edit.after, 'add');
      }
    } else add('Written content', written, 'add');
    add('Response', output);
    return { type: 'file', sections };
  }

  if (object(input)) {
    // Suppress a whole structured input when a credential is detected, including keys carrying a value.
    if (displayText(input) === null) sections.push({ label: 'Input', text: null, kind: 'text' });
    else for (const [key, value] of Object.entries(input)) {
      if (key !== purposeKey) add(fieldLabel(key), value, ['content', 'patch', 'code'].includes(key) ? 'code' : 'text');
    }
    if (!Object.keys(input).length) add('Input', input);
  } else add('Input', input);
  add('Result', output);
  return { type: 'tool', sections };
}

module.exports = { presentation, displayText, textBlocks, toolKey, shellTools, fileDiff, fileChanges, replacements };
