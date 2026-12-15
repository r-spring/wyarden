/* Wyarden 3D monitor, the page: the side panel. The inspector (what the selected node did: a session's conversation,
 * terminal and tool activity, a call's input and result, a file's edit history), the times written on it, and under
 * it the selected session's thinking.
 *
 * Split from page.js, which calls MonitorPageInspector once, where this section stood, with P, what the page's parts share;
 * it gives back what the page and the other parts call. Nothing here runs before that call.
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const nodeE = inNode ? require('./engine.js') : null;
  const nodeM = inNode ? require('./model.js') : null;
  const nodeN = inNode ? require('./nav.js') : null;
  const nodeK = inNode ? require('./looks.js') : null;

  const validTime = t => typeof t === 'number' && Number.isFinite(t) && Math.abs(t) <= 8.64e15;
  const nonNegInt = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
  const posInt = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null);
  const firstValidTime = (...vals) => { for (const v of vals) if (validTime(v)) return v; return null; };
  const firstNonNegInt = (...vals) => { for (const v of vals) { const n = nonNegInt(v); if (n !== null) return n; } return null; };
  const firstPosInt = (...vals) => { for (const v of vals) { const n = posInt(v); if (n !== null) return n; } return null; };
  const iterValues = col => (!col ? [] : typeof col.values === 'function' ? col.values() : Array.isArray(col) ? col : typeof col === 'object' ? Object.values(col) : []);
  const iterEntries = col => (!col ? [] : typeof col.entries === 'function' ? col.entries() : Array.isArray(col) ? col.entries() : typeof col === 'object' ? Object.entries(col) : []);
  const mapGet = (col, key) => (!col || !key ? undefined : typeof col.get === 'function' ? col.get(key) : typeof col === 'object' && Object.prototype.hasOwnProperty.call(col, key) ? col[key] : undefined);

  function formatTokens(n) {
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (n >= 1000) return Math.round(n / 1000) + 'k';
    return String(Math.round(n));
  }

  function formatSpan(ms) {
    const N = root.MonitorNav || nodeN;
    if (N && typeof N.span === 'function') return N.span(ms);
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
    if (typeof node.kind === 'string' && node.kind && typeof node.session === 'string' && node.session) {
      return node.kind + ':' + node.session;
    }
    if (typeof node.id === 'string' && node.id.startsWith('a:')) return node.id.slice(2);
    for (const s of iterValues(model?.sessions)) {
      if (s && s.agentId === node.id) return s.key || '';
    }
    return '';
  }

  const isFileNode = r => !!r && r.cls === 'resource' && (r.file === true || (r.kind === 'file' && !String(r.label || r.group || '').endsWith('/')));

  function earliestActivity(session, content) {
    let best = null;
    const consider = t => { if (validTime(t) && (best === null || t < best)) best = t; };
    for (const c of iterValues(session?.calls)) consider(c?.t);
    for (const c of Array.isArray(session?.history) ? session.history : []) {
      consider(validTime(c?.t) && Number.isFinite(c?.ms) && c.ms >= 0 ? c.t - c.ms : c?.t);
    }
    for (const m of Array.isArray(content?.messages) ? content.messages : []) consider(m?.at);
    for (const c of Array.isArray(content?.commands) ? content.commands : []) consider(c?.at);
    for (const t of Array.isArray(content?.tools) ? content.tools : []) consider(t?.at);
    return best;
  }

  function countTurns(node, session, facts, content, calls) {
    const explicit = firstNonNegInt(facts?.turns, facts?.turnCount, content?.turns, content?.turnCount,
      node?.turns, node?.turnCount, session?.turns, session?.turnCount);
    if (explicit !== null) return explicit;
    if (Array.isArray(content?.messages) && content.messages.length) {
      const userCount = content.messages.filter(m => m && m.role === 'user').length;
      if (userCount > 0) return userCount;
      if (content.messages.some(m => m && (m.role === 'assistant' || typeof m.text === 'string'))) return 1;
    }
    if (typeof node?.turn === 'string' && node.turn.trim()) {
      const match = /^(?:[a-z]{1,4}-?)?(\d{1,3})$/i.exec(node.turn.trim());
      return match ? Number(match[1]) : 1;
    }
    if (session?.turnOpen || node?.outcome || calls > 0) return 1;
    return 0;
  }

  function countSessionCalls(node, session, content) {
    const explicit = nonNegInt(node?.calls);
    if (explicit !== null) return explicit;
    if (session) {
      const ids = new Set();
      let extra = 0;
      for (const [id] of iterEntries(session.calls)) if (id) ids.add(id); else extra++;
      for (const c of Array.isArray(session.history) ? session.history : []) {
        if (c?.call) ids.add(c.call); else extra++;
      }
      return ids.size + extra;
    }
    if (content) {
      const ids = new Set();
      let extra = 0;
      for (const item of [...(Array.isArray(content.tools) ? content.tools : []), ...(Array.isArray(content.commands) ? content.commands : [])]) {
        if (item?.call) ids.add(item.call); else extra++;
      }
      return ids.size + extra;
    }
    return 0;
  }

  function countFailedCalls(node, session, content) {
    const explicit = nonNegInt(node?.failed);
    if (explicit !== null) return explicit;
    if (Array.isArray(session?.failures)) return session.failures.length;
    if (Array.isArray(session?.history)) return session.history.filter(c => c && c.ok === false).length;
    if (Array.isArray(content?.tools)) {
      return content.tools.filter(t => t && (t.ok === false || t.failed === true || (typeof t.state === 'string' && t.state.startsWith('failed')))).length;
    }
    return 0;
  }

  function countSubagents(node, model, session, sessionKey, facts) {
    if (node?.cls === 'subagent') return 0;
    const seen = new Set();
    for (const id of session?.nodes || []) {
      const n = mapGet(model?.nodes, id);
      if (n && n.cls === 'subagent') seen.add(id);
    }
    for (const n of iterValues(model?.nodes)) {
      if (n && n.cls === 'subagent' && (!sessionKey || n.owner === sessionKey)) seen.add(n.id);
    }
    if (seen.size > 0) return seen.size;
    return firstNonNegInt(facts?.subagents, node?.subagents) ?? 0;
  }

  function collectTopFiles(node, model, sessionKey, limit = 5) {
    const byKey = new Map();
    const countedNodeIds = new Set();
    const upsert = (key, id, path, initReads, initWrites, initTouches, last) => {
      if (!path || path.endsWith('/')) return null;
      let entry = byKey.get(key);
      if (!entry) {
        const name = path.slice(path.lastIndexOf('/') + 1) || path;
        entry = { id: id || '', path, name, touches: 0, reads: 0, writes: 0, last: 0 };
        byKey.set(key, entry);
      }
      if (!entry.id && id) entry.id = id;
      entry.reads += initReads;
      entry.writes += initWrites;
      entry.touches += initTouches;
      if (validTime(last) && last > entry.last) entry.last = last;
      return entry;
    };

    for (const r of iterValues(model?.nodes)) {
      if (!isFileNode(r)) continue;
      if (sessionKey && r.owner && r.owner !== sessionKey) continue;
      if (sessionKey && !r.owner && node?.id && !String(r.id || '').includes(sessionKey)) continue;
      const path = String(r.group || r.label || r.path || '');
      const reads = nonNegInt(r.reads) || 0, writes = nonNegInt(r.writes) || 0;
      const searches = nonNegInt(r.searches) || 0, unknowns = nonNegInt(r.unknowns) || 0;
      const touches = posInt(r.touches) ?? (reads + writes + searches + unknowns);
      if (touches <= 0) continue;
      const entry = upsert(r.id || path, r.id, path, reads, writes, touches, r.last);
      if (entry && r.short) entry.name = String(r.short);
      if (r.id) countedNodeIds.add(r.id);
    }

    for (const link of iterValues(model?.links)) {
      if (!link || typeof link !== 'object') continue;
      const fromNode = mapGet(model?.nodes, link.from);
      const linkSession = link.session || fromNode?.owner || '';
      if (sessionKey && linkSession && linkSession !== sessionKey) continue;
      if (sessionKey && !linkSession && link.from !== node?.id) continue;
      const target = mapGet(model?.nodes, link.to);
      if (target) {
        if (!isFileNode(target) || countedNodeIds.has(target.id)) continue;
      } else {
        if (link.kind && link.kind !== 'touch') continue;
        if (link.kind !== 'touch' && link.op !== 'read' && link.op !== 'write' && link.op !== 'edit') continue;
      }
      const path = String(target?.group || target?.label || link.path || link.what || link.to || '');
      if (!path || path.endsWith('/')) continue;
      const op = link.op === 'edit' ? 'write' : link.op;
      const reads = op === 'read' ? 1 : 0, writes = op === 'write' ? 1 : 0;
      upsert(target?.id || path, target?.id || '', path, reads, writes, 1, link.t);
    }

    return [...byKey.values()]
      .filter(f => f.touches > 0)
      .sort((a, b) => b.touches - a.touches || b.writes - a.writes || b.last - a.last || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .slice(0, limit)
      .map(({ id, path, name, touches, reads, writes }) => ({ id, path, name, touches, reads, writes }));
  }

  /** Compute a local summary of an agent/session node from the already-loaded model, facts, and content. */
  function summarizeSession(node, model, facts, content) {
    if (!node || typeof node !== 'object') {
      return { durationMs: null, durationText: '', startedAt: null, endedAt: null, ended: false,
        turns: 0, calls: 0, openCalls: 0, failedCalls: 0, failureRate: 0, subagents: 0,
        context: null, contextMax: null, contextPeak: null, contextRate: null, topFiles: [] };
    }
    const sessionKey = sessionKeyOf(node, model);
    const session = sessionKey ? mapGet(model?.sessions, sessionKey) || null : null;

    const startedAt = firstValidTime(node.startedAt, node.started, session?.startedAt, session?.started,
      facts?.startedAt, facts?.started, node.first, earliestActivity(session, content), node.since);
    const explicitEnd = firstValidTime(node.endedAt, node.ended,
      session?.ended && session?.endedAt > 0 ? session.endedAt : undefined, facts?.endedAt, facts?.ended);
    const ended = !!(session?.ended || node.status === 'done' || explicitEnd !== null);
    let endAt = null;
    if (ended) {
      endAt = explicitEnd ?? firstValidTime(node.last, model?.now, node.since);
    } else {
      const modelNow = validTime(model?.now) ? model.now : null;
      const nodeLast = validTime(node.last) ? node.last : null;
      endAt = firstValidTime(facts?.now, content?.now);
      if (endAt === null && startedAt !== null) {
        if (modelNow !== null && modelNow > startedAt) endAt = modelNow;
        else if (nodeLast !== null && nodeLast > startedAt) endAt = nodeLast;
        else if (startedAt < 1e12 && modelNow !== null) endAt = modelNow;
        else endAt = Date.now();
      }
    }
    const endedAt = ended ? endAt : null;
    const durationMs = startedAt !== null && endAt !== null ? Math.max(0, endAt - startedAt) : null;
    const durationText = durationMs !== null ? formatSpan(durationMs) : '';

    const openCalls = nonNegInt(node.open) ?? (session?.calls && typeof session.calls.size === 'number' ? session.calls.size : 0);
    const calls = countSessionCalls(node, session, content);
    const failedCalls = countFailedCalls(node, session, content);
    const failureRate = calls > 0 ? Math.min(100, Math.round((failedCalls / calls) * 100)) : failedCalls > 0 ? 100 : 0;
    const turns = countTurns(node, session, facts, content, calls);
    const subagents = countSubagents(node, model, session, sessionKey, facts);

    const context = firstPosInt(facts?.context, node.context, content?.context);
    const contextMax = firstPosInt(facts?.contextMax, node.contextMax, content?.contextMax);
    const explicitPeak = firstPosInt(facts?.contextPeak, node.contextPeak, session?.contextPeak, content?.contextPeak) ?? 0;
    const contextPeak = Math.max(explicitPeak, context || 0) || null;
    const contextRate = context !== null && contextMax !== null && contextMax > 0
      ? Math.round((context / contextMax) * 100)
      : null;

    const topFiles = collectTopFiles(node, model, sessionKey);
    return { durationMs, durationText, startedAt, endedAt, ended, turns, calls, openCalls, failedCalls, failureRate,
      subagents, context, contextMax, contextPeak, contextRate, topFiles };
  }

  function sessionMeta(sessionKey, model) {
    const N = root.MonitorNav || nodeN;
    const session = sessionKey ? mapGet(model?.sessions, sessionKey) || null : null;
    const agent = session?.agentId ? mapGet(model?.nodes, session.agentId) : mapGet(model?.nodes, 'a:' + sessionKey);
    const agentId = agent?.id || session?.agentId || (sessionKey ? 'a:' + sessionKey : '');
    const provider = agent?.kind || session?.kind || (sessionKey.includes(':') ? sessionKey.split(':')[0] : '');
    const providerName = N && typeof N.providerName === 'function' ? N.providerName(provider) : (provider || 'agent');
    const title = typeof agent?.title === 'string' ? agent.title.trim() : '';
    const rootName = typeof agent?.root === 'string' ? agent.root.trim() : '';
    const space = typeof agent?.space === 'string' ? agent.space.trim() : '';
    const label = title || rootName || space || (typeof agent?.label === 'string' ? agent.label.trim() : '') || sessionKey;
    const ws = typeof agent?.ws === 'string' ? agent.ws : '';
    return { session, agent, agentId, provider, providerName, label, ws };
  }

  /** List sessions that wrote/touched a clashing file in chronological order for one-click jump. */
  function clashTimeline(fileNode, model) {
    if (!fileNode || typeof fileNode !== 'object' || !model || typeof model !== 'object') return [];
    if (fileNode.cls && fileNode.cls !== 'resource') return [];
    if (fileNode.cls === 'resource' && fileNode.kind && fileNode.kind !== 'file') return [];
    const filePath = String(fileNode.group || fileNode.label || fileNode.path || '');
    if (!filePath || (filePath.endsWith('/') && fileNode.file !== true)) return [];

    const ownerMeta = fileNode.owner ? sessionMeta(fileNode.owner, model) : { ws: '' };
    const ownerWs = ownerMeta.ws;
    const writerNodes = new Map();
    const writerSessions = new Set();
    const explicitEvents = [];
    let hasExplicitClash = false;

    const addWriterNode = r => {
      if (!r || typeof r !== 'object') return;
      if (r.id) writerNodes.set(r.id, r);
      if (r.owner) writerSessions.add(r.owner);
    };

    for (const arc of iterValues(model.arcs)) {
      if (!arc || (arc.a !== fileNode.id && arc.b !== fileNode.id)) continue;
      hasExplicitClash = true;
      addWriterNode(mapGet(model.nodes, arc.a));
      addWriterNode(mapGet(model.nodes, arc.b));
    }

    const expectedWriterKey = (fileNode.outside ? '(outside)' : ownerWs) + '|' + filePath;
    for (const [key, who] of iterEntries(model.writers)) {
      if (!who) continue;
      let holdsNode = false;
      for (const [, resId] of iterEntries(who)) if (resId === fileNode.id) { holdsNode = true; break; }
      if (!holdsNode && key !== expectedWriterKey) continue;
      const entries = [...iterEntries(who)];
      if (entries.length < 2 && !holdsNode) continue;
      for (const [sKey, resId] of entries) {
        if (sKey) writerSessions.add(sKey);
        addWriterNode(mapGet(model.nodes, resId));
      }
    }

    if (!(fileNode.outside && !fileNode.whole)) {
      for (const r of iterValues(model.nodes)) {
        if (!isFileNode(r)) continue;
        if (String(r.group || r.label || r.path || '') !== filePath) continue;
        if (Boolean(r.outside) !== Boolean(fileNode.outside)) continue;
        if (fileNode.outside && (!fileNode.whole || !r.whole)) continue;
        if (!fileNode.outside) {
          const rWs = r.owner ? sessionMeta(r.owner, model).ws : '';
          if (ownerWs !== rWs) continue;
        }
        const wrote = (nonNegInt(r.writes) || 0) > 0 || (Array.isArray(r.access) && r.access.some(a => a && (a.op === 'write' || a.op === 'edit')));
        if (wrote) addWriterNode(r);
      }
    }

    const ingestClashSource = (source, attached) => {
      for (const c of iterValues(source)) {
        if (!c || typeof c !== 'object') continue;
        const cPath = String(c.path || c.file || '');
        const matches = attached || c.fileId === fileNode.id || c.nodeId === fileNode.id ||
          (typeof c.id === 'string' && fileNode.id && c.id.includes(fileNode.id)) ||
          (cPath && cPath === filePath);
        if (!matches) continue;
        hasExplicitClash = true;
        if (Array.isArray(c.sessions)) {
          for (const sKey of c.sessions) {
            if (typeof sKey !== 'string' || !sKey) continue;
            writerSessions.add(sKey);
            const rId = 'r:' + sKey + ':' + (fileNode.outside ? 'outside:' : 'file:') + filePath;
            addWriterNode(mapGet(model.nodes, rId));
          }
        }
        if (Array.isArray(c.writers)) ingestClashSource(c.writers, true);
        const sKey = c.sessionKey || c.session || (typeof c.agentId === 'string' && c.agentId.startsWith('a:') ? c.agentId.slice(2) : '');
        if (sKey || c.agentId || c.label) {
          if (sKey) writerSessions.add(sKey);
          explicitEvents.push({
            sessionKey: sKey || c.agentId || '',
            agentId: c.agentId || '',
            resourceId: c.resourceId || '',
            label: c.label || '',
            provider: c.provider || c.agent || '',
            op: c.op || 'write',
            tool: c.tool || '',
            at: firstValidTime(c.at, c.t, c.timestamp),
            call: c.call || ''
          });
        }
      }
    };
    ingestClashSource(fileNode.clashes, true);
    ingestClashSource(model.clashes, false);

    const linkEvents = [];
    const linkSessions = new Set();
    for (const link of iterValues(model.links)) {
      if (!link || typeof link !== 'object') continue;
      const op = typeof link.op === 'string' ? link.op : '';
      const direct = link.to === fileNode.id;
      const samePath = !(fileNode.outside && !fileNode.whole) && (link.path === filePath || link.what === filePath);
      if (!direct && !writerNodes.has(link.to) && !(samePath && (op === 'write' || op === 'edit'))) continue;
      const fromNode = mapGet(model.nodes, link.from);
      const sKey = link.session || fromNode?.owner || (typeof link.from === 'string' && link.from.startsWith('a:') ? link.from.slice(2) : link.from || '');
      if (!sKey) continue;
      if (!direct && !writerNodes.has(link.to)) {
        const toNode = mapGet(model.nodes, link.to);
        if (toNode && Boolean(toNode.outside) !== Boolean(fileNode.outside)) continue;
        if (fileNode.outside && toNode && !toNode.whole) continue;
        if (!fileNode.outside && ownerWs !== sessionMeta(sKey, model).ws) continue;
      }
      if (op === 'write' || op === 'edit' || (direct && !op)) {
        linkSessions.add(sKey);
        linkEvents.push({
          sessionKey: sKey,
          resourceId: link.to || '',
          op: op || 'write',
          tool: link.what && link.what !== filePath ? link.what : (link.tool || ''),
          at: firstValidTime(link.at, link.t),
          call: link.call || '',
          callerId: link.from || ''
        });
      }
    }

    const allSessions = new Set([...writerSessions, ...(linkSessions.size >= 2 ? linkSessions : [])]);
    for (const ev of explicitEvents) if (ev.sessionKey) allSessions.add(ev.sessionKey);
    if (linkSessions.size >= 2) {
      for (const sKey of linkSessions) writerSessions.add(sKey);
    }
    if (!hasExplicitClash && allSessions.size < 2) return [];

    const raw = [];
    const seenKeys = new Set();
    const sessionsWithRows = new Set();
    const pushRow = row => {
      const key = row.sessionKey || row.agentId || row.label;
      if (!key) return;
      const meta = sessionMeta(row.sessionKey, model);
      const dedupeKey = [key, row.call || '', row.op || 'write', row.at ?? ''].join('|');
      if (row.call && seenKeys.has(dedupeKey)) return;
      if (row.call) seenKeys.add(dedupeKey);
      sessionsWithRows.add(key);
      raw.push({
        sessionKey: row.sessionKey || meta.session?.key || '',
        agentId: row.agentId || meta.agentId,
        resourceId: row.resourceId || '',
        label: row.label || meta.label,
        provider: row.provider || meta.provider,
        providerName: meta.providerName,
        op: row.op || 'write',
        tool: row.tool || '',
        at: validTime(row.at) ? row.at : null,
        path: filePath,
        callerId: row.callerId || meta.agentId
      });
    };

    for (const r of writerNodes.values()) {
      const sKey = r.owner || '';
      const writes = (Array.isArray(r.access) ? r.access : []).filter(a => a && (a.op === 'write' || a.op === 'edit'));
      if (writes.length) {
        for (const a of writes) {
          pushRow({ sessionKey: sKey, resourceId: r.id, op: a.op, tool: a.tool || '', at: a.t, call: a.call || '', callerId: a.by || '' });
        }
      } else if (sKey) {
        pushRow({ sessionKey: sKey, resourceId: r.id, op: 'write', at: validTime(r.last) ? r.last : null });
      }
    }

    for (const ev of linkEvents) {
      if (!allSessions.has(ev.sessionKey)) continue;
      pushRow(ev);
    }
    for (const ev of explicitEvents) pushRow(ev);

    for (const sKey of allSessions) {
      if (sessionsWithRows.has(sKey)) continue;
      const meta = sessionMeta(sKey, model);
      pushRow({ sessionKey: sKey, op: 'write', at: validTime(meta.agent?.last) ? meta.agent.last : null });
    }

    return raw
      .map((entry, idx) => ({ entry, idx }))
      .sort((a, b) => {
        const atA = a.entry.at, atB = b.entry.at;
        if (atA !== null && atB !== null && atA !== atB) return atA - atB;
        if (atA !== null && atB === null) return -1;
        if (atA === null && atB !== null) return 1;
        if (a.entry.sessionKey !== b.entry.sessionKey) return a.entry.sessionKey < b.entry.sessionKey ? -1 : 1;
        return a.idx - b.idx;
      })
      .map(x => x.entry);
  }

