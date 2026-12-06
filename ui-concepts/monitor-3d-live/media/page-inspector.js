/* Wyarden 3D monitor, the page: the side panel. The inspector (what the selected node did: a session's conversation,
 * terminal and tool activity, a call's input and result, a file's edit history), the times written on it, and under
 * it the selected session's thinking.
 *
 * Split from page.js, which calls MonitorPageInspector once, where this section stood, with P, what the page's parts share;
 * it gives back what the page and the other parts call. Nothing here runs before that call.
 */
window.MonitorPageInspector = function (P) {
  'use strict';
  const E = window.MonitorEngine, M = window.MonitorModel, N = window.MonitorNav;
  const K = window.MonitorLookRegistry;      // looks.js: the list of looks, what a look may set on the page, the switchers
  const { $, el, plural, setText, state, feed, view, collectorStep } = P;
  const callReadout = { context: '', choice: '', key: '', request: 0, pending: false, details: {} };
  const fileReadout = { context: '', revision: 0, request: 0, panel: null };
  const SESSION_PAGE = 30;                 // show older recorded entries on request, keeping live redraws small
  /* `content` is the newest part of the session's record, which the host keeps current. `earlier` is the parts before it,
     read one at a time when the owner asks: {messages, commands, tools, more}, where `more` says the record has yet another. */
  const sessionReadout = { context: '', mode: 'conversation', content: null, loading: true, visible: SESSION_PAGE, panel: null,
    earlier: null, olderPending: false, lists: null, step: '' };

  /* ---------- the inspector ---------- */

  function icon(key, color, size) {
    const c = el('canvas'); c.width = c.height = size * 2; c.style.width = c.style.height = size + 'px';
    const ctx = c.getContext('2d'); ctx.scale(2, 2);
    E.drawIcon(ctx, P.applied, key, color, size);
    c.setAttribute('aria-hidden', 'true');
    return backed(c);
  }
  /** A swatch on a panel. Where the look's panels have their own ink, it stands on the stage's colour (looks.js, swatchBack). */
  function backed(c) {
    const back = K.swatchBack(P.applied);
    if (back) { c.style.background = back; c.style.borderRadius = '3px'; }
    return c;
  }
  function badge(status, size) {
    const c = el('canvas'), look = P.applied; c.width = c.height = size * 2; c.style.width = c.style.height = size + 'px';
    const ctx = c.getContext('2d'); ctx.scale(2, 2);
    E.drawBadge(ctx, M.STATES[status].shape, size / 2, size / 2, size * .3, look.palette.state[status], K.swatchBack(look) || look.palette.panel);
    c.setAttribute('aria-hidden', 'true');
    return backed(c);
  }
  function followCall(node, rows) {
    const context = node ? JSON.stringify([state.scope, node.id]) : '';
    if (context !== callReadout.context) {
      callReadout.context = context;
      callReadout.choice = '';
    }
    const row = rows.find(item => item.key === callReadout.choice) || rows[0];
    const key = row?.call ? JSON.stringify([context, row.session, row.call, row.sub, row.finished]) : '';
    if (key !== callReadout.key) {
      callReadout.key = key;
      callReadout.request++;
      callReadout.pending = !!key;
      callReadout.details = {};
      feed.post(key
        ? { type: 'call-details', request: callReadout.request, target: row.session, call: row.call, sub: row.sub,
          finished: row.finished, tool: row.tool?.split(' / ').pop() }
        : { type: 'call-details', target: null });
    }
    return row;
  }

  feed.onCallDetails = message => {
    if (message.request !== callReadout.request || !callReadout.pending) return;
    const { input, output, presentation } = message;
    callReadout.details = { input, output, presentation };
    callReadout.pending = false;
    renderInspector();
  };

  function activityField(label, text, kind, missing = 'Not recorded.') {
    const section = el('section', 'activity-field');
    if (label) section.append(el('h4', '', label));
    if (typeof text !== 'string' || !text) {
      section.append(el('p', 'empty', text === null ? 'Hidden because it may contain credentials.' : text === '' ? 'No output.' : missing));
    } else if (kind === 'diff') {
      const diff = el('pre', 'activity-text activity-diff');
      // WARNING: large patches keep their exact text without per-line DOM highlighting.
      if (text.length > 65536) diff.textContent = text;
      else for (const line of text.split(/(?<=\n)/)) {
        diff.append(el('span', line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : '', line));
      }
      section.append(diff);
    } else if (['code', 'add', 'remove'].includes(kind)) {
      section.append(el('pre', 'activity-text' + (kind === 'add' ? ' added' : kind === 'remove' ? ' removed' : ''), text));
    } else {
      section.append(el('div', 'activity-text', text));
    }
    return section;
  }

  function inspectorButton(label, key, action, active) {
    const button = el('button', 'activity-button', label);
    button.type = 'button'; button.dataset.inspectorControl = key;
    if (active !== undefined) button.setAttribute('aria-pressed', String(active));
    button.addEventListener('click', action);
    return button;
  }

  function renderFileHistory(edits, outside = false) {
    const panel = el('div', 'activity-operation file-history');
    panel.append(el('h3', '', 'Edit history'));
    if (!edits?.length) {
      panel.append(el('p', 'empty', outside ? 'The file is outside the workspace, and its path could not be kept. Only its name was recorded.' :
        edits === undefined ? 'Reading edits…' : edits === null ? 'The session record is unavailable.' : 'No edits were recorded for this file.'));
      return panel;
    }
    for (const edit of edits) {
      const article = el('article', 'activity-card');
      const heading = el('header', 'file-edit-heading');
      heading.append(el('h4', '', edit.label));
      if (N.validTime(edit.at)) heading.append(stamp(edit.at));
      article.append(heading, activityField('', edit.diff, 'diff', 'Diff not recorded.'));
      panel.append(article);
    }
    return panel;
  }

  function followFile(node) {
    const context = node ? JSON.stringify([state.scope, node.id]) : '';
    const revision = node?.writeRevision || 0;
    const changed = fileReadout.context !== context;
    if (!changed && revision === fileReadout.revision) return;
    fileReadout.context = context;
    fileReadout.revision = revision;
    // A file outside the workspace has its edit history too, when the hub kept its whole path (node.whole).
    const nameOnly = !!node?.outside && !node.whole;
    if (changed) fileReadout.panel = node ? renderFileHistory(undefined, nameOnly) : null;
    const request = ++fileReadout.request;
    feed.post(node && !nameOnly ? { type: 'file-history', target: node.id, request } : { type: 'file-history', target: null });
  }

  feed.onFileHistory = message => {
    if (!fileReadout.context || message.request !== fileReadout.request ||
        (message.edits !== null && !Array.isArray(message.edits))) return;
    fileReadout.panel = renderFileHistory(message.edits);
    renderInspector();
  };

  /** A session's recorded lists, newest first: the part the host keeps current, then the earlier parts that were loaded. */
  function sessionLists() {
    const { content, earlier, lists } = sessionReadout;
    if (lists && lists.content === content && lists.earlier === earlier) return lists;
    const join = kind => {
      const live = Array.isArray(content?.[kind]) ? content[kind] : [], old = earlier?.[kind];
      if (!old?.length) return live;
      const seen = new Set(live.map(item => item?.call).filter(Boolean));     // a call that two parts both tell of is shown once
      return live.concat(old.filter(item => !item?.call || !seen.has(item.call)));
    };
    return (sessionReadout.lists = { content, earlier, messages: join('messages'), commands: join('commands'), tools: join('tools') });
  }
  /** Whether the session's record has a part before what is loaded. */
  const sessionMore = () => (sessionReadout.earlier ? sessionReadout.earlier.more === true : sessionReadout.content?.more === true);
  /** Ask the host for the part of the record before what is loaded. The page names nothing: it is the session being watched. */
  function loadEarlier() {
    if (sessionReadout.olderPending || !sessionMore()) return;
    sessionReadout.olderPending = true;
    feed.post({ type: 'session-older' });
    renderInspector();
  }

  function renderOperation(n, d) {
    const panel = el('div', 'activity-operation');
    const observed = d.lists.flatMap(list => list.items).filter(item => typeof item !== 'string');
    const native = isSession(n) ? sessionLists().tools : [];
    const more = isSession(n) && sessionMore(), reading = sessionReadout.olderPending;
    const known = new Set(observed.map(row => row.call));
    const rows = observed.sort((a, b) => b.at - a.at).concat(native.filter(item => item?.call && !known.has(item.call)).map(item => ({
      key: 'recorded:' + item.call, session: n.owner, sub: n.sub, call: item.call, tool: item.tool, member: item.title, finished: item.finished,
      at: N.validTime(item.at) ? item.at : undefined
    })));
    // "Load earlier" was pressed on the oldest call shown: when the earlier part is in, step on to the call before it.
    if (sessionReadout.step && !reading) {
      const before = rows[rows.findIndex(row => row.key === sessionReadout.step) + 1];
      if (before && callReadout.context === JSON.stringify([state.scope, n.id])) callReadout.choice = before.key;
      sessionReadout.step = '';
    }
    const active = followCall(n, rows);
    const earlierButton = key => {
      const button = inspectorButton(reading ? 'Reading the session record…' : 'Load earlier', 'earlier', () => { sessionReadout.step = key; loadEarlier(); });
      button.disabled = reading;
      return button;
    };
    if (!active) {
      const source = n.cls === 'agent' && n.kind !== 'claude' && !n.collector
        ? (n.kind === 'codex' ? 'Session activity can be discovered through the Codex app server. ' : '') + collectorStep(n.kind)
        : 'No tool activity was recorded for this selection.';
      panel.append(el('p', 'empty', source));
      if (more) panel.append(earlierButton(''));
      return panel;
    }
    const navigation = el('div', 'activity-controls');
    const index = rows.indexOf(active);
    for (const [key, label, neighbor] of [['earlier', 'Earlier', rows[index + 1]], ['later', 'Later', rows[index - 1]]]) {
      if (rows.length < 2 && !more) break;
      // Past the oldest call that is loaded, "Earlier" reads the part of the record before it.
      if (key === 'earlier' && !neighbor && more) { navigation.append(earlierButton(active.key)); continue; }
      const button = inspectorButton(label, key, () => { if (neighbor) { callReadout.choice = neighbor.key; renderInspector(); } });
      button.disabled = !neighbor;
      navigation.append(button);
    }
    if (navigation.childNodes.length) panel.append(navigation);

    const content = el('article', 'activity-card');
    const { input, output, presentation } = callReadout.details;
    const attempted = active.state === 'open' || active.state?.startsWith('failed') || active.state === 'end not observed';
    const title = ({ file: attempted ? 'Requested file change' : 'File change', search: 'Web search',
      question: 'Question and answer', terminal: 'Shell command' })[presentation?.type]
      || active.tool || ({ read: 'Read', write: 'File change', search: 'Search' })[active.op] || 'Resource activity';
    content.append(el('h3', '', title));
    const detail = [active.member !== d.title ? active.member : '', !isSession(n) ? active.actor : ''].filter(Boolean).join('  ·  ');
    if (detail) content.append(el('p', 'activity-context', detail));
    // When it ran: an open call says for how long it has been running; a finished one, when it started and how long it took
    // (a finished row's time is its end, so its start is that less its length).
    const open = active.state === 'open', took = Number.isFinite(active.ms) ? active.ms : undefined;
    if (open || N.validTime(active.at)) {
      const line = el('p', 'activity-when');
      line.append(open ? stamp(active.at, { live: 'Running now' }) : stamp(took === undefined ? active.at : active.at - took, { ms: took }));
      content.append(line);
    }
    if (!open && (active.state?.startsWith('failed') || active.state === 'end not observed')) content.append(el('p', 'activity-outcome', active.state));
    if (callReadout.pending) content.append(el('p', 'empty', 'Reading the session record…'));
    else {
      for (const section of presentation?.sections || []) {
        content.append(activityField(section.label, section.text, section.kind));
      }
      if (Array.isArray(presentation?.links) && presentation.links.length) {
        const links = el('section', 'activity-field activity-results');
        links.append(el('h4', '', 'Returned URLs'));
        for (const result of presentation.links) {
          const item = el('div', 'activity-result');
          if (result.title) item.append(el('strong', '', result.title));
          item.append(el('div', 'activity-url', result.url));
          if (result.snippet) item.append(el('p', '', result.snippet));
          links.append(item);
        }
        content.append(links);
      }
      if (input === undefined && !presentation?.sections?.some(s => ['File', 'Search query', 'Question'].includes(s.label))) {
        content.append(activityField('Input', undefined, 'text', 'Input not recorded.'));
      }
      if (output === undefined && !presentation?.links?.length && !presentation?.sections?.some(s => s.label === 'Recorded changes')) {
        content.append(activityField('Result', undefined, 'text', 'Result not recorded.'));
      }
      if (!presentation && input !== undefined) content.append(activityField('Input', input, 'code'));
      if (!presentation && output !== undefined) content.append(activityField('Result', output, 'code'));
    }
    panel.append(content);
    return panel;
  }

  const isSession = n => n?.cls === 'agent' || n?.cls === 'subagent';

  function renderSession(n, d) {
    const { mode, content, visible, loading, earlier, olderPending: reading, panel: cached } = sessionReadout;
    const lists = sessionLists(), more = sessionMore();
    const waiting = n.wait?.why === 'question' ? 'Waiting for your answer' :
      n.wait?.why === 'permission' ? 'Waiting for approval' : '';
    const speaker = n.sub ? d.title : N.providerName(n.kind);
    // A command is running when the hub has its call open, or, when the hub does not know it, when it is the newest
    // command of a working session and has no output or end yet. Which ones run is part of what the panel shows.
    const calls = P.model.sessions.get(n.owner)?.calls;
    const isLive = (item, index) => item.output === undefined && !N.validTime(item.end) &&
      (typeof item.call === 'string' && !!calls?.has(item.call) || (index === 0 && n.status === 'working'));
    const running = mode === 'terminal' ? lists.commands.slice(0, visible).map((item, i) => (isLive(item, i) ? 1 : 0)).join('') : '';
    if (mode !== 'tools' && cached?.mode === mode && cached.content === content && cached.visible === visible &&
        cached.earlier === earlier && cached.reading === reading &&
        cached.loading === loading && cached.waiting === waiting && cached.speaker === speaker && cached.running === running) return cached.node;
    const panel = el('div', 'activity-session');
    sessionReadout.panel = mode === 'tools' ? null : { mode, content, visible, earlier, reading, loading, waiting, speaker, running, node: panel };
    const controls = el('div', 'activity-controls');
    for (const [mode, name] of [['conversation', 'Conversation'], ['terminal', 'Terminal'], ['tools', 'Tool activity']]) {
      controls.append(inspectorButton(name, mode, () => { sessionReadout.mode = mode; renderInspector(); }, sessionReadout.mode === mode));
    }
    panel.append(controls);
    if (waiting) panel.append(el('p', 'activity-outcome', waiting));
    if (mode === 'tools') {
      panel.append(renderOperation(n, d));
      return panel;
    }
    followCall(null, []);
    const terminal = mode === 'terminal';
    const items = terminal ? lists.commands : lists.messages;
    // Past what is loaded, the record's earlier part is read when the owner asks for it, back to the session's start.
    const earlierPart = () => (reading ? el('p', 'empty', 'Reading the session record…') :
      inspectorButton(terminal ? 'Load earlier commands' : 'Load earlier messages', 'show-older', loadEarlier));
    if (!items.length) {
      panel.append(el('p', 'empty', loading ? 'Reading the session record…' :
        !content && n.cls === 'subagent' ? 'No separate session record is available for this subagent.' :
          more ? (terminal ? 'No shell commands' : 'No conversation') + ' in the part of the session read so far.' :
            terminal ? 'No shell commands were recorded.' : 'No conversation was recorded.'));
      if (more && !loading) panel.append(earlierPart());
      return panel;
    }
    for (const [index, item] of items.slice(0, visible).entries()) {
      const article = el('article', 'activity-card'), live = terminal && isLive(item, index);
      if (live || N.validTime(item.at)) { article.classList.add('stamped'); article.append(stamp(item.at, live ? { live: 'Running now' } : { end: item.end })); }
      if (terminal) article.append(activityField('Command', item.command, 'code', 'Command not recorded.'),
        activityField('Output', item.output, 'code', live ? 'No output yet.' : 'Output not recorded.'));
      else article.append(activityField(item.role === 'user' ? (n.sub ? 'Prompt' : 'You') : speaker, item.text, 'text'));
      panel.append(article);
    }
    if (items.length > visible) {
      panel.append(inspectorButton(terminal ? 'Show older commands' : 'Show older messages', 'show-older', () => {
        sessionReadout.visible += SESSION_PAGE; renderInspector();
      }));
    } else if (more) panel.append(earlierPart());
    else if (content?.whole === false && !earlier) panel.append(el('p', 'empty', 'Showing the most recent part of this session.'));
    return panel;
  }

  const sessionMessage = message => message.id === watched && message.id === state.selected &&
    Array.isArray(message.messages) && Array.isArray(message.commands) && Array.isArray(message.tools);
  feed.onSessionContent = message => {
    if (!sessionMessage(message)) return;
    const first = sessionReadout.loading;
    sessionReadout.content = message;
    sessionReadout.loading = false;
    // The host let go of the place its newest part started at, so the earlier parts no longer meet it: they are asked for again.
    if (message.reset === true) { sessionReadout.earlier = null; sessionReadout.olderPending = false; sessionReadout.step = ''; }
    if (first && thinkingBox && (message.messages.length || message.commands.length)) thinkingBox.open = false;
    renderInspector();
  };
  /** The part of the record before what is loaded, which loadEarlier asked for: it goes after what is there. */
  feed.onSessionOlder = message => {
    if (!sessionMessage(message) || !sessionReadout.olderPending) return;
    const had = sessionReadout.earlier || { messages: [], commands: [], tools: [] };
    sessionReadout.earlier = { messages: had.messages.concat(message.messages), commands: had.commands.concat(message.commands),
      tools: had.tools.concat(message.tools), more: message.more === true };
    sessionReadout.olderPending = false;
    if (sessionReadout.mode !== 'tools') sessionReadout.visible += SESSION_PAGE;
    renderInspector();
  };

  /** The inspector, then its times brought up to the second. */
  function renderInspector() { drawInspector(); tick(); }
  /** What an agent or subagent is doing and since when, under its name: "Working now · since 14:02:10 (3 min)". */
  const NOW_WORDS = { working: 'Working now', needs: 'Waiting for you' };
  function sessionWhen(n) {
    if (!N.validTime(n.since)) return null;
    const line = el('p', 'insp-when'), name = (M.STATES[n.status] || M.STATES.rest).name;
    line.append(stamp(n.since, NOW_WORDS[n.status] ? { live: NOW_WORDS[n.status] } : { prefix: name.charAt(0).toUpperCase() + name.slice(1) }));
    return line;
  }
  function drawInspector() {
    const box = $('inspector'), n = P.model.nodes.get(state.selected);
    followFile(n?.cls === 'resource' && n.file ? n : null);
    const focused = box.contains(document.activeElement) ? document.activeElement.dataset.inspectorControl : '';
    const sessionContext = isSession(n) ? JSON.stringify([state.scope, n.id]) : '';
    if (sessionContext !== sessionReadout.context) {
      sessionReadout.context = sessionContext;
      sessionReadout.content = null; sessionReadout.loading = true; sessionReadout.visible = SESSION_PAGE;
      sessionReadout.panel = null; sessionReadout.lists = null;
      sessionReadout.earlier = null; sessionReadout.olderPending = false; sessionReadout.step = '';
      sessionReadout.mode = n?.wait?.why === 'question' ? 'tools' : 'conversation';
    }
    if (!n) {
      followCall(null, []);
      box.replaceChildren(el('h2', '', 'Inspector'), el('p', 'empty', 'Select a node to see what happened.'));
      return;
    }
    const d = N.describe(n, P.model, state.expanded === n.id), v = view.visual(n), head = el('div', 'insp-head'), names = el('div');
    const caption = n.cls === 'agent' ? [N.providerName(n.kind), n.space || n.root].filter(Boolean).join(' · ') :
      n.cls === 'subagent' ? [d.className, N.providerName(N.providerOf(n, P.model)), d.stateName].join(' · ') : d.className;
    names.append(el('p', 'insp-class', caption), el('h2', '', (n.cls === 'agent' && n.title) || d.title));
    const since = isSession(n) ? sessionWhen(n) : null;
    if (since) names.append(since);
    head.append(icon(v.mesh, v.color, 34), names);
    if (n.cls === 'resource' && n.file) {
      followCall(null, []);
      if (box.lastChild === fileReadout.panel) box.firstChild.replaceWith(head);
      else box.replaceChildren(head, fileReadout.panel);
      return;
    }
    const body = isSession(n) ? renderSession(n, d) : renderOperation(n, d);
    if (box.lastChild === body) box.firstChild.replaceWith(head);
    else box.replaceChildren(head, body);
    if (focused) [...box.querySelectorAll('[data-inspector-control]')].find(el => el.dataset.inspectorControl === focused)?.focus({ preventScroll: true });
  }

  /* ---------- timestamps: a <time> for each message, command, call, thought and edit ----------
   * A stamp keeps its facts in data attributes (when it began, when it ended or how long it took, what it is doing now),
   * so a change of setting or of the clock only writes its text again (paint). The page never parses the text back. */

  /** A <time> for `at`, written by the owner's settings. extra: { live, end, ms, prefix }, as N.when takes them. */
  function stamp(at, extra = {}) {
    const t = el('time', 'stamp');
    if (N.validTime(at)) { t.dataset.at = String(at); t.dateTime = new Date(at).toISOString(); }
    if (N.validTime(extra.end)) t.dataset.end = String(extra.end);
    if (Number.isFinite(extra.ms) && extra.ms >= 0) t.dataset.ms = String(extra.ms);
    if (extra.live) t.dataset.live = extra.live;
    if (extra.prefix) t.dataset.prefix = extra.prefix;
    paint(t, Date.now());
    return t;
  }
  const numberOf = value => (value === undefined ? undefined : Number(value));
  function paint(t, now) {
    const d = t.dataset, at = numberOf(d.at);
    const text = N.when(at, P.times, now, { live: d.live, end: numberOf(d.end), ms: numberOf(d.ms), prefix: d.prefix });
    if (t.textContent !== text) t.textContent = text;
    t.hidden = !text;
    const title = N.fullTime(at, P.times);
    if (t.title !== title) t.title = title;
  }
  let ticker = null;                          // the side panel's clock (keepTicking)
  /** Write every time on the side panel again, then run the clock only while one of them changes by itself. */
  function tick() {
    const now = Date.now(), all = document.querySelectorAll('.side time.stamp');
    for (const t of all) paint(t, now);
    const moving = [...all].some(t => t.dataset.live || (t.dataset.at !== undefined && (P.times.style === 'age' || P.times.style === 'time-and-age')));
    if (moving && ticker === null) ticker = setInterval(tick, 1000);
    else if (!moving && ticker !== null) { clearInterval(ticker); ticker = null; }
  }

  /* ---------- thinking: the selected session's own, read by this window's host ----------
   * The page sends only the agent node's id (to start) or null (to stop); the host finds and reads the transcript
   * (lib/thinking-watch.js) and answers this page alone. The text reaches the DOM as textContent only.
   * It is never saved, never posted back, never written to #live, and it leaves the DOM when the
   * selection leaves the agent. Nothing here asks for a frame or starts a timer: the host polls. */
  const THINKING_STATES = ['recorded', 'unrecorded', 'none', 'not-yet', 'ended', 'gone', 'unreadable'];
  const AGENT_ID = /^a:[a-z]+:[A-Za-z0-9_-]{1,128}$/;     // what the host takes (lib/thinking-watch.js checkThinking)
  const SUBAGENT_ID = /^s:(?:claude|codex|grok|antigravity):[A-Za-z0-9_-]{1,128}:[A-Za-z0-9_-]{1,128}$/;
  const THOUGHTS_MAX = 40, THOUGHT_MAX = 12000;            // lib/thinking.js LIMITS: a message past them is not the host's
  const DATE_MAX = 8.64e15;                                // the latest time a Date holds; a later one would make N.clock throw
  /** The tools whose thinking the host reads: Claude Code's transcript, and the others' own records. */
  const THINKING_KINDS = ['claude', 'codex', 'grok', 'antigravity', 'gemini'];
  let thinkingBox = null, thinkingStatus = null, thinkingList = null;
  let watched = '';                                         // the agent whose thinking is asked for, or ''
  let watchedScope = null;
  let watchedKind = '';                                     // its tool, for the status line's words; never sent
  /** The section, after #inspector and not in it, so renderInspector's replaceChildren never touches it. */
  function buildThinking() {
    const box = el('details');
    box.id = 'thinking'; box.open = true; box.hidden = true; box.setAttribute('aria-label', 'Thinking');
    thinkingStatus = el('p', 'hint');
    thinkingList = el('ol', 'thoughts');
    box.append(el('summary', '', 'Thinking'), thinkingStatus, thinkingList);
    $('inspector').after(box);
    thinkingBox = box;
  }
  /**
   * Start, move or stop the watch to match the selection: one message for each change, none when nothing changed.
   * Only agent and subagent selections have session records.
   */
  function followThinking(from) {
    if (!thinkingBox) return;
    const n = state.selected ? P.model.nodes.get(state.selected) : null;
    const kind = isSession(n) ? N.providerOf(n, P.model) : '';
    const pattern = n?.cls === 'subagent' ? SUBAGENT_ID : AGENT_ID;
    const want = THINKING_KINDS.includes(kind) && typeof n.id === 'string' && pattern.test(n.id) ? n.id : '';
    if (want === watched && (!want || watchedScope === state.scope)) return;
    watched = want;
    watchedScope = state.scope;
    watchedKind = want ? kind : '';
    thinkingList.replaceChildren();
    if (want) {
      feed.post({ type: 'thinking', target: { class: n.cls, id: want }, content: true,
        ...(n.cls === 'subagent' && from === 'scene' && { immediate: true }) });
      setText(thinkingStatus, watchedKind === 'claude' ? 'Reading this session\'s transcript…' : 'Reading this session\'s record…');
      thinkingBox.hidden = false;
    } else {
      feed.post({ type: 'thinking', target: null });
      setText(thinkingStatus, '');
      thinkingBox.hidden = true;
    }
  }
  /**
   * The host's message, copied when every part has the kind and size the host sends, else null. A
   * message that does not fit is ignored whole: nothing in rendering it can then throw, so no error,
   * which could carry some of it, reaches feed.lastError or the console.
   */
  function cleanThinking(m) {
    if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !THINKING_STATES.includes(m.state)) return null;
    const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : -1);
    const recorded = count(m.recorded), unrecorded = count(m.unrecorded), more = count(m.more);
    if (recorded < 0 || unrecorded < 0 || more < 0 || typeof m.whole !== 'boolean') return null;
    if (!Array.isArray(m.thoughts) || m.thoughts.length > THOUGHTS_MAX) return null;
    const thoughts = [];
    for (let i = 0; i < m.thoughts.length; i++) {
      const x = m.thoughts[i];
      if (!x || typeof x !== 'object' || Array.isArray(x) || typeof x.text !== 'string' || !x.text || x.text.length > THOUGHT_MAX) return null;
      const at = x.at;
      if (at !== null && !(typeof at === 'number' && Number.isFinite(at) && Math.abs(at) <= DATE_MAX)) return null;
      thoughts.push({ at, text: x.text });
    }
    return { id: m.id, state: m.state, recorded, unrecorded, more, whole: m.whole, thoughts };
  }
  /**
   * The status line: counts and states only, never any of the text. Its words follow the watched agent's
   * tool: Claude Code keeps a transcript; Codex, Grok Build, Antigravity and Gemini CLI keep records of their own,
   * and the records of Grok Build, Antigravity and Gemini CLI cannot show reasoning that left no text.
   */
  function thinkingLine(m, kind) {
    const claude = kind === 'claude', codex = kind === 'codex';
    const endOnly = m.whole ? '' : claude ? ' Only the end of the transcript was read.' : ' Only the end of the record was read.';
    if (m.state === 'recorded') {
      let line = plural(m.recorded, 'thought', 'thoughts') + ' recorded.';
      if (m.more > 0) line += m.thoughts.length === 1 ? ' Only the newest is shown.' : ' The newest ' + m.thoughts.length + ' are shown.';
      if (m.unrecorded > 0) line += ' ' + m.unrecorded + ' more left no text.';
      return line + endOnly;
    }
    if (m.state === 'unrecorded') {
      if (claude) return 'Claude thought ' + plural(m.unrecorded, 'time', 'times') + ' here, and Claude Code recorded no text for it. It records the text for a session started with --thinking-display summarized.' + endOnly;
      if (codex) return 'Codex reasoned ' + plural(m.unrecorded, 'time', 'times') + ' here and kept no readable text for it. It keeps a summary only when its reasoning summaries are on (model_reasoning_summary), and not for every step.' + endOnly;
      // Grok Build, Antigravity and Gemini CLI never send this state: their records cannot tell it. Should one come, no setting is named.
      return toolName(kind) + ' reasoned ' + plural(m.unrecorded, 'time', 'times') + ' here and kept no readable text for it.' + endOnly;
    }
    // Thinking further back than the part that was read is not "none": the line says only the end was read.
    if (m.state === 'none') {
      if (claude) return m.whole ? 'No thinking in this session yet.' : 'No thinking in the last part of the transcript. Only its end was read.';
      if (codex) return m.whole ? 'No reasoning in this session yet.' : 'No reasoning in the last part of the record. Only its end was read.';
      // A record that cannot show reasoning without text cannot say there was no thinking: only that none left text.
      return m.whole ? 'No thinking text in this session\'s record yet.' : 'No thinking text in the last part of the record. Only its end was read.';
    }
    if (m.state === 'not-yet') return claude ? 'This session\'s transcript is not written yet.' : 'This session\'s record was not found on disk. It is looked for again.';
    if (m.state === 'ended') return 'This session has ended.';
    if (m.state === 'unreadable') return claude ? 'This session\'s transcript could not be read. It is tried again.' : 'This session\'s record could not be read. It is tried again.';
    return 'The hub names no session for this node. It is asked again.';
  }
  /** A tool's name as the status line says it: Grok's tool is Grok Build and Gemini's is Gemini CLI, as the collector line says. */
  const toolName = kind => (kind === 'grok' ? 'Grok Build' : kind === 'gemini' ? 'Gemini CLI' : N.providerName(kind));
  /** The thoughts, newest first, as the host sends them. Rebuilt only when what is shown differs, so an identical answer changes no node. */
  function showThoughts(thoughts) {
    const items = thinkingList.children;
    const same = items.length === thoughts.length && thoughts.every((x, i) => {
      const time = items[i].querySelector('time'), text = items[i].querySelector('.thought-text');
      return (time ? time.dataset.at : '') === (x.at === null ? '' : String(x.at)) && !!text && text.textContent === x.text;
    });
    if (same) return;
    thinkingList.replaceChildren(...thoughts.map(x => {
      const li = el('li');
      if (x.at !== null) li.append(stamp(x.at));
      li.append(el('p', 'thought-text', x.text));
      return li;
    }));
    tick();
  }
  feed.onThinking = message => {
    try {
      const m = cleanThinking(message);
      if (!m || !watched || m.id !== watched) return;          // an answer for an earlier selection, or none asked for
      setText(thinkingStatus, thinkingLine(m, watchedKind));
      showThoughts(m.state === 'recorded' ? m.thoughts : []);
      if (sessionReadout.loading) { sessionReadout.loading = false; renderInspector(); }
    } catch (error) { /* not counted with its message: feed.lastError and the console must never hold any of it */ }
  };

  return { renderInspector, followThinking, buildThinking, icon, badge, backed, tick, toolName };
};
