/* Wyarden 3D monitor, the page: inspector side panel, session summary, clash timeline, asset zoom surface, timestamps & thinking. */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const nodeE = inNode ? require('./engine.js') : null, nodeM = inNode ? require('./model.js') : null;
  const nodeN = inNode ? require('./nav.js') : null, nodeK = inNode ? require('./looks.js') : null;

  const validTime = t => typeof t === 'number' && Number.isFinite(t) && Math.abs(t) <= 8.64e15;
  const nonNegInt = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
  const posInt = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null);
  const firstBy = (fn, vals) => { for (const v of vals) { const r = fn(v); if (r !== null) return r; } return null; };
  const firstValidTime = (...vals) => firstBy(v => (validTime(v) ? v : null), vals);
  const firstNonNegInt = (...vals) => firstBy(nonNegInt, vals);
  const firstPosInt = (...vals) => firstBy(posInt, vals);
  const iterValues = c => (!c ? [] : typeof c.values === 'function' ? c.values() : Array.isArray(c) ? c : typeof c === 'object' ? Object.values(c) : []);
  const iterEntries = c => (!c ? [] : typeof c.entries === 'function' ? c.entries() : Array.isArray(c) ? c.entries() : typeof c === 'object' ? Object.entries(c) : []);
  const mapGet = (c, k) => (!c || !k ? undefined : typeof c.get === 'function' ? c.get(k) : typeof c === 'object' && Object.prototype.hasOwnProperty.call(c, k) ? c[k] : undefined);
  const isFileNode = r => !!r && r.cls === 'resource' && !r.drawer && (r.file === true || (r.kind === 'file' && !String(r.label || r.group || '').endsWith('/')));

  function formatTokens(n) {
    if (!Number.isFinite(n) || n <= 0) return '';
    return n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(Math.round(n));
  }
  function formatSpan(ms) {
    const N = root.MonitorNav || nodeN;
    if (typeof N?.span === 'function') return N.span(ms);
    if (!(ms >= 0) || !Number.isFinite(ms)) return '';
    if (ms < 1000) return Math.round(ms) + ' ms';
    const s = Math.floor(ms / 1000);
    if (ms < 10000) return (ms / 1000).toFixed(1) + ' s';
    if (s < 60) return s + ' s';
    if (s < 3600) return Math.floor(s / 60) + ' min' + (s % 60 ? ' ' + (s % 60) + ' s' : '');
    if (s < 172800) return Math.floor(s / 3600) + ' h' + (Math.floor(s / 60) % 60 ? ' ' + (Math.floor(s / 60) % 60) + ' min' : '');
    return Math.floor(s / 86400) + ' d';
  }
  function sessionKeyOf(node, model) {
    if (!node || typeof node !== 'object') return '';
    if (typeof node.owner === 'string' && node.owner) return node.owner;
    if (typeof node.kind === 'string' && node.kind && typeof node.session === 'string' && node.session) return node.kind + ':' + node.session;
    if (typeof node.id === 'string' && node.id.startsWith('a:')) return node.id.slice(2);
    for (const s of iterValues(model?.sessions)) if (s && s.agentId === node.id) return s.key || '';
    return '';
  }
  function earliestActivity(session, content) {
    let best = null;
    const consider = t => { if (validTime(t) && (best === null || t < best)) best = t; };
    for (const c of iterValues(session?.calls)) consider(c?.t);
    for (const c of Array.isArray(session?.history) ? session.history : []) consider(validTime(c?.t) && Number.isFinite(c?.ms) && c.ms >= 0 ? c.t - c.ms : c?.t);
    for (const list of [content?.messages, content?.commands, content?.tools]) if (Array.isArray(list)) for (const x of list) consider(x?.at);
    return best;
  }
  function countTurns(node, session, facts, content, calls) {
    const explicit = firstNonNegInt(facts?.turns, facts?.turnCount, content?.turns, content?.turnCount, node?.turns, node?.turnCount, session?.turns, session?.turnCount);
    if (explicit !== null) return explicit;
    if (Array.isArray(content?.messages) && content.messages.length) {
      const u = content.messages.filter(m => m?.role === 'user').length;
      if (u > 0) return u;
      if (content.messages.some(m => m && (m.role === 'assistant' || typeof m.text === 'string'))) return 1;
    }
    if (typeof node?.turn === 'string' && node.turn.trim()) {
      const m = /^(?:[a-z]{1,4}-?)?(\d{1,3})$/i.exec(node.turn.trim());
      return m ? Number(m[1]) : 1;
    }
    return session?.turnOpen || node?.outcome || calls > 0 ? 1 : 0;
  }
  function countSessionCalls(node, session, content) {
    const explicit = nonNegInt(node?.calls);
    if (explicit !== null) return explicit;
    const ids = new Set(); let extra = 0;
    const add = k => { if (k) ids.add(k); else extra++; };
    if (session) {
      for (const [id] of iterEntries(session.calls)) add(id);
      for (const c of Array.isArray(session.history) ? session.history : []) add(c?.call);
      return ids.size + extra;
    }
    if (content) {
      for (const it of [...(Array.isArray(content.tools) ? content.tools : []), ...(Array.isArray(content.commands) ? content.commands : [])]) add(it?.call);
      return ids.size + extra;
    }
    return 0;
  }
  function countFailedCalls(node, session, content) {
    const explicit = nonNegInt(node?.failed);
    if (explicit !== null) return explicit;
    if (Array.isArray(session?.failures)) return session.failures.length;
    if (Array.isArray(session?.history)) return session.history.filter(c => c && c.ok === false).length;
    if (Array.isArray(content?.tools)) return content.tools.filter(t => t && (t.ok === false || t.failed === true || (typeof t.state === 'string' && t.state.startsWith('failed')))).length;
    return 0;
  }
  function countSubagents(node, model, session, sessionKey, facts) {
    if (node?.cls === 'subagent') return 0;
    const seen = new Set();
    for (const id of session?.nodes || []) if (mapGet(model?.nodes, id)?.cls === 'subagent') seen.add(id);
    for (const n of iterValues(model?.nodes)) if (n?.cls === 'subagent' && (!sessionKey || n.owner === sessionKey)) seen.add(n.id);
    return seen.size > 0 ? seen.size : (firstNonNegInt(facts?.subagents, node?.subagents) ?? 0);
  }
  function collectTopFiles(node, model, sessionKey, limit = 5) {
    const byKey = new Map(), counted = new Set();
    const upsert = (key, id, path, r, w, t, last) => {
      if (!path || path.endsWith('/')) return null;
      let e = byKey.get(key);
      if (!e) byKey.set(key, e = { id: id || '', path, name: path.slice(path.lastIndexOf('/') + 1) || path, touches: 0, reads: 0, writes: 0, last: 0 });
      if (!e.id && id) e.id = id;
      e.reads += r; e.writes += w; e.touches += t;
      if (validTime(last) && last > e.last) e.last = last;
      return e;
    };
    for (const r of iterValues(model?.nodes)) {
      if (!isFileNode(r) || (sessionKey && r.owner && r.owner !== sessionKey) || (sessionKey && !r.owner && node?.id && !String(r.id || '').includes(sessionKey))) continue;
      const path = String(r.group || r.label || r.path || ''), reads = nonNegInt(r.reads) || 0, writes = nonNegInt(r.writes) || 0;
      const touches = posInt(r.touches) ?? (reads + writes + (nonNegInt(r.searches) || 0) + (nonNegInt(r.unknowns) || 0));
      if (touches <= 0) continue;
      const e = upsert(r.id || path, r.id, path, reads, writes, touches, r.last);
      if (e && r.short) e.name = String(r.short);
      if (r.id) counted.add(r.id);
    }
    for (const l of iterValues(model?.links)) {
      if (!l || typeof l !== 'object') continue;
      const ls = l.session || mapGet(model?.nodes, l.from)?.owner || '';
      if ((sessionKey && ls && ls !== sessionKey) || (sessionKey && !ls && l.from !== node?.id)) continue;
      const target = mapGet(model?.nodes, l.to);
      if (target) { if (!isFileNode(target) || counted.has(target.id)) continue; }
      else if ((l.kind && l.kind !== 'touch') || (l.kind !== 'touch' && !['read', 'write', 'edit'].includes(l.op))) continue;
      const path = String(target?.group || target?.label || l.path || l.what || l.to || '');
      if (!path || path.endsWith('/')) continue;
      const op = l.op === 'edit' ? 'write' : l.op;
      upsert(target?.id || path, target?.id || '', path, op === 'read' ? 1 : 0, op === 'write' ? 1 : 0, 1, l.t);
    }
    return [...byKey.values()].filter(f => f.touches > 0)
      .sort((a, b) => b.touches - a.touches || b.writes - a.writes || b.last - a.last || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .slice(0, limit).map(({ id, path, name, touches, reads, writes }) => ({ id, path, name, touches, reads, writes }));
  }

  function summarizeSession(node, model, facts, content) {
    if (!node || typeof node !== 'object') {
      return { durationMs: null, durationText: '', startedAt: null, endedAt: null, ended: false, turns: 0, calls: 0, openCalls: 0,
        failedCalls: 0, failureRate: 0, subagents: 0, context: null, contextMax: null, contextPeak: null, contextRate: null, topFiles: [] };
    }
    const sessionKey = sessionKeyOf(node, model), session = sessionKey ? mapGet(model?.sessions, sessionKey) || null : null;
    const startedAt = firstValidTime(node.startedAt, node.started, session?.startedAt, session?.started, facts?.startedAt, facts?.started, node.first, earliestActivity(session, content), node.since);
    const explicitEnd = firstValidTime(node.endedAt, node.ended, session?.ended && session?.endedAt > 0 ? session.endedAt : undefined, facts?.endedAt, facts?.ended);
    const ended = !!(session?.ended || node.status === 'done' || explicitEnd !== null);
    let endAt = null;
    if (ended) endAt = explicitEnd ?? firstValidTime(node.last, model?.now, node.since);
    else {
      const mNow = validTime(model?.now) ? model.now : null, nLast = validTime(node.last) ? node.last : null;
      endAt = firstValidTime(facts?.now, content?.now);
      if (endAt === null && startedAt !== null) endAt = mNow !== null && mNow > startedAt ? mNow : nLast !== null && nLast > startedAt ? nLast : startedAt < 1e12 && mNow !== null ? mNow : Date.now();
    }
    const durationMs = startedAt !== null && endAt !== null ? Math.max(0, endAt - startedAt) : null;
    const openCalls = nonNegInt(node.open) ?? (typeof session?.calls?.size === 'number' ? session.calls.size : 0);
    const calls = countSessionCalls(node, session, content), failedCalls = countFailedCalls(node, session, content);
    const context = firstPosInt(facts?.context, node.context, content?.context), contextMax = firstPosInt(facts?.contextMax, node.contextMax, content?.contextMax);
    const contextPeak = Math.max(firstPosInt(facts?.contextPeak, node.contextPeak, session?.contextPeak, content?.contextPeak) ?? 0, context || 0) || null;
    return {
      durationMs, durationText: durationMs !== null ? formatSpan(durationMs) : '', startedAt, endedAt: ended ? endAt : null, ended,
      turns: countTurns(node, session, facts, content, calls), calls, openCalls, failedCalls,
      failureRate: calls > 0 ? Math.min(100, Math.round(failedCalls / calls * 100)) : failedCalls > 0 ? 100 : 0,
      subagents: countSubagents(node, model, session, sessionKey, facts), context, contextMax, contextPeak,
      contextRate: context !== null && contextMax !== null && contextMax > 0 ? Math.round(context / contextMax * 100) : null,
      topFiles: collectTopFiles(node, model, sessionKey)
    };
  }

  function sessionMeta(sessionKey, model) {
    const N = root.MonitorNav || nodeN, session = sessionKey ? mapGet(model?.sessions, sessionKey) || null : null;
    const agent = session?.agentId ? mapGet(model?.nodes, session.agentId) : mapGet(model?.nodes, 'a:' + sessionKey);
    const provider = agent?.kind || session?.kind || (sessionKey.includes(':') ? sessionKey.split(':')[0] : '');
    const trim = v => (typeof v === 'string' ? v.trim() : '');
    return {
      session, agent, agentId: agent?.id || session?.agentId || (sessionKey ? 'a:' + sessionKey : ''), provider,
      providerName: typeof N?.providerName === 'function' ? N.providerName(provider) : (provider || 'agent'),
      label: trim(agent?.title) || trim(agent?.root) || trim(agent?.space) || trim(agent?.label) || sessionKey,
      ws: typeof agent?.ws === 'string' ? agent.ws : ''
    };
  }

  function clashTimeline(fileNode, model) {
    if (!fileNode || typeof fileNode !== 'object' || !model || typeof model !== 'object') return [];
    if ((fileNode.cls && fileNode.cls !== 'resource') || (fileNode.cls === 'resource' && fileNode.kind && fileNode.kind !== 'file')) return [];
    const filePath = String(fileNode.group || fileNode.label || fileNode.path || '');
    if (!filePath || (filePath.endsWith('/') && fileNode.file !== true)) return [];

    const ownerWs = fileNode.owner ? sessionMeta(fileNode.owner, model).ws : '';
    const writerNodes = new Map(), writerSessions = new Set(), explicitEvents = [];
    let hasExplicitClash = false;
    const addWriter = r => { if (r && typeof r === 'object') { if (r.id) writerNodes.set(r.id, r); if (r.owner) writerSessions.add(r.owner); } };
    for (const arc of iterValues(model.arcs)) if (arc && (arc.a === fileNode.id || arc.b === fileNode.id)) { hasExplicitClash = true; addWriter(mapGet(model.nodes, arc.a)); addWriter(mapGet(model.nodes, arc.b)); }
    const expectedKey = (fileNode.outside ? '(outside)' : ownerWs) + '|' + filePath;
    for (const [key, who] of iterEntries(model.writers)) {
      if (!who) continue;
      const entries = [...iterEntries(who)], holds = entries.some(([, rid]) => rid === fileNode.id);
      if (!holds && (key !== expectedKey || entries.length < 2)) continue;
      for (const [sKey, rid] of entries) { if (sKey) writerSessions.add(sKey); addWriter(mapGet(model.nodes, rid)); }
    }
    if (!(fileNode.outside && !fileNode.whole)) {
      for (const r of iterValues(model.nodes)) {
        if (!isFileNode(r) || String(r.group || r.label || r.path || '') !== filePath || Boolean(r.outside) !== Boolean(fileNode.outside)) continue;
        if (fileNode.outside && (!fileNode.whole || !r.whole)) continue;
        if (!fileNode.outside && ownerWs !== (r.owner ? sessionMeta(r.owner, model).ws : '')) continue;
        if ((nonNegInt(r.writes) || 0) > 0 || (Array.isArray(r.access) && r.access.some(a => a && (a.op === 'write' || a.op === 'edit')))) addWriter(r);
      }
    }
    const ingest = (source, attached) => {
      for (const c of iterValues(source)) {
        if (!c || typeof c !== 'object') continue;
        const cp = String(c.path || c.file || '');
        if (!attached && c.fileId !== fileNode.id && c.nodeId !== fileNode.id && !(typeof c.id === 'string' && fileNode.id && c.id.includes(fileNode.id)) && (!cp || cp !== filePath)) continue;
        hasExplicitClash = true;
        if (Array.isArray(c.sessions)) for (const sKey of c.sessions) if (typeof sKey === 'string' && sKey) { writerSessions.add(sKey); addWriter(mapGet(model.nodes, 'r:' + sKey + ':' + (fileNode.outside ? 'outside:' : 'file:') + filePath)); }
        if (Array.isArray(c.writers)) ingest(c.writers, true);
        const sKey = c.sessionKey || c.session || (typeof c.agentId === 'string' && c.agentId.startsWith('a:') ? c.agentId.slice(2) : '');
        if (sKey || c.agentId || c.label) {
          if (sKey) writerSessions.add(sKey);
          explicitEvents.push({ sessionKey: sKey || c.agentId || '', agentId: c.agentId || '', resourceId: c.resourceId || '', label: c.label || '',
            provider: c.provider || c.agent || '', op: c.op || 'write', tool: c.tool || '', at: firstValidTime(c.at, c.t, c.timestamp), call: c.call || '' });
        }
      }
    };
    ingest(fileNode.clashes, true); ingest(model.clashes, false);

    const linkEvents = [], linkSessions = new Set();
    for (const l of iterValues(model.links)) {
      if (!l || typeof l !== 'object') continue;
      const op = typeof l.op === 'string' ? l.op : '', direct = l.to === fileNode.id;
      const samePath = !(fileNode.outside && !fileNode.whole) && (l.path === filePath || l.what === filePath);
      if (!direct && !writerNodes.has(l.to) && !(samePath && (op === 'write' || op === 'edit'))) continue;
      const sKey = l.session || mapGet(model.nodes, l.from)?.owner || (typeof l.from === 'string' && l.from.startsWith('a:') ? l.from.slice(2) : l.from || '');
      if (!sKey) continue;
      if (!direct && !writerNodes.has(l.to)) {
        const toN = mapGet(model.nodes, l.to);
        if ((toN && Boolean(toN.outside) !== Boolean(fileNode.outside)) || (fileNode.outside && toN && !toN.whole) || (!fileNode.outside && ownerWs !== sessionMeta(sKey, model).ws)) continue;
      }
      if (op === 'write' || op === 'edit' || (direct && !op)) {
        linkSessions.add(sKey);
        linkEvents.push({ sessionKey: sKey, resourceId: l.to || '', op: op || 'write', tool: l.what && l.what !== filePath ? l.what : (l.tool || ''), at: firstValidTime(l.at, l.t), call: l.call || '', callerId: l.from || '' });
      }
    }
    const allSessions = new Set([...writerSessions, ...(linkSessions.size >= 2 ? linkSessions : []), ...explicitEvents.map(e => e.sessionKey).filter(Boolean)]);
    if (!hasExplicitClash && allSessions.size < 2) return [];

    const raw = [], seenKeys = new Set(), sessionsWithRows = new Set();
    const pushRow = row => {
      const key = row.sessionKey || row.agentId || row.label;
      if (!key) return;
      const meta = sessionMeta(row.sessionKey, model), dk = [key, row.call || '', row.op || 'write', row.at ?? ''].join('|');
      if (row.call && seenKeys.has(dk)) return;
      if (row.call) seenKeys.add(dk);
      sessionsWithRows.add(key);
      raw.push({ sessionKey: row.sessionKey || meta.session?.key || '', agentId: row.agentId || meta.agentId, resourceId: row.resourceId || '',
        label: row.label || meta.label, provider: row.provider || meta.provider, providerName: meta.providerName,
        op: row.op || 'write', tool: row.tool || '', at: validTime(row.at) ? row.at : null, path: filePath, callerId: row.callerId || meta.agentId });
    };
    for (const r of writerNodes.values()) {
      const sKey = r.owner || '', writes = (Array.isArray(r.access) ? r.access : []).filter(a => a && (a.op === 'write' || a.op === 'edit'));
      if (writes.length) for (const a of writes) pushRow({ sessionKey: sKey, resourceId: r.id, op: a.op, tool: a.tool || '', at: a.t, call: a.call || '', callerId: a.by || '' });
      else if (sKey) pushRow({ sessionKey: sKey, resourceId: r.id, op: 'write', at: validTime(r.last) ? r.last : null });
    }
    for (const ev of linkEvents) if (allSessions.has(ev.sessionKey)) pushRow(ev);
    for (const ev of explicitEvents) pushRow(ev);
    for (const sKey of allSessions) if (!sessionsWithRows.has(sKey)) pushRow({ sessionKey: sKey, op: 'write', at: validTime(sessionMeta(sKey, model).agent?.last) ? sessionMeta(sKey, model).agent.last : null });
    return raw.map((e, i) => ({ e, i })).sort((a, b) => {
      const x = a.e.at, y = b.e.at;
      if (x !== null && y !== null && x !== y) return x - y;
      if ((x !== null) !== (y !== null)) return x !== null ? -1 : 1;
      return a.e.sessionKey !== b.e.sessionKey ? (a.e.sessionKey < b.e.sessionKey ? -1 : 1) : a.i - b.i;
    }).map(x => x.e);
  }

  function MonitorPageInspector(P) {
    const E = root.MonitorEngine || nodeE, M = root.MonitorModel || nodeM, N = root.MonitorNav || nodeN, K = root.MonitorLookRegistry || nodeK;
    const { $, el, plural, setText, state, feed, view } = P;
    const callReadout = { context: '', choice: '', key: '', request: 0, pending: false, details: {} };
    const fileReadout = { context: '', revision: 0, request: 0, panel: null, edits: undefined, loading: false, permissionNeeded: false };
    const assetSurface = { id: '', editIndex: 0, el: null }, contextPeaks = new Map(), SESSION_PAGE = 30;
    const sessionReadout = { context: '', mode: 'conversation', content: null, loading: true, visible: SESSION_PAGE, panel: null, earlier: null, olderPending: false, lists: null, step: '' };
    const isReplay = () => typeof document !== 'undefined' && document.documentElement?.dataset?.replay === 'on';
    const isSession = n => n?.cls === 'agent' || n?.cls === 'subagent';
    const toolName = kind => (kind === 'grok' ? 'Grok Build' : kind === 'gemini' ? 'Gemini CLI' : N.providerName(kind));

    function backed(c) { const back = K.swatchBack(P.applied); if (back) { c.style.background = back; c.style.borderRadius = '3px'; } return c; }
    function swatchCanvas(size, draw) {
      const dpr = Math.min(Math.max(root.devicePixelRatio || 1, 2), 3), c = el('canvas');
      c.width = c.height = Math.round(size * dpr); c.style.width = c.style.height = size + 'px';
      const ctx = c.getContext('2d'); ctx.scale(dpr, dpr); draw(ctx); c.setAttribute('aria-hidden', 'true');
      return backed(c);
    }
    const icon = (key, color, size) => swatchCanvas(size, ctx => E.drawIcon(ctx, P.applied, key, color, size));
    const badge = (status, size) => swatchCanvas(size, ctx => E.drawBadge(ctx, M.STATES[status].shape, size / 2, size / 2, size * .3, P.applied.palette.state[status], K.swatchBack(P.applied) || P.applied.palette.panel, status === 'idle'));

    function followCall(node, rows) {
      const context = node ? JSON.stringify([state.scope, node.id]) : '';
      if (context !== callReadout.context) { callReadout.context = context; callReadout.choice = ''; }
      const row = rows.find(it => it.key === callReadout.choice) || rows[0];
      const key = row?.call ? JSON.stringify([context, row.session, row.call, row.sub, row.finished]) : '';
      if (key !== callReadout.key) {
        callReadout.key = key; callReadout.request++; callReadout.details = {};
        if (isReplay()) callReadout.pending = false;
        else {
          callReadout.pending = !!key;
          feed.post(key ? { type: 'call-details', request: callReadout.request, target: row.session, call: row.call, sub: row.sub, finished: row.finished, tool: row.tool?.split(' / ').pop() } : { type: 'call-details', target: null });
        }
      }
      return row;
    }
    feed.onCallDetails = m => {
      if (m.request !== callReadout.request || !callReadout.pending) return;
      callReadout.details = { input: m.input, output: m.output, presentation: m.presentation, permissionNeeded: m.state === 'permission-needed' }; callReadout.pending = false; renderInspector();
    };

    function activityField(label, text, kind, missing = 'Not recorded.') {
      const section = el('section', 'activity-field');
      if (label) section.append(el('h4', '', label));
      if (typeof text !== 'string' || !text) section.append(el('p', 'empty', text === null ? 'Hidden because it may contain credentials.' : text === '' ? 'No output.' : missing));
      else if (kind === 'diff') {
        const diff = el('pre', 'activity-text activity-diff');
        if (text.length > 65536) diff.textContent = text;
        else {
          // Consecutive lines share their inline styling. Keep all line breaks
          // without creating thousands of spans for a newly created file.
          let start = 0, style = '';
          for (let i = 0; i < text.length;) {
            const next = text.startsWith('@@', i) ? 'hunk' : text[i] === '+' ? 'added' : text[i] === '-' ? 'removed' : '';
            if (next !== style) {
              if (i > start) diff.append(el('span', style, text.slice(start, i)));
              start = i; style = next;
            }
            const end = text.indexOf('\n', i);
            if (end < 0) break;
            i = end + 1;
          }
          diff.append(el('span', style, text.slice(start)));
        }
        section.append(diff);
      } else if (['code', 'add', 'remove'].includes(kind)) section.append(el('pre', 'activity-text' + (kind === 'add' ? ' added' : kind === 'remove' ? ' removed' : ''), text));
      else section.append(el('div', 'activity-text', text));
      return section;
    }
    function renderLinksSection(links, cap) {
      const box = el('section', 'activity-field activity-results');
      box.append(el('h4', '', 'Returned URLs'));
      for (const r of cap ? links.slice(0, cap) : links) {
        const item = el('div', 'activity-result');
        if (r.title) item.append(el('strong', '', r.title));
        item.append(el('div', 'activity-url', r.url));
        if (r.snippet) item.append(el('p', '', r.snippet));
        box.append(item);
      }
      return box;
    }
    function inspectorButton(label, key, action, active) {
      const b = el('button', 'activity-button', label);
      b.type = 'button'; b.dataset.inspectorControl = key;
      if (active !== undefined) b.setAttribute('aria-pressed', String(active));
      b.addEventListener('click', action); return b;
    }
    function buildDrawerFiles(n, mode) {
      const files = (Array.isArray(n.drawerItems) ? n.drawerItems : []).map(id => P.model.nodes.get(id)).filter(Boolean);
      if (!files.length) return el('p', 'empty', 'No archived files in this folder.');
      const list = el('div', 'asset-drawer-list');
      for (const it of files) {
        const act = E.fileActivityOf ? E.fileActivityOf(it) : (it.writes ? 'edit' : it.reads ? 'read' : '');
        const counts = [it.writes && it.writes + 'w', it.reads && it.reads + 'r', it.searches && it.searches + 's'].filter(Boolean).join(', ');
        const row = el('button', 'asset-drawer-row' + (act === 'edit' ? ' edited' : ''));
        row.type = 'button';
        if (mode === 'surface') { row.dataset.surfaceControl = 'drawer-file'; row.dataset.fileId = it.id; row.title = 'Zoom in and inspect ' + it.label; }
        else { row.dataset.inspectorControl = 'drawer-file-' + it.id; row.title = 'Select ' + it.label; }
        row.append(el('span', 'asset-drawer-name', it.short || it.label), el('span', 'asset-drawer-meta', [act === 'edit' ? 'edited' : act || 'touched', counts].filter(Boolean).join(' · ')));
        row.addEventListener('click', () => (mode === 'surface' && typeof P.inspect === 'function' ? P.inspect(it.id, 'scene') : P.select(it.id, 'scene')));
        list.append(row);
      }
      return list;
    }

    function syncCards(panel, offset, articles) {
      const keep = new Set(articles);
      for (let i = panel.children.length - 1; i >= offset; i--) {
        const child = panel.children[i];
        if (!keep.has(child)) child.remove();
      }
      articles.forEach((article, i) => {
        const here = panel.children[offset + i];
        if (here !== article) panel.insertBefore(article, here || null);
      });
    }
    function renderFileHistory(edits, outside = false, replay = false, previous = null) {
      const panel = previous?.panel || el('div', 'activity-operation file-history');
      if (!previous) panel.append(el('h3', '', 'Edit history'));
      if (!edits?.length) {
        syncCards(panel, 1, []);
        panel.append(el('p', 'empty', outside ? 'The file is outside the workspace, and its path could not be kept. Only its name was recorded.'
          : replay ? 'Exact diffs are not stored in replay files.' : fileReadout.permissionNeeded ? 'Grant inspect.ondemand in Entomatica Settings → Add-ons to read edit history.' : edits === undefined ? 'Reading edits…' : edits === null ? 'The session record is unavailable.' : 'No edits were recorded for this file.'));
        return panel;
      }
      const known = new Map();
      previous?.edits?.forEach((edit, i) => {
        if (!known.has(edit.diff)) known.set(edit.diff, []);
        known.get(edit.diff).push({ edit, article: panel.children[i + 1] });
      });
      const articles = edits.map(edit => {
        const old = known.get(edit.diff)?.pop();
        if (old && sameRow(old.edit, edit)) return old.article;
        const article = el('article', 'activity-card'), heading = el('header', 'file-edit-heading');
        heading.append(el('h4', '', edit.label)); if (N.validTime(edit.at)) heading.append(stamp(edit.at));
        article.append(heading, activityField('', edit.diff, 'diff', 'Diff not recorded.')); return article;
      });
      syncCards(panel, 1, articles);
      return panel;
    }
    function followFile(node) {
      const context = node ? JSON.stringify([state.scope, node.id]) : '', revision = node?.writeRevision || 0, changed = fileReadout.context !== context;
      if (!changed && revision === fileReadout.revision) return;
      fileReadout.context = context; fileReadout.revision = revision; if (changed) fileReadout.permissionNeeded = false;
      const nameOnly = !!node?.outside && !node.whole, replay = isReplay();
      if (changed) { fileReadout.edits = replay ? null : undefined; fileReadout.panel = node ? renderFileHistory(fileReadout.edits, nameOnly, replay) : null; }
      fileReadout.loading = !!(node && !nameOnly && !replay);
      const request = ++fileReadout.request;
      if (!replay) feed.post(node && !nameOnly ? { type: 'file-history', target: node.id, request } : { type: 'file-history', target: null });
    }
    feed.onFileHistory = m => {
      if (!fileReadout.context || m.request !== fileReadout.request || (m.edits !== null && !Array.isArray(m.edits))) return;
      fileReadout.permissionNeeded = m.state === 'permission-needed';
      fileReadout.panel = renderFileHistory(m.edits, false, false, fileReadout);
      fileReadout.edits = m.edits; fileReadout.loading = false; renderInspector();
    };

    function sessionLists() {
      const { content, earlier, lists } = sessionReadout;
      if (lists && lists.content === content && lists.earlier === earlier) return lists;
      const join = kind => {
        const live = Array.isArray(content?.[kind]) ? content[kind] : [], old = earlier?.[kind];
        if (!old?.length) return live;
        const seen = new Set(live.map(it => it?.call).filter(Boolean));
        return live.concat(old.filter(it => !it?.call || !seen.has(it.call)));
      };
      return (sessionReadout.lists = { content, earlier, messages: join('messages'), commands: join('commands'), tools: join('tools') });
    }
    const sessionMore = () => (sessionReadout.earlier ? sessionReadout.earlier.more === true : sessionReadout.content?.more === true);
    function loadEarlier() { if (!sessionReadout.olderPending && sessionMore()) { sessionReadout.olderPending = true; feed.post({ type: 'session-older' }); renderInspector(); } }

    function renderFacts(facts) {
      if (!Array.isArray(facts) || !facts.length) return null;
      const dl = el('dl', 'insp-facts');
      for (const [label, value] of facts) {
        if (!label || value == null || value === '') continue;
        const item = el('div', 'insp-fact');
        item.append(el('dt', '', String(label)), el('dd', '', String(value)));
        dl.append(item);
      }
      return dl.childNodes.length ? dl : null;
    }

    function renderTextLists(lists) {
      if (!Array.isArray(lists) || !lists.length) return [];
      const sections = [];
      for (const list of lists) {
        const items = Array.isArray(list?.items) ? list.items.filter(item => typeof item === 'string' && item) : [];
        if (!items.length) continue;
        const sec = el('section', 'insp-list');
        if (list.title) sec.append(el('h3', '', list.title));
        const ul = el('ul', 'insp-list-items');
        for (const text of items) ul.append(el('li', '', text));
        sec.append(ul);
        sections.push(sec);
      }
      return sections;
    }

    function renderInspectorActions(n) {
      if (!n || typeof P.act !== 'function') return null;
      const target = N.act(n, P.model);
      if (!target) return null;
      const row = el('div', 'insp-actions');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', 'Actions');
      if (n.cls === 'agent' || n.cls === 'subagent') {
        row.append(inspectorButton('Focus in Entomatica', 'act-focus', () => P.act(n.id)));
      } else if (n.cls === 'resource' && n.file) {
        row.append(
          inspectorButton('Open File', 'act-open', () => P.act(n.id)),
          inspectorButton('View Diff', 'act-diff', () => P.act(n.id, { diff: true }))
        );
      } else if (n.cls === 'resource' && n.kind === 'url') {
        row.append(inspectorButton('Open URL', 'act-open', () => P.act(n.id)));
      } else if (n.cls === 'resource' && n.kind === 'file') {
        row.append(inspectorButton('Open Folder', 'act-open', () => P.act(n.id)));
      }
      return row.childNodes.length ? row : null;
    }

    function renderOperation(n, d) {
      const panel = el('div', 'activity-operation'), texts = isSession(n) ? [] : renderTextLists(d.lists), facts = isSession(n) ? null : renderFacts(d.facts);
      if (facts) panel.append(facts);
      panel.append(...texts);
      if (n.cls === 'stack') {
        followCall(null, []);
        if (!panel.childNodes.length) panel.append(el('p', 'empty', 'No folded items in this stack.'));
        return panel;
      }
      const observed = d.lists.flatMap(l => l.items).filter(it => typeof it !== 'string');
      const native = isSession(n) ? sessionLists().tools : [], more = isSession(n) && sessionMore(), reading = sessionReadout.olderPending;
      const known = new Set(observed.map(r => r.call));
      const rows = observed.sort((a, b) => b.at - a.at).concat(native.filter(it => it?.call && !known.has(it.call)).map(it => ({
        key: 'recorded:' + it.call, session: n.owner, sub: n.sub, call: it.call, tool: it.tool, member: it.title, finished: it.finished, at: N.validTime(it.at) ? it.at : undefined
      })));
      if (sessionReadout.step && !reading) {
        const idx = rows.findIndex(r => r.key === sessionReadout.step), before = idx >= 0 ? rows[idx + 1] : null;
        if (before && callReadout.context === JSON.stringify([state.scope, n.id])) callReadout.choice = before.key;
        sessionReadout.step = '';
      }
      const active = followCall(n, rows);
      const earlierBtn = key => { const b = inspectorButton(reading ? 'Reading the session record…' : 'Load earlier', 'earlier', () => { sessionReadout.step = key; loadEarlier(); }); b.disabled = reading; return b; };
      if (!active) {
        const src = n.cls === 'agent' && state.hub?.missingCapabilities?.includes?.('board.activity')
          ? 'Grant board.activity in Entomatica Settings → Add-ons to stream live tool activity.' : 'No tool activity was recorded for this selection.';
        if (!texts.length) panel.append(el('p', 'empty', src)); if (more) panel.append(earlierBtn('')); return panel;
      }
      const nav = el('div', 'activity-controls'), idx = rows.indexOf(active);
      for (const [key, label, nb] of [['earlier', 'Earlier', rows[idx + 1]], ['later', 'Later', rows[idx - 1]]]) {
        if (rows.length < 2 && !more) break;
        if (key === 'earlier' && !nb && more) { nav.append(earlierBtn(active.key)); continue; }
        const b = inspectorButton(label, key, () => { if (nb) { callReadout.choice = nb.key; renderInspector(); } }); b.disabled = !nb; nav.append(b);
      }
      if (nav.childNodes.length) panel.append(nav);
      const content = el('article', 'activity-card'), { input, output, presentation } = callReadout.details;
      const open = active.state === 'open', attempted = open || active.state?.startsWith('failed') || active.state === 'end not observed';
      const title = ({ file: attempted ? 'Requested file change' : 'File change', search: 'Web search', question: 'Question and answer', terminal: 'Shell command' })[presentation?.type]
        || active.tool || ({ read: 'Read', write: 'File change', search: 'Search' })[active.op] || 'Resource activity';
      content.append(el('h3', '', title));
      const detail = [active.member !== d.title ? active.member : '', !isSession(n) ? active.actor : ''].filter(Boolean).join('  ·  ');
      if (detail) content.append(el('p', 'activity-context', detail));
      const took = Number.isFinite(active.ms) ? active.ms : undefined;
      if (open || N.validTime(active.at)) {
        const line = el('p', 'activity-when');
        line.append(open ? stamp(active.at, { live: 'Running now' }) : stamp(took === undefined ? active.at : active.at - took, { ms: took }));
        content.append(line);
      }
      if (!open && (active.state?.startsWith('failed') || active.state === 'end not observed')) content.append(el('p', 'activity-outcome', active.state));
      if (callReadout.pending) content.append(el('p', 'empty', 'Reading the session record…'));
      else if (isReplay()) content.append(el('p', 'empty', 'Command and call payloads are not stored in replay files.'));
      else if (callReadout.details.permissionNeeded) content.append(el('p', 'empty', 'Grant inspect.ondemand in Entomatica Settings → Add-ons to inspect tool details.'));
      else {
        for (const s of presentation?.sections || []) content.append(activityField(s.label, s.text, s.kind));
        if (Array.isArray(presentation?.links) && presentation.links.length) content.append(renderLinksSection(presentation.links));
        if (input === undefined && !presentation?.sections?.some(s => ['File', 'Search query', 'Question'].includes(s.label))) content.append(activityField('Input', undefined, 'text', 'Input not recorded.'));
        if (output === undefined && !presentation?.links?.length && !presentation?.sections?.some(s => s.label === 'Recorded changes')) content.append(activityField('Result', undefined, 'text', 'Result not recorded.'));
        if (!presentation && input !== undefined) content.append(activityField('Input', input, 'code'));
        if (!presentation && output !== undefined) content.append(activityField('Result', output, 'code'));
      }
      panel.append(content); return panel;
    }

    // Transcript rows are flat records. Compare the fields directly so long
    // command output never needs a second serialized copy as a cache key.
    function sameRow(a, b) {
      if (a === b) return true;
      if (!a || !b) return false;
      for (const key in a) if (a[key] !== b[key]) return false;
      for (const key in b) if (a[key] !== b[key]) return false;
      return true;
    }
    function sameContent(a, b) {
      if (!a || b.reset || a.whole !== b.whole || a.more !== b.more) return false;
      return ['messages', 'commands', 'tools'].every(k =>
        a[k].length === b[k].length && a[k].every((row, i) => sameRow(row, b[k][i])));
    }
    function renderSession(n, d) {
      const { mode, content, visible, loading, earlier, olderPending: reading, panel: cached } = sessionReadout;
      const lists = sessionLists(), more = sessionMore(), waiting = n.wait?.why === 'question' ? 'Waiting for your answer' : n.wait?.why === 'permission' ? 'Waiting for approval' : '';
      const speaker = n.sub ? d.title : N.providerName(n.kind), calls = P.model.sessions.get(n.owner)?.calls;
      const isLive = (it, i) => it.output === undefined && !N.validTime(it.end) && ((typeof it.call === 'string' && !!calls?.has(it.call)) || (i === 0 && n.status === 'working'));
      const running = mode === 'terminal' ? lists.commands.slice(0, visible).map((it, i) => (isLive(it, i) ? 1 : 0)).join('') : '';
      if (mode !== 'tools' && cached?.mode === mode && cached.content === content && cached.visible === visible && cached.earlier === earlier &&
          cached.reading === reading && cached.loading === loading && cached.waiting === waiting && cached.speaker === speaker && cached.running === running) return cached.node;
      const reuse = cached?.mode === mode && cached.speaker === speaker && cached.waiting === waiting;
      const panel = reuse ? cached.node : el('div', 'activity-session'), cards = [];
      sessionReadout.panel = mode === 'tools' ? null : { mode, content, visible, earlier, reading, loading, waiting, speaker, running, node: panel, cards };
      if (!reuse) {
        const controls = el('div', 'activity-controls');
        for (const [m, name] of [['conversation', 'Conversation'], ['terminal', 'Terminal'], ['tools', 'Tool activity']]) controls.append(inspectorButton(name, m, () => { sessionReadout.mode = m; renderInspector(); }, mode === m));
        panel.append(controls);
        if (waiting) panel.append(el('p', 'activity-outcome', waiting));
      }
      if (mode === 'tools') { panel.append(renderOperation(n, d)); return panel; }
      followCall(null, []);
      const terminal = mode === 'terminal', items = terminal ? lists.commands : lists.messages;
      const earlierPart = () => (reading ? el('p', 'empty', 'Reading the session record…') : inspectorButton(terminal ? 'Load earlier commands' : 'Load earlier messages', 'show-older', loadEarlier));
      const first = waiting ? 2 : 1;
      // The transcript is newest first. Reuse only this panel's visible rows,
      // including repeated lines and commands whose output hasn't changed.
      const previous = new Map();
      if (reuse) {
        for (const card of cached.cards) {
          const key = terminal ? card.it.call ?? card.it.command : card.it.text;
          if (!previous.has(key)) previous.set(key, []);
          previous.get(key).push(card);
        }
      }
      if (!items.length) {
        syncCards(panel, first, []);
        panel.append(el('p', 'empty', loading ? 'Reading the session record…'
          : isReplay() ? (terminal ? 'Terminal transcripts are not stored in replay files.' : 'Conversation transcripts are not stored in replay files.')
          : !content && n.cls === 'subagent' ? 'No separate session record is available for this subagent.'
          : more ? (terminal ? 'No shell commands' : 'No conversation') + ' in the part of the session read so far.'
          : terminal ? 'No shell commands were recorded.' : 'No conversation was recorded.'));
        if (more && !loading) panel.append(earlierPart());
        return panel;
      }
      for (const [i, it] of items.slice(0, visible).entries()) {
        const live = terminal && isLive(it, i);
        const old = previous.get(terminal ? it.call ?? it.command : it.text)?.pop();
        let article = old && old.live === live && sameRow(it, old.it) ? old.article : null;
        if (!article) {
          article = el('article', 'activity-card');
          if (live || N.validTime(it.at)) { article.classList.add('stamped'); article.append(stamp(it.at, live ? { live: 'Running now' } : { end: it.end })); }
          if (terminal) article.append(activityField('Command', it.command, 'code', 'Command not recorded.'), activityField('Output', it.output, 'code', live ? 'No output yet.' : 'Output not recorded.'));
          else article.append(activityField(it.role === 'user' ? (n.sub ? 'Prompt' : 'You') : speaker, it.text, 'text'));
        }
        cards.push({ it, live, article });
      }
      syncCards(panel, first, cards.map(card => card.article));
      if (items.length > visible) panel.append(inspectorButton(terminal ? 'Show older commands' : 'Show older messages', 'show-older', () => { sessionReadout.visible += SESSION_PAGE; renderInspector(); }));
      else if (more) panel.append(earlierPart());
      else if (content?.whole === false && !earlier) panel.append(el('p', 'empty', 'Showing the most recent part of this session.'));
      return panel;
    }

    const sessionMsg = m => m.id === watched && m.id === state.selected && Array.isArray(m.messages) && Array.isArray(m.commands) && Array.isArray(m.tools);
    feed.onSessionContent = m => {
      if (!sessionMsg(m)) return;
      if (sameContent(sessionReadout.content, m)) return;
      const first = sessionReadout.loading; sessionReadout.content = m; sessionReadout.loading = false;
      if (m.reset === true) { sessionReadout.earlier = null; sessionReadout.olderPending = false; sessionReadout.step = ''; }
      if (first && thinkingBox && (m.messages.length || m.commands.length)) thinkingBox.open = false;
      renderInspector();
    };
    feed.onSessionOlder = m => {
      if (!sessionMsg(m) || !sessionReadout.olderPending) return;
      const had = sessionReadout.earlier || { messages: [], commands: [], tools: [] };
      sessionReadout.earlier = { messages: had.messages.concat(m.messages), commands: had.commands.concat(m.commands), tools: had.tools.concat(m.tools), more: m.more === true };
      sessionReadout.olderPending = false; if (sessionReadout.mode !== 'tools') sessionReadout.visible += SESSION_PAGE;
      renderInspector();
    };

    /* ---------- on-asset 3D inspection surface ---------- */

    function ensureAssetSurface() {
      if (assetSurface.el) return assetSurface.el;
      const stage = P.canvas?.parentElement || document.querySelector('.stage');
      if (!stage) return null;
      const s = el('section', 'asset-surface');
      s.id = 'asset-surface'; s.hidden = true; s.setAttribute('aria-label', 'Inspected 3D resource details');
      s.addEventListener('wheel', e => e.stopPropagation(), { passive: true });
      s.addEventListener('pointerdown', e => e.stopPropagation());
      s.addEventListener('dblclick', e => e.stopPropagation());
      stage.append(s); return (assetSurface.el = s);
    }
    const isAssetSurfaceOpen = () => !!(assetSurface.id && assetSurface.el && !assetSurface.el.hidden);
    function closeAssetSurface(opts = {}) {
      const wasOpen = !!assetSurface.id; assetSurface.id = ''; assetSurface.editIndex = 0;
      if (assetSurface.el) { assetSurface.el.hidden = true; assetSurface.el.replaceChildren(); delete assetSurface.el.dataset.assetId; delete assetSurface.el.dataset.assetKind; delete assetSurface.el.dataset.loading; }
      if (opts.zoomOut !== false) view.zoomOut({ instant: !!opts.instant });
      else if (wasOpen || view.inspected) { view.setInspected(''); if (!opts.keepSaved) view.inspectSavedCamera = null; }
    }
    function positionAssetSurface() {
      const s = assetSurface.el;
      if (!s || s.hidden || !assetSurface.id || !s.parentElement) return;
      const sw = s.parentElement.clientWidth || view.width || 640, sh = s.parentElement.clientHeight || view.height || 480;
      const box = typeof view.nodeScreenBox === 'function' ? view.nodeScreenBox(assetSurface.id) : null;
      const pw = s.offsetWidth || Math.min(430, sw - 24), ph = s.offsetHeight || 220;
      s.style.left = Math.round(Math.max(10, Math.min(sw - pw - 10, (box ? box.x : sw / 2) - pw / 2))) + 'px';
      s.style.top = Math.round(Math.max(40, Math.min(sh - ph - 10, (box ? box.y : sh / 2) - ph * .42))) + 'px';
    }
    function surfaceButton(label, key, action, title) {
      const b = el('button', 'asset-surface-btn', label); b.type = 'button'; b.dataset.surfaceControl = key;
      if (title) b.title = title; b.addEventListener('click', action); return b;
    }
    function renderAssetSurface() {
      if (!assetSurface.id) return;
      const surface = ensureAssetSurface(); if (!surface) return;
      const n = P.model.nodes.get(assetSurface.id);
      if (!n || n.folded) { closeAssetSurface({ zoomOut: false }); return; }
      const activeEl = surface.contains(document.activeElement) ? document.activeElement : null;
      const focusedCtrl = activeEl?.dataset?.surfaceControl || '', focusedFile = activeEl?.dataset?.fileId || '';
      const d = N.describe(n, P.model, true), v = view.visual(n), replay = isReplay(), accent = v.folderColor || v.color || 'var(--accent)';
      surface.hidden = false; surface.dataset.assetId = n.id; surface.dataset.assetKind = n.cls === 'resource' ? (n.file ? 'file' : n.kind) : n.cls;
      surface.style.setProperty('--asset-accent', accent); surface.style.setProperty('--asset-color', v.color || accent);

      const header = el('header', 'asset-surface-head'), titleWrap = el('div', 'asset-surface-title'), nameRow = el('div', 'asset-surface-name-row'), badges = el('div', 'asset-surface-pills');
      nameRow.append(el('h3', '', n.cls === 'resource' && n.file ? (n.short || d.title) : d.title));
      const addPill = (text, cls, color) => { if (!text) return; const p = el('span', 'asset-pill' + (cls ? ' ' + cls : ''), text); if (color) p.style.setProperty('--pill-color', color); badges.append(p); };
      addPill(d.className, 'asset-pill-cat', v.color);
      if (n.cls === 'resource' && n.drawer) { addPill(plural(n.count || 0, 'file', 'files')); if (n.editedCount) addPill(n.editedCount + ' edited', 'asset-pill-act', E.FILE_ACTIVITY?.edit?.color); addPill(n.drawerOpen ? 'Expanded in 3D' : 'Collapsed'); }
      else if (n.cls === 'resource' && n.kind === 'file') {
        if (v.folder) addPill(v.folder === '.' ? 'root' : v.folder, 'asset-pill-folder', v.folderColor);
        if (v.fileType && E.FILE_TYPES?.[v.fileType]) addPill(E.FILE_TYPES[v.fileType].name, 'asset-pill-type');
        if (v.activity && E.FILE_ACTIVITY?.[v.activity]) addPill(E.FILE_ACTIVITY[v.activity].name, 'asset-pill-act', v.color);
      } else if (n.cls === 'tool') {
        const k = n.toolClass && E.TOOL_KINDS?.[n.toolClass]; if (k) addPill(k.name, 'asset-pill-type', k.color);
        addPill(plural(n.calls, 'call', 'calls') + (n.failed ? ' · ' + n.failed + ' failed' : ''));
      } else if (n.cls === 'mcp') { addPill(plural(n.ports.size, 'port', 'ports')); addPill(plural(n.calls, 'call', 'calls')); }
      titleWrap.append(nameRow, badges);

      const actions = el('div', 'asset-surface-actions');
      if (n.drawer && typeof P.toggleDrawer === 'function') actions.append(surfaceButton(n.drawerOpen ? 'Collapse' : 'Expand', 'drawer-toggle', () => P.toggleDrawer(n.drawerKey, { force: !n.drawerOpen }), n.drawerOpen ? 'Collapse folder in 3D' : 'Fan out files in 3D'));
      if (typeof P.act === 'function' && N.act(n, P.model)) actions.append(surfaceButton('Open', 'open', () => P.act(n.id), 'Open in Entomatica (Ctrl+Enter)'));
      actions.append(surfaceButton('×', 'close', () => { closeAssetSurface({ zoomOut: true, instant: !!P.reducedMotion }); P.canvas?.focus?.(); }, 'Zoom back out (Esc)'));
      header.append(icon(v.mesh, v.color, 26), titleWrap, actions);

      const body = el('div', 'asset-surface-body');
      let loading = false;
      if (n.cls === 'resource' && n.drawer) body.append(buildDrawerFiles(n, 'surface'));
      else if (n.cls === 'resource' && n.file) {
        const clashes = clashTimeline(n, P.model); if (clashes.length) body.append(renderClashTimeline(clashes));
        if (n.outside && !n.whole) body.append(el('p', 'empty', 'Outside the workspace — only its file name was recorded.'));
        else if (replay) body.append(el('p', 'empty', 'Exact diffs are not stored in replay files.'));
        else if (fileReadout.loading && fileReadout.edits === undefined) { loading = true; body.append(el('p', 'asset-loading', 'Loading file diff…')); }
        else if (Array.isArray(fileReadout.edits) && fileReadout.edits.length) {
          const edits = fileReadout.edits;
          assetSurface.editIndex = Math.max(0, Math.min(assetSurface.editIndex, edits.length - 1));
          const idx = assetSurface.editIndex, edit = edits[idx], bar = el('div', 'asset-step-bar'), meta = el('span', 'asset-step-meta');
          meta.append(el('strong', '', edit.label || 'Edit')); if (N.validTime(edit.at)) meta.append(' · ', stamp(edit.at));
          bar.append(meta);
          if (edits.length > 1) {
            const nav = el('div', 'asset-step-nav');
            const prev = surfaceButton('‹ Earlier', 'edit-earlier', () => { if (assetSurface.editIndex + 1 < edits.length) { assetSurface.editIndex++; renderAssetSurface(); } }); prev.disabled = idx + 1 >= edits.length;
            const next = surfaceButton('Later ›', 'edit-later', () => { if (assetSurface.editIndex > 0) { assetSurface.editIndex--; renderAssetSurface(); } }); next.disabled = idx <= 0;
            nav.append(prev, el('span', 'asset-step-count', (idx + 1) + ' / ' + edits.length), next); bar.append(nav);
          }
          body.append(bar, activityField('', edit.diff, 'diff', 'Diff not recorded.'));
        } else {
          const summary = n.reads || n.searches ? [n.reads && 'Read ' + n.reads + '×', n.searches && 'Searched ' + n.searches + '×'].filter(Boolean).join(' · ') + ' (no edits recorded)'
            : fileReadout.permissionNeeded ? 'Grant inspect.ondemand in Entomatica Settings → Add-ons to read edit history.' : fileReadout.edits === null ? 'The session record is unavailable.' : 'No edits were recorded for this file.';
          body.append(el('p', 'empty', summary));
        }
        const accesses = Array.isArray(n.access) ? n.access.slice().reverse().slice(0, 8) : [];
        if (accesses.length && (!Array.isArray(fileReadout.edits) || !fileReadout.edits.length)) {
          const list = el('ul', 'asset-access-list');
          for (const a of accesses) {
            const li = el('li', 'asset-access-row'); li.append(el('span', 'asset-access-op asset-op-' + (a.op || 'unknown'), a.op || 'touch'));
            if (a.tool) li.append(el('span', 'asset-access-tool', a.tool)); if (N.validTime(a.t)) li.append(stamp(a.t)); list.append(li);
          }
          body.append(list);
        }
      } else if (n.cls === 'stack') {
        const items = P.model.foldedIn(n).slice().sort((a, b) => b.last - a.last);
        if (!items.length) body.append(el('p', 'empty', 'No folded items remembered.'));
        else { const list = el('div', 'asset-stack-list'); for (const it of items.slice(0, 20)) list.append(surfaceButton(it.short || it.label, 'stack-item', () => { closeAssetSurface({ zoomOut: true, instant: !!P.reducedMotion }); P.select(it.id, 'scene'); }, it.label)); body.append(list); }
      } else {
        if (n.cls === 'mcp' && n.ports.size) { const ports = el('div', 'asset-ports'); for (const [name, port] of n.ports) ports.append(el('span', 'asset-port' + (port.open ? ' open' : '') + (port.failed ? ' failed' : ''), name + ' · ' + port.calls)); body.append(ports); }
        if (n.cls === 'resource' && !n.file && n.members?.size) { const m = el('div', 'asset-ports'); for (const [name] of [...n.members.entries()].sort((a, b) => b[1].last - a[1].last).slice(0, 12)) m.append(el('span', 'asset-port', name)); body.append(m); }
        const rows = d.lists.flatMap(l => l.items).filter(it => typeof it !== 'string').sort((a, b) => b.at - a.at), active = followCall(n, rows);
        if (!active) body.append(el('p', 'empty', 'No call activity was recorded for this resource.'));
        else {
          const idx = rows.indexOf(active), bar = el('div', 'asset-step-bar'), meta = el('span', 'asset-step-meta'), open = active.state === 'open', took = Number.isFinite(active.ms) ? active.ms : undefined;
          meta.append(el('strong', '', active.tool || active.op || 'Call')); if (active.member && active.member !== d.title) meta.append(' · ', active.member);
          if (open || N.validTime(active.at)) meta.append(' · ', open ? stamp(active.at, { live: 'Running now' }) : stamp(took === undefined ? active.at : active.at - took, { ms: took }));
          bar.append(meta);
          if (rows.length > 1) {
            const nav = el('div', 'asset-step-nav'), earlier = rows[idx + 1], later = rows[idx - 1];
            const prev = surfaceButton('‹ Earlier', 'call-earlier', () => { if (earlier) { callReadout.choice = earlier.key; renderInspector(); } }); prev.disabled = !earlier;
            const next = surfaceButton('Later ›', 'call-later', () => { if (later) { callReadout.choice = later.key; renderInspector(); } }); next.disabled = !later;
            nav.append(prev, el('span', 'asset-step-count', (idx + 1) + ' / ' + rows.length), next); bar.append(nav);
          }
          body.append(bar);
          if (!open && (active.state?.startsWith('failed') || active.state === 'end not observed')) body.append(el('p', 'activity-outcome', active.state));
          if (replay) body.append(el('p', 'empty', 'Command and call payloads are not stored in replay files.'));
          else if (callReadout.details.permissionNeeded) body.append(el('p', 'empty', 'Grant inspect.ondemand in Entomatica Settings → Add-ons to inspect tool details.'));
          else if (callReadout.pending) { loading = true; body.append(el('p', 'asset-loading', 'Loading details…')); }
          else {
            const { input, output, presentation } = callReadout.details;
            for (const s of presentation?.sections || []) body.append(activityField(s.label, s.text, s.kind));
            if (Array.isArray(presentation?.links) && presentation.links.length) body.append(renderLinksSection(presentation.links, 8));
            if (!presentation && input !== undefined) body.append(activityField('Input', input, 'code'));
            if (!presentation && output !== undefined) body.append(activityField('Result', output, 'code'));
            if (!presentation && input === undefined && output === undefined) body.append(el('p', 'empty', 'No recorded payload for this call.'));
          }
        }
      }
      if (loading) surface.dataset.loading = 'true'; else delete surface.dataset.loading;
      surface.replaceChildren(header, body);
      if (focusedCtrl) {
        const cands = [...surface.querySelectorAll('[data-surface-control]')];
        (cands.find(e => e.dataset.surfaceControl === focusedCtrl && (!focusedFile || e.dataset.fileId === focusedFile) && !e.disabled) || cands.find(e => e.dataset.surfaceControl === 'close'))?.focus({ preventScroll: true });
      }
      tick(); positionAssetSurface();
    }
    function openAssetSurface(id) {
      const n = id ? P.model.nodes.get(id) : null;
      if (!n || n.folded || isSession(n)) return false;
      if (assetSurface.id !== id) assetSurface.editIndex = 0;
      assetSurface.id = id; renderAssetSurface(); return true;
    }

    /* ---------- summary, clash timeline & main inspector ---------- */

    function renderInspector() { drawInspector(); if (assetSurface.id) renderAssetSurface(); tick(); }
    const NOW_WORDS = { working: 'Working now', needs: 'Waiting for you' };
    function sessionWhen(n) {
      if (!N.validTime(n.since)) return null;
      const line = el('p', 'insp-when'), name = (M.STATES[n.status] || M.STATES.rest).name;
      line.append(stamp(n.since, NOW_WORDS[n.status] ? { live: NOW_WORDS[n.status] } : { prefix: name.charAt(0).toUpperCase() + name.slice(1) }));
      return line;
    }
    function formatContextText(s) {
      if (!s.context && !s.contextMax) return '—';
      const used = formatTokens(s.context), max = formatTokens(s.contextMax);
      let t = used && max ? used + ' / ' + max + (s.contextRate !== null ? ' (' + s.contextRate + '%)' : '') : used ? used + ' tokens' : 'limit ' + max;
      if (s.contextPeak && (!s.context || s.contextPeak > s.context)) t += ' · peak ' + formatTokens(s.contextPeak);
      return t;
    }
    let summary = null;
    function renderSessionSummary(n) {
      const pk = JSON.stringify([state.scope, n.id]), curCtx = Number.isSafeInteger(n.context) && n.context > 0 ? n.context : 0;
      const prevPeak = contextPeaks.get(pk) || 0, peak = Math.max(prevPeak, curCtx);
      if (peak > prevPeak) { if (contextPeaks.size >= 200) contextPeaks.delete(contextPeaks.keys().next().value); contextPeaks.set(pk, peak); }
      const mNow = P.model?.now, liveNow = validTime(mNow) && Math.abs(Date.now() - mNow) < 864e5 ? Date.now() : undefined;
      const facts = { ...(curCtx > 0 && { context: curCtx }), ...(Number.isSafeInteger(n.contextMax) && n.contextMax > 0 && { contextMax: n.contextMax }), ...(peak > 0 && { contextPeak: peak }), ...(liveNow !== undefined && { now: liveNow }) };
      const lists = sessionLists(), content = sessionReadout.content ? { ...sessionReadout.content, messages: lists.messages, commands: lists.commands, tools: lists.tools } : null;
      const s = summarizeSession(n, P.rawModel || P.model, facts, content);
      const items = [
        ['duration', 'Duration', s.durationText || '—', false], ['turns', 'Turns', String(s.turns), false],
        ['calls', 'Calls', s.calls + (s.openCalls > 0 ? ' (' + s.openCalls + ' open)' : ''), false],
        ['failed', 'Failed', s.failedCalls + (s.calls > 0 ? ' (' + s.failureRate + '%)' : ''), s.failedCalls > 0],
        ['subagents', 'Subagents', String(s.subagents), false], ['context', 'Context', formatContextText(s), s.contextRate !== null && s.contextRate >= 85]
      ];
      if (summary && summary.files.length === s.topFiles.length && summary.files.every((f, i) => sameRow(f, s.topFiles[i]))) {
        items.forEach(([, , value, warn], i) => {
          const cell = summary.grid.children[i].lastChild;
          setText(cell, value);
          if (warn) cell.dataset.warn = 'true'; else delete cell.dataset.warn;
        });
        return summary.box;
      }
      const box = el('section', 'inspector-summary');
      box.setAttribute('aria-label', 'Session summary');
      const grid = el('div', 'summary-grid');
      summary = { box, grid, files: s.topFiles };
      for (const [stat, label, value, warn] of items) {
        const cell = el('div', 'summary-item');
        cell.dataset.stat = stat;
        const val = el('span', 'summary-value', value);
        if (warn) val.dataset.warn = 'true';
        cell.append(el('span', 'summary-label', label), val);
        grid.append(cell);
      }
      box.append(grid);
      if (s.topFiles.length) {
        const fw = el('div', 'summary-files');
        fw.append(el('span', 'summary-label', 'Top files'));
        const list = el('ul', 'summary-file-list');
        for (const f of s.topFiles.slice(0, 3)) {
          const chip = el('li', 'summary-file');
          chip.title = f.path + ' (' + f.reads + ' read, ' + f.writes + ' write)';
          chip.append(el('span', 'summary-file-name', f.name), el('span', 'summary-file-count', '×' + f.touches));
          list.append(chip);
        }
        fw.append(list); box.append(fw);
      }
      return box;
    }
    function renderClashTimeline(entries) {
      const panel = el('section', 'clash-timeline');
      panel.setAttribute('aria-label', 'Clash timeline'); panel.append(el('h3', '', 'Clash timeline'));
      const list = el('ol', 'clash-list');
      entries.forEach((entry, idx) => {
        const li = el('li', 'clash-item');
        const who = entry.providerName && !entry.label.toLowerCase().startsWith(entry.providerName.toLowerCase()) ? entry.providerName + ' · ' + entry.label : (entry.label || entry.providerName || entry.sessionKey);
        const b = el('button', 'clash-jump');
        b.type = 'button'; b.dataset.inspectorControl = 'clash-' + idx; if (entry.agentId) b.dataset.sessionTarget = entry.agentId;
        const canSelect = !!entry.agentId && (!P.model?.nodes || (typeof P.model.nodes.has === 'function' ? P.model.nodes.has(entry.agentId) : !!mapGet(P.model.nodes, entry.agentId)));
        b.disabled = !canSelect; b.title = canSelect ? 'Select ' + who + (entry.tool ? ' (' + entry.tool + ')' : '') : 'Session is no longer in the scene';
        b.addEventListener('click', () => {
          if (!canSelect || typeof P.select !== 'function') return;
          if (view?.isolated != null && typeof P.setIsolated === 'function') { const t = mapGet(P.model?.nodes, entry.agentId); if (t && t.col !== view.isolated) P.setIsolated(false); }
          P.select(entry.agentId, 'scene');
        });
        const meta = el('span', 'clash-meta');
        meta.append(el('span', 'clash-op', entry.op));
        if (N.validTime(entry.at)) meta.append(stamp(entry.at));
        b.append(el('span', 'clash-who', who), meta);
        li.append(b); list.append(li);
      });
      panel.append(list); return panel;
    }
    function renderDrawerInspector(n) {
      const panel = el('div', 'activity-operation drawer-inspector'), controls = el('div', 'activity-controls');
      if (typeof P.toggleDrawer === 'function') controls.append(inspectorButton(n.drawerOpen ? 'Collapse in 3D' : 'Expand in 3D', 'drawer-toggle', () => P.toggleDrawer(n.drawerKey, { force: !n.drawerOpen }), !!n.drawerOpen));
      panel.append(controls, buildDrawerFiles(n, 'inspector')); return panel;
    }
    let header = null;
    function inspectorHeader(n, d) {
      const v = view.visual(n);
      const caption = n.cls === 'agent' ? [N.providerName(n.kind), n.space || n.root].filter(Boolean).join(' · ') : n.cls === 'subagent' ? [d.className, N.providerName(N.providerOf(n, P.model)), d.stateName].join(' · ') : d.className;
      const title = (n.cls === 'agent' && n.title) || d.title;
      const fields = { id: n.id, caption, title, mesh: v.mesh, color: v.color, look: P.applied, ratio: root.devicePixelRatio,
        status: isSession(n) ? n.status : null, since: isSession(n) ? n.since : null };
      if (header && sameRow(header.fields, fields)) return header.head;
      const head = el('div', 'insp-head'), names = el('div');
      names.append(el('p', 'insp-class', caption), el('h2', '', title));
      const since = isSession(n) ? sessionWhen(n) : null; if (since) names.append(since);
      head.append(icon(v.mesh, v.color, 34), names);
      const actions = renderInspectorActions(n); if (actions) head.append(actions);
      header = { fields, head };
      return head;
    }
    function drawInspector() {
      const box = $('inspector'), n = P.model.nodes.get(state.selected);
      followFile(n?.cls === 'resource' && n.file ? n : null);
      const focused = box.contains(document.activeElement) ? document.activeElement.dataset.inspectorControl : '';
      const sCtx = isSession(n) ? JSON.stringify([state.scope, n.id]) : '';
      if (sCtx !== sessionReadout.context) {
        summary = null;
        Object.assign(sessionReadout, { context: sCtx, content: null, loading: canWatchSession(n), visible: SESSION_PAGE, panel: null, lists: null, earlier: null, olderPending: false, step: '', mode: n?.wait?.why === 'question' ? 'tools' : 'conversation' });
      }
      if (!n) { header = null; followCall(null, []); box.replaceChildren(el('h2', '', 'Inspector'), el('p', 'empty', 'Select a node to see what happened.')); return; }
      const d = N.describe(n, P.model, state.expanded === n.id), head = inspectorHeader(n, d);
      const refocus = () => { if (focused) [...box.querySelectorAll('[data-inspector-control]')].find(e => e.dataset.inspectorControl === focused)?.focus({ preventScroll: true }); };
      const updateParts = (mid, tail) => {
        const parts = mid ? [head, mid, tail] : [head, tail];
        if (box.children.length === parts.length) {
          parts.forEach((part, i) => { if (box.children[i] !== part) box.children[i].replaceWith(part); });
        }
        else box.replaceChildren(...parts);
        refocus();
      };
      if (n.cls === 'resource' && n.drawer) { followCall(null, []); box.replaceChildren(head, renderDrawerInspector(n)); refocus(); return; }
      if (n.cls === 'resource' && n.file) { followCall(null, []); const clashes = clashTimeline(n, P.model); updateParts(clashes.length ? renderClashTimeline(clashes) : null, fileReadout.panel); return; }
      updateParts(n.cls === 'agent' ? renderSessionSummary(n) : null, isSession(n) ? renderSession(n, d) : renderOperation(n, d));
    }

    /* ---------- timestamps & thinking ---------- */

    function stamp(at, extra = {}) {
      const t = el('time', 'stamp');
      if (N.validTime(at)) { t.dataset.at = String(at); t.dateTime = new Date(at).toISOString(); }
      if (N.validTime(extra.end)) t.dataset.end = String(extra.end);
      if (Number.isFinite(extra.ms) && extra.ms >= 0) t.dataset.ms = String(extra.ms);
      if (extra.live) t.dataset.live = extra.live;
      if (extra.prefix) t.dataset.prefix = extra.prefix;
      paint(t, Date.now()); return t;
    }
    const num = v => (v === undefined ? undefined : Number(v));
    function paint(t, now) {
      const d = t.dataset, at = num(d.at), text = N.when(at, P.times, now, { live: d.live, end: num(d.end), ms: num(d.ms), prefix: d.prefix });
      if (t.textContent !== text) t.textContent = text;
      if (t.hidden !== !text) t.hidden = !text;
      if (t.timeSettings !== P.times) {
        t.timeSettings = P.times;
        const title = N.fullTime(at, P.times); if (t.title !== title) t.title = title;
      }
    }
    let ticker = null;
    function tick() {
      const now = Date.now(), all = document.querySelectorAll('.side time.stamp, #asset-surface time.stamp');
      for (const t of all) paint(t, now);
      const moving = [...all].some(t => t.dataset.at !== undefined && ((t.dataset.live && P.times.style !== 'off') || P.times.style === 'age' || P.times.style === 'time-and-age'));
      if (moving && ticker === null) ticker = setInterval(tick, 1000);
      else if (!moving && ticker !== null) { clearInterval(ticker); ticker = null; }
    }

    const THINKING_STATES = ['recorded', 'unrecorded', 'none', 'not-yet', 'ended', 'gone', 'unreadable', 'permission-needed'];
    const AGENT_ID = /^a:[a-z]+:[A-Za-z0-9_-]{1,128}$/, SUBAGENT_ID = /^s:(?:claude|codex|grok|antigravity|gemini):[A-Za-z0-9_-]{1,128}:[A-Za-z0-9_-]{1,128}$/;
    const THINKING_KINDS = ['claude', 'codex', 'grok', 'antigravity', 'gemini'];
    function canWatchSession(n) {
      return isSession(n) && !isReplay() && THINKING_KINDS.includes(N.providerOf(n, P.model)) && typeof n.id === 'string' && (n.cls === 'subagent' ? SUBAGENT_ID : AGENT_ID).test(n.id);
    }
    let thinkingBox = null, thinkingStatus = null, thinkingList = null, watched = '', watchedScope = null, watchedKind = '';
    function buildThinking() {
      const box = el('details'); box.id = 'thinking'; box.open = true; box.hidden = true; box.setAttribute('aria-label', 'Thinking');
      thinkingStatus = el('p', 'hint'); thinkingList = el('ol', 'thoughts');
      box.append(el('summary', '', 'Thinking'), thinkingStatus, thinkingList); $('inspector').after(box); thinkingBox = box;
    }
    function followThinking(from) {
      if (!thinkingBox) return;
      const n = state.selected ? P.model.nodes.get(state.selected) : null, want = canWatchSession(n) ? n.id : '';
      if (want === watched && (!want || watchedScope === state.scope)) return;
      watched = want; watchedScope = state.scope; watchedKind = want ? N.providerOf(n, P.model) : '';
      thinkingList.replaceChildren();
      if (want) {
        feed.post({ type: 'thinking', target: { class: n.cls, id: want }, content: true, ...(n.cls === 'subagent' && from === 'scene' && { immediate: true }) });
        setText(thinkingStatus, watchedKind === 'claude' ? 'Reading this session\'s transcript…' : 'Reading this session\'s record…'); thinkingBox.hidden = false;
      } else { if (!isReplay()) feed.post({ type: 'thinking', target: null }); setText(thinkingStatus, ''); thinkingBox.hidden = true; }
    }
    function cleanThinking(m) {
      if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !THINKING_STATES.includes(m.state) || typeof m.whole !== 'boolean' || !Array.isArray(m.thoughts) || m.thoughts.length > 40) return null;
      const okInt = v => Number.isSafeInteger(v) && v >= 0;
      if (!okInt(m.recorded) || !okInt(m.unrecorded) || !okInt(m.more)) return null;
      const thoughts = [];
      for (const x of m.thoughts) {
        if (!x || typeof x !== 'object' || Array.isArray(x) || typeof x.text !== 'string' || !x.text || x.text.length > 12000) return null;
        if (x.at !== null && !validTime(x.at)) return null;
        thoughts.push({ at: x.at, text: x.text });
      }
      return { id: m.id, state: m.state, recorded: m.recorded, unrecorded: m.unrecorded, more: m.more, whole: m.whole, thoughts };
    }
    function thinkingLine(m, kind) {
      const claude = kind === 'claude', codex = kind === 'codex';
      const endOnly = m.whole ? '' : claude ? ' Only the end of the transcript was read.' : ' Only the end of the record was read.';
      if (m.state === 'recorded') return plural(m.recorded, 'thought', 'thoughts') + ' recorded.' + (m.more > 0 ? (m.thoughts.length === 1 ? ' Only the newest is shown.' : ' The newest ' + m.thoughts.length + ' are shown.') : '') + (m.unrecorded > 0 ? ' ' + m.unrecorded + ' more left no text.' : '') + endOnly;
      if (m.state === 'unrecorded') {
        if (claude) return 'Claude thought ' + plural(m.unrecorded, 'time', 'times') + ' here, and Claude Code recorded no text for it. It records the text for a session started with --thinking-display summarized.' + endOnly;
        if (codex) return 'Codex reasoned ' + plural(m.unrecorded, 'time', 'times') + ' here and kept no readable text for it. It keeps a summary only when its reasoning summaries are on (model_reasoning_summary), and not for every step.' + endOnly;
        return toolName(kind) + ' reasoned ' + plural(m.unrecorded, 'time', 'times') + ' here and kept no readable text for it.' + endOnly;
      }
      if (m.state === 'none') {
        if (claude) return m.whole ? 'No thinking in this session yet.' : 'No thinking in the last part of the transcript. Only its end was read.';
        if (codex) return m.whole ? 'No reasoning in this session yet.' : 'No reasoning in the last part of the record. Only its end was read.';
        return m.whole ? 'No thinking text in this session\'s record yet.' : 'No thinking text in the last part of the record. Only its end was read.';
      }
      if (m.state === 'not-yet') return claude ? 'This session\'s transcript is not written yet.' : 'This session\'s record was not found on disk. It is looked for again.';
      if (m.state === 'ended') return 'This session has ended.';
      if (m.state === 'unreadable') return claude ? 'This session\'s transcript could not be read. It is tried again.' : 'This session\'s record could not be read. It is tried again.';
      if (m.state === 'permission-needed') return 'Grant inspect.ondemand in Entomatica Settings → Add-ons to read session thinking.';
      return 'Entomatica has no active session record for this node yet.';
    }
    function showThoughts(thoughts) {
      const items = thinkingList.children;
      if (items.length === thoughts.length && thoughts.every((x, i) => {
        const tm = items[i].querySelector('time'), tx = items[i].querySelector('.thought-text');
        return (tm ? tm.dataset.at : '') === (x.at === null ? '' : String(x.at)) && tx?.textContent === x.text;
      })) return;
      thinkingList.replaceChildren(...thoughts.map(x => { const li = el('li'); if (x.at !== null) li.append(stamp(x.at)); li.append(el('p', 'thought-text', x.text)); return li; }));
      tick();
    }
    feed.onThinking = msg => {
      try {
        const m = cleanThinking(msg);
        if (!m || !watched || m.id !== watched) return;
        setText(thinkingStatus, thinkingLine(m, watchedKind));
        showThoughts(m.state === 'recorded' ? m.thoughts : []);
        if (sessionReadout.loading) { sessionReadout.loading = false; renderInspector(); }
      } catch {}
    };

    return { renderInspector, followThinking, buildThinking, icon, badge, backed, tick, toolName, summarizeSession, clashTimeline, openAssetSurface, closeAssetSurface, positionAssetSurface, isAssetSurfaceOpen };
  }

  MonitorPageInspector.summarizeSession = summarizeSession;
  MonitorPageInspector.clashTimeline = clashTimeline;
  if (inNode) module.exports = MonitorPageInspector; else root.MonitorPageInspector = MonitorPageInspector;
})(typeof window === 'undefined' ? globalThis : window);