function MonitorPageInspector(P) {
  'use strict';
  const E = root.MonitorEngine || nodeE, M = root.MonitorModel || nodeM, N = root.MonitorNav || nodeN;
  const K = root.MonitorLookRegistry || nodeK;      // looks.js: the list of looks, what a look may set on the page, the switchers
  const { $, el, plural, setText, state, feed, view, collectorStep } = P;
  const callReadout = { context: '', choice: '', key: '', request: 0, pending: false, details: {} };
  const fileReadout = { context: '', revision: 0, request: 0, panel: null, edits: undefined, loading: false };
  const assetSurface = { id: '', editIndex: 0, el: null };
  const contextPeaks = new Map();
  const SESSION_PAGE = 30;                 // show older recorded entries on request, keeping live redraws small
  /* `content` is the newest part of the session's record, which the host keeps current. `earlier` is the parts before it,
     read one at a time when the owner asks: {messages, commands, tools, more}, where `more` says the record has yet another. */
  const sessionReadout = { context: '', mode: 'conversation', content: null, loading: true, visible: SESSION_PAGE, panel: null,
    earlier: null, olderPending: false, lists: null, step: '' };

  function styled(node, props) {
    if (node && node.style && props) Object.assign(node.style, props);
    return node;
  }

  /* ---------- the inspector ---------- */

  function icon(key, color, size) {
    const dpr = Math.min(Math.max(root.devicePixelRatio || 1, 2), 3);
    const c = el('canvas'); c.width = c.height = Math.round(size * dpr); c.style.width = c.style.height = size + 'px';
    const ctx = c.getContext('2d'); ctx.scale(dpr, dpr);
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
    const dpr = Math.min(Math.max(root.devicePixelRatio || 1, 2), 3);
    const c = el('canvas'), look = P.applied; c.width = c.height = Math.round(size * dpr); c.style.width = c.style.height = size + 'px';
    const ctx = c.getContext('2d'); ctx.scale(dpr, dpr);
    E.drawBadge(ctx, M.STATES[status].shape, size / 2, size / 2, size * .3, look.palette.state[status], K.swatchBack(look) || look.palette.panel);
    c.setAttribute('aria-hidden', 'true');
    return backed(c);
  }
  const isReplay = () => typeof document !== 'undefined' && document.documentElement?.dataset?.replay === 'on';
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
      callReadout.details = {};
      if (isReplay()) {
        callReadout.pending = false;
      } else {
        callReadout.pending = !!key;
        feed.post(key
          ? { type: 'call-details', request: callReadout.request, target: row.session, call: row.call, sub: row.sub,
            finished: row.finished, tool: row.tool?.split(' / ').pop() }
          : { type: 'call-details', target: null });
      }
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
        const cls = line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : '';
        diff.append(el('span', cls, line));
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

  function renderFileHistory(edits, outside = false, replay = false) {
    const panel = el('div', 'activity-operation file-history');
    panel.append(el('h3', '', 'Edit history'));
    if (!edits?.length) {
      panel.append(el('p', 'empty', outside ? 'The file is outside the workspace, and its path could not be kept. Only its name was recorded.' :
        replay ? 'Exact diffs are not stored in replay files.' :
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
    const replay = isReplay();
    if (changed) {
      fileReadout.edits = replay ? null : undefined;
      fileReadout.panel = node ? renderFileHistory(fileReadout.edits, nameOnly, replay) : null;
    }
    fileReadout.loading = !!(node && !nameOnly && !replay);
    const request = ++fileReadout.request;
    if (!replay) feed.post(node && !nameOnly ? { type: 'file-history', target: node.id, request } : { type: 'file-history', target: null });
  }

  feed.onFileHistory = message => {
    if (!fileReadout.context || message.request !== fileReadout.request ||
        (message.edits !== null && !Array.isArray(message.edits))) return;
    fileReadout.edits = message.edits;
    fileReadout.loading = false;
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
      const idx = rows.findIndex(row => row.key === sessionReadout.step);
      const before = idx >= 0 ? rows[idx + 1] : null;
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
    else if (isReplay()) content.append(el('p', 'empty', 'Command and call payloads are not stored in replay files.'));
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
        isReplay() ? (terminal ? 'Terminal transcripts are not stored in replay files.' : 'Conversation transcripts are not stored in replay files.') :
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

  /* ---------- on-asset 3D inspection surface (loaded only on double-click during zoom-in) ---------- */

  function ensureAssetSurface() {
    if (assetSurface.el) return assetSurface.el;
    const stage = P.canvas?.parentElement || document.querySelector('.stage');
    if (!stage) return null;
    const surface = el('section', 'asset-surface');
    surface.id = 'asset-surface';
    surface.hidden = true;
    surface.setAttribute('aria-label', 'Inspected 3D resource details');
    surface.addEventListener('wheel', e => e.stopPropagation(), { passive: true });
    surface.addEventListener('pointerdown', e => e.stopPropagation());
    surface.addEventListener('dblclick', e => e.stopPropagation());
    stage.append(surface);
    assetSurface.el = surface;
    return surface;
  }

  function isAssetSurfaceOpen() {
    return !!(assetSurface.id && assetSurface.el && !assetSurface.el.hidden);
  }

  function closeAssetSurface(opts = {}) {
    const wasOpen = !!assetSurface.id;
    assetSurface.id = '';
    assetSurface.editIndex = 0;
    if (assetSurface.el) {
      assetSurface.el.hidden = true;
      assetSurface.el.replaceChildren();
      delete assetSurface.el.dataset.assetId;
      delete assetSurface.el.dataset.assetKind;
      delete assetSurface.el.dataset.loading;
    }
    if (opts.zoomOut !== false) {
      view.zoomOut({ instant: !!opts.instant });
    } else if (wasOpen || view.inspected) {
      view.setInspected('');
      if (!opts.keepSaved) view.inspectSavedCamera = null;
    }
  }

  function positionAssetSurface() {
    const surface = assetSurface.el;
    if (!surface || surface.hidden || !assetSurface.id) return;
    const stage = surface.parentElement;
    if (!stage) return;
    const stageW = stage.clientWidth || view.width || 640;
    const stageH = stage.clientHeight || view.height || 480;
    const box = typeof view.nodeScreenBox === 'function' ? view.nodeScreenBox(assetSurface.id) : null;
    const panelW = surface.offsetWidth || Math.min(430, stageW - 24);
    const panelH = surface.offsetHeight || 220;
    const cx = box ? box.x : stageW / 2;
    const cy = box ? box.y : stageH / 2;
    const left = Math.round(Math.max(10, Math.min(stageW - panelW - 10, cx - panelW / 2)));
    const top = Math.round(Math.max(40, Math.min(stageH - panelH - 10, cy - panelH * .42)));
    surface.style.left = left + 'px';
    surface.style.top = top + 'px';
  }

  function surfaceButton(label, key, action, title) {
    const button = el('button', 'asset-surface-btn', label);
    button.type = 'button';
    button.dataset.surfaceControl = key;
    if (title) button.title = title;
    button.addEventListener('click', action);
    return button;
  }

  function renderAssetSurface() {
    if (!assetSurface.id) return;
    const surface = ensureAssetSurface();
    if (!surface) return;
    const n = P.model.nodes.get(assetSurface.id);
    if (!n || n.folded) { closeAssetSurface({ zoomOut: false }); return; }

    const activeEl = surface.contains(document.activeElement) ? document.activeElement : null;
    const focusedCtrl = activeEl?.dataset?.surfaceControl || '';
    const focusedFile = activeEl?.dataset?.fileId || '';

    const d = N.describe(n, P.model, true);
    const v = view.visual(n);
    const replay = document.documentElement.dataset.replay === 'on';
    const accent = v.folderColor || v.color || 'var(--accent)';

    surface.hidden = false;
    surface.dataset.assetId = n.id;
    surface.dataset.assetKind = n.cls === 'resource' ? (n.file ? 'file' : n.kind) : n.cls;
    surface.style.setProperty('--asset-accent', accent);
    surface.style.setProperty('--asset-color', v.color || accent);

    const header = el('header', 'asset-surface-head');
    const titleWrap = el('div', 'asset-surface-title');
    const nameRow = el('div', 'asset-surface-name-row');
    nameRow.append(el('h3', '', n.cls === 'resource' && n.file ? (n.short || d.title) : d.title));
    const badges = el('div', 'asset-surface-pills');
    const addPill = (text, cls, color) => {
      if (!text) return;
      const pill = el('span', 'asset-pill' + (cls ? ' ' + cls : ''), text);
      if (color) pill.style.setProperty('--pill-color', color);
      badges.append(pill);
    };
    addPill(d.className, 'asset-pill-cat', v.color);
    if (n.cls === 'resource' && n.drawer) {
      addPill(plural(n.count || 0, 'file', 'files'));
      if (n.editedCount) addPill(n.editedCount + ' edited', 'asset-pill-act', E.FILE_ACTIVITY?.edit?.color);
      addPill(n.drawerOpen ? 'Expanded in 3D' : 'Collapsed');
    } else if (n.cls === 'resource' && n.kind === 'file') {
      if (v.folder) addPill(v.folder === '.' ? 'root' : v.folder, 'asset-pill-folder', v.folderColor);
      if (v.fileType && E.FILE_TYPES?.[v.fileType]) addPill(E.FILE_TYPES[v.fileType].name, 'asset-pill-type');
      if (v.activity && E.FILE_ACTIVITY?.[v.activity]) addPill(E.FILE_ACTIVITY[v.activity].name, 'asset-pill-act', v.color);
    } else if (n.cls === 'tool') {
      const kind = n.toolClass && E.TOOL_KINDS?.[n.toolClass];
      if (kind) addPill(kind.name, 'asset-pill-type', kind.color);
      addPill(plural(n.calls, 'call', 'calls') + (n.failed ? ' · ' + n.failed + ' failed' : ''));
    } else if (n.cls === 'mcp') {
      addPill(plural(n.ports.size, 'port', 'ports'));
      addPill(plural(n.calls, 'call', 'calls'));
    }
    titleWrap.append(nameRow, badges);

    const actions = el('div', 'asset-surface-actions');
    if (n.drawer && typeof P.toggleDrawer === 'function') {
      actions.append(surfaceButton(n.drawerOpen ? 'Collapse' : 'Expand', 'drawer-toggle', () => {
        P.toggleDrawer(n.drawerKey, { force: !n.drawerOpen });
      }, n.drawerOpen ? 'Collapse folder in 3D' : 'Fan out files in 3D'));
    }
    if (typeof P.act === 'function' && N.act(n, P.model)) {
      actions.append(surfaceButton('Open', 'open', () => P.act(n.id), 'Open in editor (Ctrl+Enter)'));
    }
    actions.append(surfaceButton('×', 'close', () => {
      closeAssetSurface({ zoomOut: true, instant: !!P.reducedMotion });
      P.canvas?.focus?.();
    }, 'Zoom back out (Esc)'));
    header.append(icon(v.mesh, v.color, 26), titleWrap, actions);

    const body = el('div', 'asset-surface-body');
    let loading = false;

    if (n.cls === 'resource' && n.drawer) {
      const files = (Array.isArray(n.drawerItems) ? n.drawerItems : []).map(id => P.model.nodes.get(id)).filter(Boolean);
      if (!files.length) {
        body.append(el('p', 'empty', 'No archived files in this folder.'));
      } else {
        const list = el('div', 'asset-drawer-list');
        for (const item of files) {
          const act = E.fileActivityOf ? E.fileActivityOf(item) : (item.writes ? 'edit' : item.reads ? 'read' : '');
          const counts = [item.writes ? item.writes + 'w' : '', item.reads ? item.reads + 'r' : '', item.searches ? item.searches + 's' : ''].filter(Boolean).join(', ');
          const row = el('button', 'asset-drawer-row');
          row.type = 'button';
          row.dataset.surfaceControl = 'drawer-file';
          row.dataset.fileId = item.id;
          row.title = 'Zoom in and inspect ' + item.label;
          row.append(
            el('span', 'asset-drawer-name', item.short || item.label),
            el('span', 'asset-drawer-meta', [act === 'edit' ? 'edited' : act || 'touched', counts].filter(Boolean).join(' · '))
          );
          if (act === 'edit') row.classList.add('edited');
          row.addEventListener('click', () => {
            if (typeof P.inspect === 'function') P.inspect(item.id, 'scene');
            else P.select(item.id, 'scene');
          });
          list.append(row);
        }
        body.append(list);
      }
    } else if (n.cls === 'resource' && n.file) {
      const clashes = clashTimeline(n, P.model);
      if (clashes.length) body.append(renderClashTimeline(clashes));
      const nameOnly = !!n.outside && !n.whole;
      if (nameOnly) {
        body.append(el('p', 'empty', 'Outside the workspace — only its file name was recorded.'));
      } else if (replay) {
        body.append(el('p', 'empty', 'Exact diffs are not stored in replay files.'));
      } else if (fileReadout.loading && fileReadout.edits === undefined) {
        loading = true;
        body.append(el('p', 'asset-loading', 'Loading file diff…'));
      } else if (Array.isArray(fileReadout.edits) && fileReadout.edits.length) {
        const edits = fileReadout.edits;
        if (assetSurface.editIndex >= edits.length) assetSurface.editIndex = edits.length - 1;
        if (assetSurface.editIndex < 0) assetSurface.editIndex = 0;
        const idx = assetSurface.editIndex, edit = edits[idx];
        const bar = el('div', 'asset-step-bar');
        const meta = el('span', 'asset-step-meta');
        meta.append(el('strong', '', edit.label || 'Edit'));
        if (N.validTime(edit.at)) meta.append(' · ', stamp(edit.at));
        bar.append(meta);
        if (edits.length > 1) {
          const nav = el('div', 'asset-step-nav');
          const prev = surfaceButton('‹ Earlier', 'edit-earlier', () => {
            if (assetSurface.editIndex + 1 < edits.length) { assetSurface.editIndex++; renderAssetSurface(); }
          });
          prev.disabled = idx + 1 >= edits.length;
          const next = surfaceButton('Later ›', 'edit-later', () => {
            if (assetSurface.editIndex > 0) { assetSurface.editIndex--; renderAssetSurface(); }
          });
          next.disabled = idx <= 0;
          nav.append(prev, el('span', 'asset-step-count', (idx + 1) + ' / ' + edits.length), next);
          bar.append(nav);
        }
        body.append(bar, activityField('', edit.diff, 'diff', 'Diff not recorded.'));
      } else {
        const summary = n.reads || n.searches
          ? [n.reads ? 'Read ' + n.reads + '×' : '', n.searches ? 'Searched ' + n.searches + '×' : ''].filter(Boolean).join(' · ') + ' (no edits recorded)'
          : fileReadout.edits === null ? 'The session record is unavailable.' : 'No edits were recorded for this file.';
        body.append(el('p', 'empty', summary));
      }
      const accesses = Array.isArray(n.access) ? n.access.slice().reverse().slice(0, 8) : [];
      if (accesses.length && (!Array.isArray(fileReadout.edits) || !fileReadout.edits.length)) {
        const list = el('ul', 'asset-access-list');
        for (const a of accesses) {
          const li = el('li', 'asset-access-row');
          li.append(el('span', 'asset-access-op asset-op-' + (a.op || 'unknown'), a.op || 'touch'));
          if (a.tool) li.append(el('span', 'asset-access-tool', a.tool));
          if (N.validTime(a.t)) li.append(stamp(a.t));
          list.append(li);
        }
        body.append(list);
      }
    } else if (n.cls === 'stack') {
      const items = P.model.foldedIn(n).slice().sort((a, b) => b.last - a.last);
      if (!items.length) body.append(el('p', 'empty', 'No folded items remembered.'));
      else {
        const list = el('div', 'asset-stack-list');
        for (const item of items.slice(0, 20)) {
          list.append(surfaceButton(item.short || item.label, 'stack-item', () => {
            closeAssetSurface({ zoomOut: true, instant: !!P.reducedMotion });
            P.select(item.id, 'scene');
          }, item.label));
        }
        body.append(list);
      }
    } else {
      if (n.cls === 'mcp' && n.ports.size) {
        const ports = el('div', 'asset-ports');
        for (const [name, port] of n.ports) {
          const chip = el('span', 'asset-port' + (port.open ? ' open' : '') + (port.failed ? ' failed' : ''), name + ' · ' + port.calls);
          ports.append(chip);
        }
        body.append(ports);
      }
      if (n.cls === 'resource' && !n.file && n.members?.size) {
        const members = el('div', 'asset-ports');
        for (const [name] of [...n.members.entries()].sort((a, b) => b[1].last - a[1].last).slice(0, 12)) {
          members.append(el('span', 'asset-port', name));
        }
        body.append(members);
      }
      const rows = d.lists.flatMap(list => list.items).filter(item => typeof item !== 'string').sort((a, b) => b.at - a.at);
      const active = followCall(n, rows);
      if (!active) {
        body.append(el('p', 'empty', 'No call activity was recorded for this resource.'));
      } else {
        const idx = rows.indexOf(active);
        const bar = el('div', 'asset-step-bar');
        const meta = el('span', 'asset-step-meta');
        const label = active.tool || active.op || 'Call';
        meta.append(el('strong', '', label));
        if (active.member && active.member !== d.title) meta.append(' · ', active.member);
        const open = active.state === 'open', took = Number.isFinite(active.ms) ? active.ms : undefined;
        if (open || N.validTime(active.at)) meta.append(' · ', open ? stamp(active.at, { live: 'Running now' }) : stamp(took === undefined ? active.at : active.at - took, { ms: took }));
        bar.append(meta);
        if (rows.length > 1) {
          const nav = el('div', 'asset-step-nav');
          const earlier = rows[idx + 1], later = rows[idx - 1];
          const prev = surfaceButton('‹ Earlier', 'call-earlier', () => {
            if (earlier) { callReadout.choice = earlier.key; renderInspector(); }
          });
          prev.disabled = !earlier;
          const next = surfaceButton('Later ›', 'call-later', () => {
            if (later) { callReadout.choice = later.key; renderInspector(); }
          });
          next.disabled = !later;
          nav.append(prev, el('span', 'asset-step-count', (idx + 1) + ' / ' + rows.length), next);
          bar.append(nav);
        }
        body.append(bar);
        if (!open && (active.state?.startsWith('failed') || active.state === 'end not observed')) {
          body.append(el('p', 'activity-outcome', active.state));
        }
        if (replay) {
          body.append(el('p', 'empty', 'Command and call payloads are not stored in replay files.'));
        } else if (callReadout.pending) {
          loading = true;
          body.append(el('p', 'asset-loading', 'Loading details…'));
        } else {
          const { input, output, presentation } = callReadout.details;
          for (const section of presentation?.sections || []) {
            body.append(activityField(section.label, section.text, section.kind));
          }
          if (Array.isArray(presentation?.links) && presentation.links.length) {
            const links = el('section', 'activity-field activity-results');
            links.append(el('h4', '', 'Returned URLs'));
            for (const result of presentation.links.slice(0, 8)) {
              const item = el('div', 'activity-result');
              if (result.title) item.append(el('strong', '', result.title));
              item.append(el('div', 'activity-url', result.url));
              if (result.snippet) item.append(el('p', '', result.snippet));
              links.append(item);
            }
            body.append(links);
          }
          if (!presentation && input !== undefined) body.append(activityField('Input', input, 'code'));
          if (!presentation && output !== undefined) body.append(activityField('Result', output, 'code'));
          if (!presentation && input === undefined && output === undefined) {
            body.append(el('p', 'empty', 'No recorded payload for this call.'));
          }
        }
      }
    }

    if (loading) surface.dataset.loading = 'true';
    else delete surface.dataset.loading;
    surface.replaceChildren(header, body);
    if (focusedCtrl) {
      const candidates = [...surface.querySelectorAll('[data-surface-control]')];
      let target = candidates.find(el => el.dataset.surfaceControl === focusedCtrl && (!focusedFile || el.dataset.fileId === focusedFile) && !el.disabled);
      if (!target) target = candidates.find(el => el.dataset.surfaceControl === 'close');
      target?.focus({ preventScroll: true });
    }
    tick();
    positionAssetSurface();
  }

  function openAssetSurface(id) {
    const n = id ? P.model.nodes.get(id) : null;
    if (!n || n.folded || n.cls === 'agent' || n.cls === 'subagent') return false;
    if (assetSurface.id !== id) assetSurface.editIndex = 0;
    assetSurface.id = id;
    renderAssetSurface();
    return true;
  }

  /** The inspector, then its times brought up to the second. */
  function renderInspector() {
    drawInspector();
    if (assetSurface.id) renderAssetSurface();
    tick();
  }
  /** What an agent or subagent is doing and since when, under its name: "Working now · since 14:02:10 (3 min)". */
  const NOW_WORDS = { working: 'Working now', needs: 'Waiting for you' };
  function sessionWhen(n) {
    if (!N.validTime(n.since)) return null;
    const line = el('p', 'insp-when'), name = (M.STATES[n.status] || M.STATES.rest).name;
    line.append(stamp(n.since, NOW_WORDS[n.status] ? { live: NOW_WORDS[n.status] } : { prefix: name.charAt(0).toUpperCase() + name.slice(1) }));
    return line;
  }
  function formatContextText(summary) {
    if (!summary.context && !summary.contextMax) return '—';
    const used = formatTokens(summary.context);
    const max = formatTokens(summary.contextMax);
    let text = used && max
      ? used + ' / ' + max + (summary.contextRate !== null ? ' (' + summary.contextRate + '%)' : '')
      : used ? used + ' tokens' : 'limit ' + max;
    if (summary.contextPeak && (!summary.context || summary.contextPeak > summary.context)) {
      text += ' · peak ' + formatTokens(summary.contextPeak);
    }
    return text;
  }

  function renderSessionSummary(n) {
    const peakKey = JSON.stringify([state.scope, n.id]);
    const currentCtx = Number.isSafeInteger(n.context) && n.context > 0 ? n.context : 0;
    const prevPeak = contextPeaks.get(peakKey) || 0;
    const peak = Math.max(prevPeak, currentCtx);
    if (peak > prevPeak) {
      if (contextPeaks.size >= 200) contextPeaks.delete(contextPeaks.keys().next().value);
      contextPeaks.set(peakKey, peak);
    }
    const modelNow = P.model?.now;
    const liveNow = validTime(modelNow) && Math.abs(Date.now() - modelNow) < 24 * 3600 * 1000 ? Date.now() : undefined;
    const facts = {
      ...(currentCtx > 0 && { context: currentCtx }),
      ...(Number.isSafeInteger(n.contextMax) && n.contextMax > 0 && { contextMax: n.contextMax }),
      ...(peak > 0 && { contextPeak: peak }),
      ...(liveNow !== undefined && { now: liveNow })
    };
    const lists = sessionLists();
    const content = sessionReadout.content
      ? Object.assign({}, sessionReadout.content, { messages: lists.messages, commands: lists.commands, tools: lists.tools })
      : null;
    const summary = summarizeSession(n, P.model, facts, content);

    const box = styled(el('section', 'inspector-summary'), {
      marginTop: '8px', padding: '7px 8px', border: '1px solid var(--line)',
      borderRadius: 'var(--radius, 3px)', background: 'color-mix(in srgb, var(--panel) 92%, var(--ink))',
      display: 'flex', flexDirection: 'column', gap: '6px', minWidth: '0'
    });
    box.setAttribute('aria-label', 'Session summary');

    const grid = styled(el('div', 'summary-grid'), {
      display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(84px, 1fr))', gap: '5px 8px', minWidth: '0'
    });
    const failedText = summary.failedCalls + (summary.calls > 0 ? ' (' + summary.failureRate + '%)' : '');
    const callsText = summary.calls + (summary.openCalls > 0 ? ' (' + summary.openCalls + ' open)' : '');
    const items = [
      ['duration', 'Duration', summary.durationText || '—', false],
      ['turns', 'Turns', String(summary.turns), false],
      ['calls', 'Calls', callsText, false],
      ['failed', 'Failed', failedText, summary.failedCalls > 0],
      ['subagents', 'Subagents', String(summary.subagents), false],
      ['context', 'Context', formatContextText(summary), summary.contextRate !== null && summary.contextRate >= 85]
    ];
    for (const [stat, label, value, warn] of items) {
      const cell = styled(el('div', 'summary-item'), { display: 'flex', flexDirection: 'column', gap: '1px', minWidth: '0' });
      cell.dataset.stat = stat;
      const lbl = styled(el('span', 'summary-label', label), {
        fontSize: '10px', lineHeight: '1.2', color: 'var(--muted)', textTransform: 'uppercase',
        letterSpacing: '.04em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
      });
      const val = styled(el('span', 'summary-value', value), {
        fontSize: '11px', lineHeight: '1.35', fontWeight: '600',
        color: warn ? 'var(--needs)' : 'var(--ink)', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere'
      });
      cell.append(lbl, val);
      grid.append(cell);
    }
    box.append(grid);

    if (summary.topFiles.length) {
      const filesWrap = styled(el('div', 'summary-files'), {
        display: 'flex', flexDirection: 'column', gap: '3px', paddingTop: '5px',
        borderTop: '1px solid var(--line)', minWidth: '0'
      });
      filesWrap.append(styled(el('span', 'summary-label', 'Top files'), {
        fontSize: '10px', lineHeight: '1.2', color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.04em'
      }));
      const list = styled(el('ul', 'summary-file-list'), {
        display: 'flex', flexWrap: 'wrap', gap: '4px', margin: '0', padding: '0', listStyle: 'none', minWidth: '0'
      });
      for (const file of summary.topFiles.slice(0, 3)) {
        const chip = styled(el('li', 'summary-file'), {
          display: 'inline-flex', alignItems: 'center', gap: '4px', maxWidth: '100%', padding: '1px 6px',
          border: '1px solid var(--line)', borderRadius: 'var(--radius, 3px)', fontSize: '11px',
          lineHeight: '1.35', color: 'var(--text)'
        });
        chip.title = file.path + ' (' + file.reads + ' read, ' + file.writes + ' write)';
        chip.append(
          styled(el('span', 'summary-file-name', file.name), {
            minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
          }),
          styled(el('span', 'summary-file-count', '×' + file.touches), {
            flex: 'none', color: 'var(--muted)', fontVariantNumeric: 'tabular-nums'
          })
        );
        list.append(chip);
      }
      filesWrap.append(list);
      box.append(filesWrap);
    }
    return box;
  }

  function renderClashTimeline(entries) {
    const panel = styled(el('section', 'clash-timeline'), { marginTop: '10px', minWidth: '0' });
    panel.setAttribute('aria-label', 'Clash timeline');
    panel.append(el('h3', '', 'Clash timeline'));
    const list = styled(el('ol', 'clash-list'), {
      display: 'flex', flexDirection: 'column', gap: '4px', margin: '4px 0 0', padding: '0', listStyle: 'none', minWidth: '0'
    });
    entries.forEach((entry, idx) => {
      const li = styled(el('li', 'clash-item'), { minWidth: '0' });
      const who = entry.providerName && !entry.label.toLowerCase().startsWith(entry.providerName.toLowerCase())
        ? entry.providerName + ' · ' + entry.label
        : (entry.label || entry.providerName || entry.sessionKey);
      const button = styled(el('button', 'clash-jump'), {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
        width: '100%', minHeight: '24px', padding: '3px 8px', fontSize: '11px', textAlign: 'left'
      });
      button.type = 'button';
      button.dataset.inspectorControl = 'clash-' + idx;
      if (entry.agentId) button.dataset.sessionTarget = entry.agentId;
      const canSelect = !!entry.agentId && (!P.model?.nodes || (typeof P.model.nodes.has === 'function' ? P.model.nodes.has(entry.agentId) : !!mapGet(P.model.nodes, entry.agentId)));
      button.disabled = !canSelect;
      button.title = canSelect
        ? 'Select ' + who + (entry.tool ? ' (' + entry.tool + ')' : '')
        : 'Session is no longer in the scene';
      button.addEventListener('click', () => {
        if (!canSelect || typeof P.select !== 'function') return;
        if (view && view.isolated != null && typeof P.setIsolated === 'function') {
          const target = mapGet(P.model?.nodes, entry.agentId);
          if (target && target.col !== view.isolated) P.setIsolated(false);
        }
        P.select(entry.agentId, 'scene');
      });
      const whoSpan = styled(el('span', 'clash-who', who), {
        minWidth: '0', flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
      });
      const metaSpan = styled(el('span', 'clash-meta'), {
        flex: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px',
        fontSize: '10px', opacity: '0.82', fontVariantNumeric: 'tabular-nums'
      });
      metaSpan.append(styled(el('span', 'clash-op', entry.op), {
        textTransform: 'uppercase', letterSpacing: '.04em', fontWeight: '600'
      }));
      if (N.validTime(entry.at)) {
        metaSpan.append(styled(stamp(entry.at), { color: 'inherit', fontSize: 'inherit' }));
      }
      button.append(whoSpan, metaSpan);
      li.append(button);
      list.append(li);
    });
    panel.append(list);
    return panel;
  }

  function renderDrawerInspector(n) {
    const panel = el('div', 'activity-operation drawer-inspector');
    const controls = el('div', 'activity-controls');
    if (typeof P.toggleDrawer === 'function') {
      controls.append(inspectorButton(n.drawerOpen ? 'Collapse in 3D' : 'Expand in 3D', 'drawer-toggle', () => {
        P.toggleDrawer(n.drawerKey, { force: !n.drawerOpen });
      }, !!n.drawerOpen));
    }
    panel.append(controls);
    const files = (Array.isArray(n.drawerItems) ? n.drawerItems : []).map(id => P.model.nodes.get(id)).filter(Boolean);
    if (!files.length) {
      panel.append(el('p', 'empty', 'No archived files in this folder.'));
      return panel;
    }
    const list = el('div', 'asset-drawer-list');
    for (const item of files) {
      const act = E.fileActivityOf ? E.fileActivityOf(item) : (item.writes ? 'edit' : item.reads ? 'read' : '');
      const counts = [item.writes ? item.writes + 'w' : '', item.reads ? item.reads + 'r' : '', item.searches ? item.searches + 's' : ''].filter(Boolean).join(', ');
      const row = el('button', 'asset-drawer-row');
      row.type = 'button';
      row.dataset.inspectorControl = 'drawer-file-' + item.id;
      row.title = 'Select ' + item.label;
      row.append(
        el('span', 'asset-drawer-name', item.short || item.label),
        el('span', 'asset-drawer-meta', [act === 'edit' ? 'edited' : act || 'touched', counts].filter(Boolean).join(' · '))
      );
      if (act === 'edit') row.classList.add('edited');
      row.addEventListener('click', () => P.select(item.id, 'scene'));
      list.append(row);
    }
    panel.append(list);
    return panel;
  }

  function drawInspector() {
    const box = $('inspector'), n = P.model.nodes.get(state.selected);
    followFile(n?.cls === 'resource' && n.file ? n : null);
    const focused = box.contains(document.activeElement) ? document.activeElement.dataset.inspectorControl : '';
    const sessionContext = isSession(n) ? JSON.stringify([state.scope, n.id]) : '';
    if (sessionContext !== sessionReadout.context) {
      sessionReadout.context = sessionContext;
      sessionReadout.content = null; sessionReadout.loading = canWatchSession(n); sessionReadout.visible = SESSION_PAGE;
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
    if (n.cls === 'resource' && n.drawer) {
      followCall(null, []);
      box.replaceChildren(head, renderDrawerInspector(n));
      if (focused) [...box.querySelectorAll('[data-inspector-control]')].find(el => el.dataset.inspectorControl === focused)?.focus({ preventScroll: true });
      return;
    }
    if (n.cls === 'resource' && n.file) {
      followCall(null, []);
      const clashes = clashTimeline(n, P.model);
      const clashPanel = clashes.length ? renderClashTimeline(clashes) : null;
      const parts = clashPanel ? [head, clashPanel, fileReadout.panel] : [head, fileReadout.panel];
      if (box.lastChild === fileReadout.panel && box.children.length === parts.length) {
        box.firstChild.replaceWith(head);
        if (clashPanel && box.children[1]) box.children[1].replaceWith(clashPanel);
      } else {
        box.replaceChildren(...parts);
      }
      if (focused) [...box.querySelectorAll('[data-inspector-control]')].find(el => el.dataset.inspectorControl === focused)?.focus({ preventScroll: true });
      return;
    }
    const body = isSession(n) ? renderSession(n, d) : renderOperation(n, d);
    const summaryPanel = n.cls === 'agent' ? renderSessionSummary(n) : null;
    const parts = summaryPanel ? [head, summaryPanel, body] : [head, body];
    if (box.lastChild === body && box.children.length === parts.length) {
      box.firstChild.replaceWith(head);
      if (summaryPanel && box.children[1]) box.children[1].replaceWith(summaryPanel);
    } else {
      box.replaceChildren(...parts);
    }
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
    const now = Date.now(), all = document.querySelectorAll('.side time.stamp, #asset-surface time.stamp');
    for (const t of all) paint(t, now);
    const moving = [...all].some(t => t.dataset.at !== undefined && ((t.dataset.live && P.times.style !== 'off') || P.times.style === 'age' || P.times.style === 'time-and-age'));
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
  const SUBAGENT_ID = /^s:(?:claude|codex|grok|antigravity|gemini):[A-Za-z0-9_-]{1,128}:[A-Za-z0-9_-]{1,128}$/;
  const THOUGHTS_MAX = 40, THOUGHT_MAX = 12000;            // lib/thinking.js LIMITS: a message past them is not the host's
  const DATE_MAX = 8.64e15;                                // the latest time a Date holds; a later one would make N.clock throw
  /** The tools whose thinking the host reads: Claude Code's transcript, and the others' own records. */
  const THINKING_KINDS = ['claude', 'codex', 'grok', 'antigravity', 'gemini'];
  function canWatchSession(n) {
    if (!isSession(n) || isReplay()) return false;
    const kind = N.providerOf(n, P.model);
    const pattern = n.cls === 'subagent' ? SUBAGENT_ID : AGENT_ID;
    return THINKING_KINDS.includes(kind) && typeof n.id === 'string' && pattern.test(n.id);
  }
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
    const want = canWatchSession(n) ? n.id : '';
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
      if (!isReplay()) feed.post({ type: 'thinking', target: null });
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

  return { renderInspector, followThinking, buildThinking, icon, badge, backed, tick, toolName, summarizeSession, clashTimeline,
    openAssetSurface, closeAssetSurface, positionAssetSurface, isAssetSurfaceOpen };
}
  MonitorPageInspector.summarizeSession = summarizeSession;
  MonitorPageInspector.clashTimeline = clashTimeline;
  if (inNode) module.exports = MonitorPageInspector; else root.MonitorPageInspector = MonitorPageInspector;
})(typeof window === 'undefined' ? globalThis : window);
