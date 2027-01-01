// @ts-check
/* Wyarden 3D monitor: Entomatica Bus v2 -> MonitorModel / UI / Slots adapter.
 *
 * Bridges Entomatica's motherboard streams (`boards.list`, `board.tasks`, `board.processes`,
 * `board.activity`, `telemetry.usage`) into Wyarden's live `MonitorModel` state store
 * (`lib/hub-core.js`), drives Entomatica `ui.slots` (`bar.pill`, `card.badge`), and handles
 * every interactive UI request (`act`, `thinking`, `session-older`, `call-details`,
 * `file-history`, `replay-*`, `setting`, `theme-*`) for BOTH the embedded Entomatica
 * VS Code panel and the optional loopback browser view (`lib/web-server.js`).
 */
'use strict';
const contract = require('./contract.js');
const inspection = require('./inspection.js');
const replayExport = require('./replay-export.js');
const { sentence } = require('./alerts.js');

const { ALL, VERSION } = contract;
const PANEL_ID = 'monitor';
const SLOT_PILL = 'status-pill';
const SLOT_BADGE = 'task-badge';
const MAX_PANEL_PAYLOAD_BYTES = 180 * 1024;      // stay comfortably below 200 KiB panel post / 256 KiB bus cap
const SLOT_DEBOUNCE_MS = 120;
const BOARDS_POLL_MS = 5000;      // the bus has no event for a board's window opening or closing

const VALID_CLASSES = new Set(['read', 'edit', 'search', 'execute', 'fetch', 'agent', 'ask', 'mcp', 'other']);
const VALID_ERRORS = new Set(['tool_error', 'interrupted', 'denied']);
const KNOWN_PROVIDERS = new Set(contract.AGENTS);

/** Normalize Entomatica provider names into Wyarden canonical `AGENT_KINDS`. */
function normalizeAgent(provider) {
  if (typeof provider !== 'string') return 'claude';
  const low = provider.trim().toLowerCase();
  if (KNOWN_PROVIDERS.has(low)) return low;
  if (low.startsWith('claude')) return 'claude';
  if (low.startsWith('codex') || low.startsWith('openai')) return 'codex';
  if (low.startsWith('grok')) return 'grok';
  if (low.startsWith('antigravity') || low === 'agy') return 'antigravity';
  if (low.startsWith('gemini')) return 'gemini';
  return 'claude';
}

/** Deterministic `isSessionId`-safe Wyarden session ID for `(boardId, taskId)`. */
function sessionIdFor(boardId, taskId) {
  const b = String(boardId || 'board').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || 'board';
  const t = String(taskId ?? '0').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || '0';
  return b + '_t' + t;
}

/** Normalize epoch timestamps (Entomatica uses Unix seconds in some fields, ms in others). */
function normalizeMs(ts, fallback) {
  if (!Number.isFinite(ts) || ts <= 0) return fallback;
  return ts < 1e11 ? Math.round(ts * 1000) : Math.round(ts);
}

/** Normalize tool class string for `Model.validate`. */
function normalizeClass(cls, tool) {
  if (cls === 'shell') return 'execute';
  if (cls === 'web') return 'fetch';
  if (typeof cls === 'string' && VALID_CLASSES.has(cls)) return cls;
  const low = String(tool || '').toLowerCase();
  if (/read|view|cat|list|ls|glob/.test(low)) return 'read';
  if (/edit|write|patch|replace|create|delete|rm|mv/.test(low)) return 'edit';
  if (/grep|search|find|rg/.test(low)) return 'search';
  if (/bash|shell|exec|run|command|terminal|powershell/.test(low)) return 'execute';
  if (/fetch|web|http|url/.test(low)) return 'fetch';
  if (/agent|subagent|task|swarm/.test(low)) return 'agent';
  if (/ask|question|input/.test(low)) return 'ask';
  return 'other';
}

/** Normalize resource kind/op from Entomatica `board.activity` `"resource"` records. */
function normalizeResourceKind(kind) {
  if (kind === 'dir' || kind === 'url' || kind === 'search' || kind === 'file') return kind;
  if (kind === 'mcp-resource' || kind === 'mcp_resource' || kind === 'mcp') return 'mcp-resource';
  if (kind === 'instruction') return 'file';
  return 'file';
}

function normalizeResourceOp(op) {
  if (op === 'read' || op === 'write' || op === 'search' || op === 'unknown') return op;
  if (op === 'edit' || op === 'delete' || op === 'rename') return 'write';
  if (op === 'fetch' || op === 'load' || op === 'call') return 'read';
  return 'unknown';
}

/** Build a privacy-safe Wyarden `resource.touch` path field (never leaks raw OS absolute paths). */
function normalizeResourcePath(rawPath, outsideFlag, cwd) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
  const p = rawPath.trim();
  const isAbs = contract.isAbsolute(p);
  const looksHome = p === '~' || p.startsWith('~/');
  if (outsideFlag || isAbs || looksHome) {
    const shown = looksHome
      ? (p === contract.cleanText(p, contract.LIMITS.path) && !p.includes('\\') && !p.split('/').includes('..') ? p : '')
      : isAbs
        ? contract.outsideForm(p)
        : '';
    const base = contract.cleanName(
      (isAbs ? contract.flavour(p).basename(p) : p.replace(/\/+$/, '').split('/').pop()) || '?'
    ) || '?';
    if (shown) return { outside: true, name: base, path: shown };
    return { outside: true, name: base };
  }
  const rel = p.replace(/\\/g, '/').replace(/^\.\//, '');
  const kept = contract.cleanText(rel, contract.LIMITS.path);
  if (!kept || contract.isAbsolute(kept) || kept.includes('\\') || kept.split('/').includes('..')) {
    const base = contract.cleanName(p.split(/[\\/]/).pop() || '?') || '?';
    return { outside: true, name: base };
  }
  if (cwd) {
    const maybeInfo = contract.rootInfo(cwd);
    if (maybeInfo) {
      const checked = contract.keptPath(maybeInfo, cwd, kept);
      if (checked) return checked;
    }
  }
  return kept;
}

/** Ensure a JSON object fits within `MAX_PANEL_PAYLOAD_BYTES` before posting to `ui.panel.post`. */
function fitPanelMessage(msg) {
  const bytes = Buffer.byteLength(JSON.stringify(msg), 'utf8');
  if (bytes <= MAX_PANEL_PAYLOAD_BYTES) return msg;
  // Gracefully trim large inspection payloads rather than hitting bus frame overflow.
  if (msg.type === 'session-content' || msg.type === 'session-older') {
    const clone = { ...msg, truncated: true };
    for (const key of ['messages', 'commands', 'tools']) {
      if (Array.isArray(clone[key]) && clone[key].length > 20) {
        clone[key] = clone[key].slice(0, 20);
      }
    }
    return clone;
  }
  if (msg.type === 'file-history' && Array.isArray(msg.edits)) {
    return {
      ...msg,
      truncated: true,
      edits: msg.edits.slice(0, 20).map(e => ({
        ...e,
        diff: typeof e.diff === 'string' && e.diff.length > 2048 ? e.diff.slice(0, 2048) + '\n…' : e.diff
      }))
    };
  }
  return msg;
}

/**
 * Create the Entomatica -> Wyarden adapter.
 * @param {{
 *   bus: any,
 *   core: any,
 *   prefs: any,
 *   now?: () => number,
 *   log?: (level: string, msg: string) => void,
 *   webUrl?: () => string | null
 * }} deps
 */
function createEntoAdapter({ bus, core, prefs, now = Date.now, log = () => {}, webUrl = () => null }) {
  /** @type {Map<string, any>} boardId -> board summary */
  const boards = new Map();
  /** @type {Map<string, any>} `${boardId}:${taskId}` -> tracked task state */
  const tasks = new Map();
  /** @type {Map<string, any>} viewerId -> { send: (msg) => void, kind: 'panel' | 'web', panelId?: string } */
  const viewerSinks = new Map();
  /** @type {Map<string, { target: { id: string, class?: string }, id: string, nextCursor: string | null }>} */
  const viewerWatch = new Map();
  /** The board each viewer chose. The core falls back on all boards while it is closed. @type {Map<string, string>} */
  const viewerScope = new Map();
  /** @type {Map<string, string>} boardId:taskId -> last sent card badge JSON */
  const activeCardBadges = new Map();
  let lastPillJson = '';
  /** @type {Set<string>} */
  const activeStreams = new Set();
  /** @type {NodeJS.Timeout | null} */
  let slotTimer = null;
  let started = false;
  /** @type {NodeJS.Timeout | null} */
  let boardsTimer = null;
  /** One sync or board refresh at a time. @type {Promise<void>} */
  let syncing = Promise.resolve();
  /** Boards whose snapshot failed: the next look reads them again. @type {Set<string>} */
  const unread = new Set();

  /** No window shows the board and nothing runs on it: no chip and no live session, but Replay still lists its tasks. */
  const isClosed = boardId => boards.get(boardId)?.active === false;

  const taskKey = (boardId, taskId) => String(boardId || '') + ':' + String(taskId);

  function hubStatusMessage() {
    const connected = bus.isConnected();
    const missing = ['board.tasks', 'board.activity', 'inspect.ondemand', 'action.focus']
      .filter(cap => !bus.hasGrant(cap));
    const status = !connected
      ? 'disconnected'
      : (missing.includes('board.tasks') || missing.includes('board.activity'))
        ? 'permission_needed'
        : 'connected';
    const url = webUrl();
    const currentPrefs = prefs.get();
    return {
      v: VERSION,
      type: 'hub',
      mode: 'entomatica',
      connected,
      status,
      ...(missing.length ? { missingCapabilities: missing } : {}),
      hostVersion: bus.hostVersion(),
      boardsCount: [...boards.keys()].filter(id => !isClosed(id)).length,
      ...(url ? { webUrl: url } : {}),
      ...(currentPrefs.remote.showHostSummary ? { hostSummary: 'Entomatica ' + (bus.hostVersion() || 'v2') } : {})
    };
  }

  function settingsMessage() {
    const p = prefs.get();
    return {
      v: VERSION,
      type: 'settings',
      look: p.look,
      theme: p.theme,
      timestamps: p.timestamps,
      alerts: p.alerts,
      remote: p.remote
    };
  }

  function themesMessage() {
    const p = prefs.get();
    return {
      v: VERSION,
      type: 'themes',
      themes: p.customThemes
    };
  }

  function sendToViewer(viewerId, message) {
    const sink = viewerSinks.get(viewerId);
    if (!sink) return;
    try {
      sink.send(message);
    } catch (err) {
      log('warn', 'viewer send failed (' + viewerId + '): ' + (err instanceof Error ? err.message : String(err)));
    }
  }

  function broadcastAllViewers(message) {
    for (const id of viewerSinks.keys()) sendToViewer(id, message);
  }

  // Wire hub-core outbound messages directly to registered viewer sinks.
  core.onSend = (viewerId, message) => sendToViewer(viewerId, message);
  core.onWorkspacesPending = () => {
    scheduleSlotAndWorkspaceFlush();
  };

  function scheduleSlotAndWorkspaceFlush() {
    if (slotTimer) return;
    slotTimer = setTimeout(() => {
      slotTimer = null;
      const { built } = core.flushWorkspaces();
      publishSlots(built).catch(err => {
        log('warn', 'slot update failed: ' + (err instanceof Error ? err.message : String(err)));
      });
    }, SLOT_DEBOUNCE_MS);
    if (slotTimer.unref) slotTimer.unref();
  }

  /* ---------- ui.slots publishing (bar.pill + card.badge) ---------- */

  function buildPillDescriptor(built) {
    const total = built.total || 0;
    const waiting = built.alertCounts?.all?.waiting || 0;
    const clashes = built.alertCounts?.all?.clashes || 0;
    const failing = built.alertCounts?.all?.failing || 0;
    const highCtx = built.alertCounts?.all?.highContext || 0;

    let text = total > 0 ? 'Wyarden · ' + total + ' live' : 'Wyarden';
    let tone = total > 0 ? 'ok' : 'neutral';
    let badge = total > 0 ? total : undefined;

    if (clashes > 0) {
      text = 'Wyarden · ' + clashes + (clashes === 1 ? ' clash' : ' clashes');
      tone = 'error';
      badge = clashes;
    } else if (failing > 0) {
      text = 'Wyarden · ' + failing + ' fail';
      tone = 'error';
      badge = failing;
    } else if (waiting > 0) {
      text = 'Wyarden · ' + waiting + ' waiting';
      tone = 'warn';
      badge = waiting;
    } else if (highCtx > 0) {
      text = 'Wyarden · ' + (built.alertCounts.all.maxContextPct || 85) + '% ctx';
      tone = 'warn';
      badge = highCtx;
    }

    const tipParts = [];
    if (total > 0) tipParts.push(total + (total === 1 ? ' live agent' : ' live agents'));
    else tipParts.push('No live agents');
    for (const c of (built.clashes || []).slice(0, 2)) tipParts.push(sentence({ kind: 'clash', ...c }));
    for (const w of (built.waiting || []).slice(0, 2)) tipParts.push(sentence({ kind: 'waiting', ...w }));
    for (const f of (built.failing || []).slice(0, 2)) tipParts.push(sentence({ kind: 'failures', ...f }));
    for (const h of (built.highContext || []).slice(0, 2)) tipParts.push(sentence({ kind: 'context', ...h }));

    return {
      kind: 'pill',
      text,
      ...(badge !== undefined ? { badge } : {}),
      tone,
      tooltip: tipParts.join(' · ').slice(0, 200),
      action: { type: 'open_panel', panel_id: PANEL_ID }
    };
  }

  /** Compute per-task `card.badge` descriptors for tasks with clashes, fail streaks, or high context. */
  function buildCardBadges(built) {
    /** @type {Map<string, { board_id: string, task_id: number, descriptor: Record<string, any> }>} */
    const next = new Map();

    const setBadge = (sessionKey, priority, descriptor) => {
      const s = core.session(sessionKey);
      if (!s || !s.boardId || !Number.isInteger(s.taskId)) return;
      const tk = taskKey(s.boardId, s.taskId);
      const prev = next.get(tk);
      if (prev && prev.descriptor._prio <= priority) return;
      next.set(tk, { board_id: s.boardId, task_id: s.taskId, descriptor: { ...descriptor, _prio: priority } });
    };

    for (const c of built.clashes || []) {
      for (const sk of c.sessions || []) {
        setBadge(sk, 1, {
          kind: 'badge',
          text: 'File clash',
          tone: 'error',
          tooltip: sentence({ kind: 'clash', ...c }).slice(0, 200)
        });
      }
    }
    for (const f of built.failing || []) {
      setBadge(f.key, 2, {
        kind: 'badge',
        text: (f.count || 3) + ' tool fails',
        tone: 'error',
        tooltip: sentence({ kind: 'failures', ...f }).slice(0, 200)
      });
    }
    for (const h of built.highContext || []) {
      setBadge(h.key, 3, {
        kind: 'badge',
        text: (h.pct || 85) + '% context',
        tone: 'warn',
        tooltip: sentence({ kind: 'context', ...h }).slice(0, 200)
      });
    }

    // Strip internal priority marker
    for (const entry of next.values()) delete entry.descriptor._prio;
    return next;
  }

  async function publishSlots(built) {
    if (!bus.isConnected() || !bus.hasGrant('ui.slots')) return;

    const pill = buildPillDescriptor(built);
    const pillJson = JSON.stringify(pill);
    if (pillJson !== lastPillJson) {
      lastPillJson = pillJson;
      try {
        await bus.uiSlotUpdate({ slot_id: SLOT_PILL, descriptor: pill });
      } catch (err) {
        log('warn', 'bar.pill update error: ' + (err instanceof Error ? err.message : String(err)));
      }
    }

    const nextBadges = buildCardBadges(built);
    // Clear stale badges
    for (const [tk] of [...activeCardBadges]) {
      if (!nextBadges.has(tk)) {
        activeCardBadges.delete(tk);
        const [board_id, taskIdStr] = tk.split(':');
        const task_id = Number(taskIdStr);
        if (board_id && Number.isInteger(task_id)) {
          bus.uiSlotUpdate({ slot_id: SLOT_BADGE, board_id, task_id, descriptor: null }).catch(() => {});
        }
      }
    }
    // Emit new/changed badges
    for (const [tk, entry] of nextBadges) {
      const json = JSON.stringify(entry.descriptor);
      if (activeCardBadges.get(tk) === json) continue;
      activeCardBadges.set(tk, json);
      try {
        await bus.uiSlotUpdate({
          slot_id: SLOT_BADGE,
          board_id: entry.board_id,
          task_id: entry.task_id,
          descriptor: entry.descriptor
        });
      } catch (err) {
        log('warn', 'card.badge update error: ' + (err instanceof Error ? err.message : String(err)));
      }
    }
  }

  /* ---------- Entomatica stream record -> Wyarden canonical event mappers ---------- */

  function ensureTaskEntry(boardId, taskId, hint = {}) {
    const tk = taskKey(boardId, taskId);
    let entry = tasks.get(tk);
    if (!entry) {
      const agent = normalizeAgent(hint.provider);
      const session = sessionIdFor(boardId, taskId);
      const board = boards.get(boardId);
      const rootName = contract.cleanName(hint.cwd_label || (board && board.name) || hint.branch || ('task-' + taskId)) || 'task';
      entry = {
        boardId,
        taskId,
        agent,
        session,
        key: agent + ':' + session,
        state: '',
        attention: '',
        waiting: false,
        waitWhy: '',
        waitTool: '',
        turnOpen: false,
        started: false,
        ended: false,
        title: '',
        model: '',
        effort: '',
        context: 0,
        contextMax: 0,
        cwd: typeof hint.worktree === 'string' && hint.worktree ? hint.worktree : (board && board.path) || '',
        root: { root: (board && board.path) || '', name: rootName, ws: boardId },
        pid: Number.isInteger(hint.pid) ? hint.pid : null,
        rawSession: typeof hint.session === 'string' ? hint.session : '',
        /** @type {Set<string>} */
        openSubagents: new Set()
      };
      tasks.set(tk, entry);
    }
    return entry;
  }

  /**
   * Translate one `board.tasks` record (`op: "upsert" | "delete"`) into canonical Wyarden events.
   * @param {string} boardId
   * @param {Record<string, any>} task
   * @param {'upsert' | 'delete'} [op]
   */
  function applyTaskRecord(boardId, task, op = 'upsert') {
    if (!task || typeof task !== 'object') return;
    const bId = typeof task.board_id === 'string' && task.board_id ? task.board_id : boardId;
    const taskId = Number(task.id ?? task.task_id);
    if (!bId || !Number.isInteger(taskId)) return;
    const tk = taskKey(bId, taskId);

    if (op === 'delete') {
      const existing = tasks.get(tk);
      if (existing) {
        core.dropSession(existing.key, 'deleted');
        tasks.delete(tk);
      }
      return;
    }

    const t = normalizeMs(task.updated || task.began || task.created, now());
    const board = boards.get(bId);
    const prev = tasks.get(tk);

    // If provider changed before start, or fresh entry
    const entry = prev || ensureTaskEntry(bId, taskId, task);
    if (typeof task.provider === 'string' && task.provider && !entry.started) {
      const nextAgent = normalizeAgent(task.provider);
      if (nextAgent !== entry.agent) {
        entry.agent = nextAgent;
        entry.key = nextAgent + ':' + entry.session;
      }
    }

    const title = contract.cleanText(task.title || '', 120);
    const model = contract.safeName(task.model || '');
    const effort = contract.safeName(task.effort || '');
    const ctxUsed = Number.isSafeInteger(task.context_tokens) && task.context_tokens > 0 ? task.context_tokens : 0;
    const ctxMax = Number.isSafeInteger(task.context_limit) && task.context_limit > 0 ? task.context_limit : 0;
    const rootName = contract.cleanName(task.cwd_label || (board && board.name) || task.branch || entry.root.name) || 'task';
    entry.root = {
      root: (typeof task.worktree === 'string' && contract.isAbsolute(task.worktree))
        ? task.worktree
        : ((board && board.path) || entry.root.root || ''),
      name: rootName,
      ws: bId
    };
    if (Number.isInteger(task.pid) && task.pid > 0) entry.pid = task.pid;
    if (typeof task.session === 'string' && task.session) entry.rawSession = task.session;

    const meta = {
      taskId,
      rawSession: entry.rawSession,
      cwd: entry.cwd || entry.root.root || undefined,
      root: entry.root,
      pid: entry.pid || undefined,
      title: title || undefined,
      dedupe: false
    };

    const state = String(task.state || '').toLowerCase();
    const isEndedState = state === 'done' || state === 'failed' || state === 'cancelled';

    // Don't spawn brand-new ended historical tasks into the live scene (they live in Replay!)
    if (!entry.started && (state === 'queued' || isEndedState || isClosed(bId))) {
      entry.state = state;
      entry.title = title;
      entry.model = model;
      entry.effort = effort;
      entry.ended = isEndedState;
      return;
    }

    if (!entry.started) {
      entry.started = true;
      entry.ended = false;
      entry.title = title;
      entry.model = model;
      entry.effort = effort;
      entry.context = ctxUsed;
      entry.contextMax = ctxMax;
      core.ingestEvent(bId, {
        v: VERSION,
        t,
        agent: entry.agent,
        session: entry.session,
        ws: bId,
        ev: 'session.start',
        grade: 'exact',
        src: 'entomatica:task',
        root: { name: rootName, card: '#' + taskId },
        ...(title ? { title } : {}),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(ctxUsed ? { context: ctxUsed } : {}),
        ...(ctxMax ? { contextMax: ctxMax } : {})
      }, meta);
    } else {
      /** @type {Record<string, any>} */
      const infoDelta = {};
      if (title && title !== entry.title) { entry.title = title; infoDelta.title = title; }
      if (model && model !== entry.model) { entry.model = model; infoDelta.model = model; }
      if (effort && effort !== entry.effort) { entry.effort = effort; infoDelta.effort = effort; }
      if (ctxUsed && ctxUsed !== entry.context) { entry.context = ctxUsed; infoDelta.context = ctxUsed; }
      if (ctxMax && ctxMax !== entry.contextMax) { entry.contextMax = ctxMax; infoDelta.contextMax = ctxMax; }
      if (Object.keys(infoDelta).length) {
        core.ingestEvent(bId, {
          v: VERSION,
          t,
          agent: entry.agent,
          session: entry.session,
          ws: bId,
          ev: 'session.info',
          grade: 'exact',
          src: 'entomatica:task',
          ...infoDelta
        }, meta);
      }
    }

    // Turn & wait transitions
    const attention = String(task.attention || '').toLowerCase();
    const group = String(task.group || '').toLowerCase();
    const waitWhyRaw = String(task.wait_why || '').toLowerCase();
    const isWaiting = Boolean(waitWhyRaw) ||
      attention === 'needs_user' || attention === 'asked' || attention === 'approval' || attention === 'permission' || attention === 'question' || attention === 'waiting';
    const waitWhy = /perm|approv/.test(waitWhyRaw || attention) ? 'permission' : 'question';
    const waitTool = contract.safeName(task.wait_tool || '');
    const activelyTurning = (state === 'running' || state === 'starting') && attention !== 'idle' && group !== 'review';

    if (activelyTurning && !entry.turnOpen) {
      entry.turnOpen = true;
      core.ingestEvent(bId, {
        v: VERSION,
        t,
        agent: entry.agent,
        session: entry.session,
        ws: bId,
        ev: 'turn.start',
        grade: 'exact',
        src: 'entomatica:task'
      }, meta);
    } else if (!activelyTurning && entry.turnOpen && !isEndedState && (attention === 'idle' || group === 'review')) {
      entry.turnOpen = false;
      core.ingestEvent(bId, {
        v: VERSION,
        t,
        agent: entry.agent,
        session: entry.session,
        ws: bId,
        ev: 'turn.end',
        grade: 'exact',
        src: 'entomatica:task',
        outcome: 'done',
        asks: false
      }, meta);
    }

    if (isWaiting && (!entry.waiting || entry.waitWhy !== waitWhy || entry.waitTool !== waitTool)) {
      entry.waiting = true;
      entry.waitWhy = waitWhy;
      entry.waitTool = waitTool;
      core.ingestEvent(bId, {
        v: VERSION,
        t,
        agent: entry.agent,
        session: entry.session,
        ws: bId,
        ev: 'wait.start',
        grade: 'exact',
        src: 'entomatica:task',
        why: waitWhy,
        ...(waitTool ? { tool: waitTool } : {})
      }, meta);
    } else if (!isWaiting && entry.waiting) {
      entry.waiting = false;
      entry.waitWhy = '';
      entry.waitTool = '';
      core.ingestEvent(bId, {
        v: VERSION,
        t,
        agent: entry.agent,
        session: entry.session,
        ws: bId,
        ev: 'wait.end',
        grade: 'exact',
        src: 'entomatica:task'
      }, meta);
    }

    if (state === 'review' && entry.state !== 'review') {
      if (entry.turnOpen) {
        entry.turnOpen = false;
        core.ingestEvent(bId, {
          v: VERSION,
          t,
          agent: entry.agent,
          session: entry.session,
          ws: bId,
          ev: 'turn.end',
          grade: 'exact',
          src: 'entomatica:task',
          outcome: 'done',
          asks: true
        }, meta);
      }
    } else if (isEndedState && !entry.ended) {
      entry.ended = true;
      if (entry.turnOpen) {
        entry.turnOpen = false;
        core.ingestEvent(bId, {
          v: VERSION,
          t,
          agent: entry.agent,
          session: entry.session,
          ws: bId,
          ev: 'turn.end',
          grade: 'exact',
          src: 'entomatica:task',
          outcome: state === 'failed' ? 'failed' : state === 'cancelled' ? 'interrupted' : 'done',
          asks: false
        }, meta);
      }
      core.ingestEvent(bId, {
        v: VERSION,
        t,
        agent: entry.agent,
        session: entry.session,
        ws: bId,
        ev: 'session.end',
        grade: 'exact',
        src: 'entomatica:task',
        reason: state
      }, meta);
    }
    entry.state = state;
    entry.attention = attention;
  }

  /**
   * Translate one `board.activity` record (ALL 5 variants: agent, call, resource, clash, context).
   * @param {string} boardId
   * @param {Record<string, any>} rec
   * @param {'upsert' | 'delete'} [op]
   */
  function applyActivityRecord(boardId, rec, op = 'upsert') {
    if (!rec || typeof rec !== 'object') return;
    const bId = typeof rec.board_id === 'string' && rec.board_id ? rec.board_id : boardId;
    if (isClosed(bId)) return;
    const type = String(rec.type || '');
    const t = normalizeMs(rec.at || rec.updated || rec.started, now());

    if (type === 'clash') {
      const taskIdA = Number(rec.task_id);
      const taskIdB = rec.other_task_id != null ? Number(rec.other_task_id) : null;
      const entryA = Number.isInteger(taskIdA) ? tasks.get(taskKey(bId, taskIdA)) : null;
      const entryB = Number.isInteger(taskIdB) ? tasks.get(taskKey(bId, taskIdB)) : null;
      const rawPath = typeof rec.path === 'string' ? rec.path : (typeof rec.resource_target === 'string' ? rec.resource_target : '');
      const cleanPath = normalizeResourcePath(rawPath, false);
      const shownPath = typeof cleanPath === 'string' ? cleanPath : (cleanPath && cleanPath.path) || (cleanPath && cleanPath.name) || 'file';

      const involvedKeys = [entryA, entryB]
        .filter(e => e && e.started && !e.ended)
        .map(e => e.key);
      if (op === 'delete') {
        const allKeys = [entryA?.key, entryB?.key].filter(Boolean);
        core.removeClash({ sessions: allKeys, path: shownPath });
        return;
      }
      if (involvedKeys.length) {
        core.recordClash({
          sessions: involvedKeys,
          path: shownPath,
          kind: typeof rec.kind === 'string' ? rec.kind : 'live_write',
          at: t
        });
      }
      // Ensure both live tasks have a write touch on the file so the 3D scene renders the clash arc!
      if (cleanPath && entryA && entryB && entryA.started && !entryA.ended && entryB.started && !entryB.ended) {
        for (const entry of [entryA, entryB]) {
          core.ingestEvent(bId, {
            v: VERSION,
            t,
            agent: entry.agent,
            session: entry.session,
            ws: bId,
            ev: 'resource.touch',
            grade: 'derived',
            src: 'entomatica:clash',
            kind: 'file',
            op: 'write',
            path: cleanPath
          }, { taskId: entry.taskId });
        }
      }
      return;
    }

    const taskId = Number(rec.task_id);
    if (!bId || !Number.isInteger(taskId)) return;
    if (op === 'delete') {
      const existing = tasks.get(taskKey(bId, taskId));
      if (!existing) return;
      if (type === 'agent') {
        const rawSubId = String(rec.id || '');
        const sub = contract.safeId(rawSubId);
        if (sub && existing.openSubagents.has(sub)) {
          existing.openSubagents.delete(sub);
          core.ingestEvent(bId, {
            v: VERSION, t, agent: existing.agent, session: existing.session, ws: bId,
            ev: 'subagent.stop', grade: 'exact', src: 'entomatica:agent', sub
          }, { taskId, root: existing.root, rawSubId });
        }
      }
      return;
    }
    const entry = ensureTaskEntry(bId, taskId, rec);
    // Never resurrect historical done/failed/cancelled/queued tasks from activity snapshots or late events.
    if (
      entry.ended ||
      entry.state === 'done' ||
      entry.state === 'failed' ||
      entry.state === 'cancelled' ||
      entry.state === 'queued'
    ) {
      return;
    }
    if (type === 'agent') {
      const isSubPre = Boolean(rec.parent) || (typeof rec.depth === 'number' && rec.depth > 0) ||
        rec.role === 'subagent' || rec.role === 'worker' || rec.role === 'helper';
      const recState = String(rec.state || '').toLowerCase();
      if (!isSubPre && (recState === 'done' || recState === 'failed' || recState === 'cancelled' || recState === 'completed' || recState === 'queued')) {
        if (!entry.started) {
          entry.ended = recState !== 'queued';
          entry.state = recState;
        }
        return;
      }
    }
    if (!entry.started) {
      entry.started = true;
      core.ingestEvent(bId, {
        v: VERSION,
        t,
        agent: entry.agent,
        session: entry.session,
        ws: bId,
        ev: 'session.start',
        grade: 'derived',
        src: 'entomatica:activity',
        root: { name: entry.root.name, card: '#' + taskId },
        ...(entry.title ? { title: entry.title } : {})
      }, { taskId, root: entry.root, dedupe: false });
    }

    const meta = { taskId, root: entry.root };

    if (type === 'agent') {
      const isSub = Boolean(rec.parent) || (typeof rec.depth === 'number' && rec.depth > 0) ||
        rec.role === 'subagent' || rec.role === 'worker' || rec.role === 'helper';
      const state = String(rec.state || '').toLowerCase();
      if (!isSub) {
        /** @type {Record<string, any>} */
        const info = {};
        const model = contract.safeName(rec.model || '');
        const effort = contract.safeName(rec.effort || '');
        if (model && model !== entry.model) { entry.model = model; info.model = model; }
        if (effort && effort !== entry.effort) { entry.effort = effort; info.effort = effort; }
        if (Object.keys(info).length) {
          core.ingestEvent(bId, {
            v: VERSION, t, agent: entry.agent, session: entry.session, ws: bId,
            ev: 'session.info', grade: 'exact', src: 'entomatica:agent', ...info
          }, { ...meta, dedupe: false });
        }
        return;
      }
      const rawSubId = String(rec.id || '');
      const sub = contract.safeId(rawSubId);
      if (!sub) return;
      const ended = state === 'completed' || state === 'failed' || state === 'interrupted' || Boolean(rec.ended);
      if (!ended && !entry.openSubagents.has(sub)) {
        entry.openSubagents.add(sub);
        const subType = contract.safeName(rec.title || rec.role || 'subagent') || 'subagent';
        core.ingestEvent(bId, {
          v: VERSION, t, agent: entry.agent, session: entry.session, ws: bId,
          ev: 'subagent.start', grade: 'exact', src: 'entomatica:agent',
          sub, type: subType
        }, { ...meta, rawSubId });
      } else if (ended && entry.openSubagents.has(sub)) {
        entry.openSubagents.delete(sub);
        core.ingestEvent(bId, {
          v: VERSION, t, agent: entry.agent, session: entry.session, ws: bId,
          ev: 'subagent.stop', grade: 'exact', src: 'entomatica:agent',
          sub,
          ...(Number.isSafeInteger(rec.steps) && rec.steps >= 0 ? { calls: rec.steps } : {})
        }, { ...meta, rawSubId });
      }
      return;
    }

    if (type === 'call') {
      const rawCallId = String(rec.call_id || '');
      const call = contract.safeId(rawCallId);
      if (!call) return;
      const state = String(rec.state || rec.phase || '').toLowerCase();
      const isEnd = state === 'end' || state === 'error';
      const byRaw = typeof rec.by_subagent === 'string' && rec.by_subagent
        ? rec.by_subagent
        : (rec.by_subagent === true && typeof rec.agent_id === 'string' && rec.agent_id)
          ? rec.agent_id
          : (typeof rec.agent_id === 'string' && entry.openSubagents.has(contract.safeId(rec.agent_id)) ? rec.agent_id : '');
      const by = byRaw ? contract.safeId(String(byRaw)) : '';
      const server = contract.safeName(rec.mcp_server || rec.server || '');
      const toolName = contract.safeName(rec.mcp_tool || rec.tool || rec.name || 'tool') || 'tool';
      const cls = normalizeClass(rec.class, toolName);
      const turn = rec.turn ? contract.safeId(String(rec.turn)) : '';

      if (server) {
        if (!isEnd) {
          core.ingestEvent(bId, {
            v: VERSION, t, agent: entry.agent, session: entry.session, ws: bId,
            ev: 'mcp.start', grade: 'exact', src: 'entomatica:call',
            call, server, tool: toolName,
            ...(by ? { by } : {}),
            ...(turn ? { turn } : {})
          }, { ...meta, rawCallId });
        } else {
          const ok = typeof rec.ok === 'boolean' ? rec.ok : (state === 'error' || Boolean(rec.error) ? false : true);
          const errorKind = !ok ? (VALID_ERRORS.has(rec.error) ? rec.error : 'tool_error') : undefined;
          core.ingestEvent(bId, {
            v: VERSION, t, agent: entry.agent, session: entry.session, ws: bId,
            ev: 'mcp.end', grade: 'exact', src: 'entomatica:call',
            call, server, tool: toolName, ok,
            ...(Number.isFinite(rec.duration_ms) && rec.duration_ms >= 0 ? { ms: Math.round(rec.duration_ms) } : {}),
            ...(errorKind ? { error: errorKind } : {}),
            ...(by ? { by } : {})
          }, { ...meta, rawCallId });
        }
      } else {
        if (!isEnd) {
          core.ingestEvent(bId, {
            v: VERSION, t, agent: entry.agent, session: entry.session, ws: bId,
            ev: 'tool.start', grade: 'exact', src: 'entomatica:call',
            call, tool: toolName, class: cls,
            ...(by ? { by } : {}),
            ...(turn ? { turn } : {})
          }, { ...meta, rawCallId });
        } else {
          const ok = typeof rec.ok === 'boolean' ? rec.ok : (state === 'error' || Boolean(rec.error) ? false : true);
          const errorKind = !ok ? (VALID_ERRORS.has(rec.error) ? rec.error : 'tool_error') : undefined;
          core.ingestEvent(bId, {
            v: VERSION, t, agent: entry.agent, session: entry.session, ws: bId,
            ev: 'tool.end', grade: 'exact', src: 'entomatica:call',
            call, tool: toolName, ok,
            ...(Number.isFinite(rec.duration_ms) && rec.duration_ms >= 0 ? { ms: Math.round(rec.duration_ms) } : {}),
            ...(errorKind ? { error: errorKind } : {}),
            ...(by ? { by } : {})
          }, { ...meta, rawCallId });
        }
      }
      return;
    }

    if (type === 'resource') {
      const kind = normalizeResourceKind(rec.kind);
      const op = normalizeResourceOp(rec.op);
      const call = rec.call_id ? contract.safeId(String(rec.call_id)) : '';
      const server = rec.server ? contract.safeName(String(rec.server)) : '';
      /** @type {Record<string, any>} */
      const ev = {
        v: VERSION,
        t,
        agent: entry.agent,
        session: entry.session,
        ws: bId,
        ev: 'resource.touch',
        grade: 'exact',
        src: 'entomatica:resource',
        kind,
        op,
        ...(call ? { call } : {}),
        ...(server ? { server } : {})
      };
      if (kind === 'url') {
        const clean = contract.cleanUrl(rec.url || rec.target || rec.path || '');
        if (!clean) return;
        ev.url = clean;
      } else if (kind === 'file' || kind === 'dir') {
        const clean = normalizeResourcePath(rec.path || rec.target || '', Boolean(rec.outside || rec.outside_workspace), entry.cwd);
        if (!clean) return;
        ev.path = clean;
      }
      core.ingestEvent(bId, ev, meta);
      return;
    }

    if (type === 'context') {
      const used = Number.isSafeInteger(rec.used_tokens) && rec.used_tokens > 0 ? rec.used_tokens : 0;
      const limit = Number.isSafeInteger(rec.limit_tokens) && rec.limit_tokens > 0 ? rec.limit_tokens : 0;
      const model = contract.safeName(rec.model || '');
      const effort = contract.safeName(rec.effort || '');
      /** @type {Record<string, any>} */
      const info = {};
      if (used && used !== entry.context) { entry.context = used; info.context = used; }
      if (limit && limit !== entry.contextMax) { entry.contextMax = limit; info.contextMax = limit; }
      if (model && model !== entry.model) { entry.model = model; info.model = model; }
      if (effort && effort !== entry.effort) { entry.effort = effort; info.effort = effort; }
      if (Object.keys(info).length) {
        core.ingestEvent(bId, {
          v: VERSION, t, agent: entry.agent, session: entry.session, ws: bId,
          ev: 'session.info', grade: 'exact', src: 'entomatica:context', ...info
        }, { ...meta, dedupe: false });
      }
      if (typeof rec.wait_why === 'string' && rec.wait_why) {
        const why = /perm|approv/i.test(rec.wait_why) ? 'permission' : 'question';
        const waitTool = contract.safeName(rec.wait_tool || '');
        if (!entry.waiting || entry.waitWhy !== why || entry.waitTool !== waitTool) {
          entry.waiting = true;
          entry.waitWhy = why;
          entry.waitTool = waitTool;
          core.ingestEvent(bId, {
            v: VERSION, t, agent: entry.agent, session: entry.session, ws: bId,
            ev: 'wait.start', grade: 'exact', src: 'entomatica:context',
            why, ...(waitTool ? { tool: waitTool } : {})
          }, { ...meta, dedupe: false });
        }
      }
    }
  }

  /** Translate one `board.processes` record. */
  function applyProcessRecord(boardId, rec) {
    if (!rec || typeof rec !== 'object') return;
    const bId = typeof rec.board_id === 'string' && rec.board_id ? rec.board_id : boardId;
    const taskId = Number(rec.task_id);
    if (!bId || !Number.isInteger(taskId)) return;
    const entry = tasks.get(taskKey(bId, taskId));
    if (!entry || !entry.started) return;
    const t = normalizeMs(rec.started || rec.ended, now());
    if (rec.kind === 'asks' && rec.state === 'running' && !entry.waiting) {
      entry.waiting = true;
      entry.waitWhy = 'question';
      core.ingestEvent(bId, {
        v: VERSION, t, agent: entry.agent, session: entry.session, ws: bId,
        ev: 'wait.start', grade: 'derived', src: 'entomatica:proc', why: 'question'
      }, { taskId, dedupe: false });
    }
  }

  /* ---------- sync & stream lifecycle ---------- */

  function forgetBoard(id) {
    core.clearBoard(id, 'board-closed');
    for (const [tk, entry] of tasks) if (entry.boardId === id) tasks.delete(tk);
  }

  /** Put the viewers that chose one of these boards back on it. */
  function restoreScopes(ids) {
    for (const [viewerId, scope] of viewerScope) if (ids.includes(scope) && !isClosed(scope)) core.setViewerScope(viewerId, scope);
  }

  /**
   * Take the bus's list of boards. Returns the boards that are new, opened or closed since the last one; what was
   * shown of them, and of boards that are gone, is cleared.
   * @param {any[]} boardList
   */
  function takeBoards(boardList) {
    const next = new Map(boardList.filter(b => b && typeof b.board_id === 'string').map(b => [b.board_id, b]));
    const changed = [...next.keys()].filter(id => !boards.has(id) || isClosed(id) !== (next.get(id).active === false));
    const gone = [...boards.keys()].filter(id => !next.has(id));
    for (const id of [...changed, ...gone]) forgetBoard(id);
    for (const id of gone) unread.delete(id);
    boards.clear();
    for (const [id, b] of next) boards.set(id, b);
    core.setBoards([...next.values()].filter(b => b.active !== false));
    return { changed, gone };
  }

  const grantedTopics = () => ['board.tasks', 'board.activity', 'board.processes'].filter(tp => bus.hasGrant(tp));

  /** Apply ordered snapshots (`board.tasks` first so sessions exist before `board.activity`). */
  async function loadSnapshots(scopeBoard, topics) {
    let cutCursor = '', ok = true;
    for (const topic of topics) {
      try {
        const snap = await bus.snapshotAll(scopeBoard, topic);
        if (snap.cut_cursor) cutCursor = snap.cut_cursor;
        for (const rec of snap.records) {
          const recBoard = typeof rec?.board_id === 'string' ? rec.board_id : (scopeBoard === '*' ? '' : scopeBoard);
          if (topic === 'board.tasks') applyTaskRecord(recBoard, rec, 'upsert');
          else if (topic === 'board.activity') applyActivityRecord(recBoard, rec);
          else if (topic === 'board.processes') applyProcessRecord(recBoard, rec);
        }
      } catch (err) {
        ok = false;
        log('warn', 'snapshot(' + topic + ') failed: ' + (err instanceof Error ? err.message : String(err)));
      }
    }
    return { cutCursor, ok };
  }

  function inTurn(job) {
    const run = syncing.then(job);
    syncing = run.catch(() => {});
    return run;
  }

  const syncFromBus = () => inTurn(syncNow);

  /** Show the boards that were opened since the last look, and drop the ones that were closed. */
  const refreshBoards = () => inTurn(async () => {
    if (!bus.isConnected()) return;
    // The last sync did not get as far as a live subscription: without one, what is shown would stand still.
    if (!activeStreams.size && grantedTopics().length) return syncNow();
    const res = await bus.boardsList();
    if (!Array.isArray(res?.boards)) return;
    const { changed, gone } = takeBoards(res.boards);
    if (!changed.length && !gone.length && !unread.size) return;
    for (const id of new Set([...changed, ...unread])) {
      if (unread.has(id)) forgetBoard(id);      // it may have been read in part
      if ((await loadSnapshots(id, grantedTopics())).ok) unread.delete(id); else unread.add(id);
    }
    restoreScopes(changed);
    broadcastAllViewers(hubStatusMessage());
    const { built } = core.flushWorkspaces();
    await publishSlots(built);
  });

  async function syncNow() {
    if (!bus.isConnected()) return;
    activeStreams.clear();

    // 1. Discover boards
    let boardList = [];
    try {
      const res = await bus.boardsList();
      if (Array.isArray(res?.boards)) boardList = res.boards;
    } catch (err) {
      log('warn', 'boards.list failed: ' + (err instanceof Error ? err.message : String(err)));
    }
    const { changed } = takeBoards(boardList);
    unread.clear();

    // 2. Determine which topics we have grants for
    const topics = grantedTopics();
    if (!topics.length) {
      broadcastAllViewers(hubStatusMessage());
      return;
    }

    const scopeBoard = bus.hasGrant('board.multi') ? '*' : (boardList[0]?.board_id || '');
    if (!scopeBoard) {
      broadcastAllViewers(hubStatusMessage());
      return;
    }

    // 3. Take the snapshots
    const { cutCursor } = await loadSnapshots(scopeBoard, topics);
    restoreScopes(changed);

    // 4. Subscribe live from cut_cursor
    try {
      const sub = await bus.subscribe(scopeBoard, topics, cutCursor || undefined);
      if (sub && typeof sub.stream === 'string') activeStreams.add(sub.stream);
    } catch (err) {
      log('warn', 'subscribe failed: ' + (err instanceof Error ? err.message : String(err)));
    }

    broadcastAllViewers(hubStatusMessage());
    const { built } = core.flushWorkspaces();
    await publishSlots(built);
  }

  /* ---------- UI Event Handling (VS Code Panel + Browser View) ---------- */

  /** Register a viewer sink (e.g. a browser SSE client or Entomatica panel). */
  function registerViewer(viewerId, sink) {
    viewerSinks.set(viewerId, sink);
  }

  function unregisterViewer(viewerId) {
    viewerSinks.delete(viewerId);
    viewerWatch.delete(viewerId);
    viewerScope.delete(viewerId);
    core.detachViewer(viewerId);
  }

  /**
   * Handle one inbound UI message from either Entomatica's VS Code panel (`ui.event`)
   * or a browser tab (`web-server.js`).
   * @param {string} viewerId
   * @param {Record<string, any>} msg
   */
  async function handleViewerMessage(viewerId, msg) {
    if (!msg || typeof msg !== 'object') return;
    const type = typeof msg.type === 'string' ? msg.type : '';

    if (type === 'ready' || type === 'panel_opened') {
      const p = prefs.get();
      sendToViewer(viewerId, hubStatusMessage());
      sendToViewer(viewerId, settingsMessage());
      sendToViewer(viewerId, themesMessage());
      viewerScope.set(viewerId, p.scope || ALL);
      core.attachViewer(viewerId, p.scope || ALL);
      return;
    }

    if (type === 'panel_closed') {
      unregisterViewer(viewerId);
      return;
    }

    if (type === 'scope' && typeof msg.scope === 'string') {
      prefs.setSetting('scope', msg.scope);
      viewerScope.set(viewerId, msg.scope);
      core.setViewerScope(viewerId, msg.scope);
      return;
    }

    if (type === 'setting' && typeof msg.key === 'string') {
      if (prefs.setSetting(msg.key, msg.value)) {
        broadcastAllViewers(settingsMessage());
        if (msg.key === 'remote.showHostSummary' || msg.key === 'showHostSummary') {
          broadcastAllViewers(hubStatusMessage());
        }
      }
      return;
    }

    if (type === 'theme-colours' && (typeof msg.theme === 'string' || typeof msg.id === 'string') && msg.colours) {
      const themeId = typeof msg.theme === 'string' ? msg.theme : msg.id;
      if (prefs.setThemeColours(themeId, msg.colours)) {
        broadcastAllViewers(themesMessage());
      }
      return;
    }

    if (type === 'theme-reset') {
      const themeId = typeof msg.theme === 'string' ? msg.theme : (typeof msg.id === 'string' ? msg.id : undefined);
      if (prefs.resetTheme(themeId)) {
        broadcastAllViewers(themesMessage());
      }
      return;
    }

    if (type === 'act' && msg.target && typeof msg.action === 'string') {
      await handleAction(viewerId, msg);
      return;
    }

    if (type === 'thinking' || type === 'session-older') {
      await handleThinkingOrContent(viewerId, msg, type === 'session-older');
      return;
    }

    if (type === 'call-details') {
      await handleCallDetails(viewerId, msg);
      return;
    }

    if (type === 'file-history') {
      await handleFileHistory(viewerId, msg);
      return;
    }

    if (type === 'replay-list') {
      const ended = [...tasks.values()]
        .filter(t => t.ended)
        .map(t => ({
          board_id: t.boardId,
          task_id: t.taskId,
          agent: t.agent,
          title: t.title || ('Task #' + t.taskId),
          state: t.state
        }));
      sendToViewer(viewerId, { v: VERSION, type: 'replay-list', sessions: ended });
      return;
    }

    if (type === 'replay-open') {
      await handleReplayOpen(viewerId, msg);
      return;
    }

    if (type === 'export-replay' && Array.isArray(msg.events)) {
      try {
        const bundle = replayExport.buildBundle(msg.events, msg.meta || {});
        sendToViewer(viewerId, {
          v: VERSION,
          type: 'replay-exported',
          filename: replayExport.defaultFilename(bundle),
          content: JSON.stringify(bundle, null, 2) + '\n'
        });
      } catch (err) {
        sendToViewer(viewerId, {
          v: VERSION,
          type: 'replay-exported',
          error: err instanceof Error ? err.message : String(err)
        });
      }
      return;
    }

    if (type === 'import-replay' && typeof msg.content === 'string') {
      try {
        const bundle = replayExport.parseReplayBundle(msg.content);
        const markers = replayExport.extractMarkers(bundle.events);
        sendToViewer(viewerId, { v: VERSION, type: 'replay-data', bundle, markers });
      } catch (err) {
        sendToViewer(viewerId, {
          v: VERSION,
          type: 'replay-data',
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  }

  async function handleAction(viewerId, msg) {
    if (!bus.isConnected() || !bus.hasGrant('action.focus')) {
      sendToViewer(viewerId, { v: VERSION, type: 'action-result', ok: false, reason: 'permission_needed' });
      return;
    }
    const resolved = core.resolve(msg.target);
    if (resolved.kind === 'none' || resolved.kind === 'outside') return;

    try {
      if (msg.action === 'focus' && (resolved.kind === 'session' || resolved.kind === 'subagent')) {
        if (resolved.boardId && Number.isInteger(resolved.taskId)) {
          await bus.focusSession({
            board_id: resolved.boardId,
            task_id: resolved.taskId,
            ...(resolved.rawSubId ? { agent_id: resolved.rawSubId } : {})
          });
        }
        return;
      }
      if (msg.action === 'open') {
        if (resolved.kind === 'url' && resolved.urls && resolved.urls[0]) {
          await bus.openUrl({ url: resolved.urls[0] });
          return;
        }
        if ((resolved.kind === 'file' || resolved.kind === 'dir') && resolved.boardId) {
          await bus.focusFile({
            board_id: resolved.boardId,
            ...(Number.isInteger(resolved.taskId) ? { task_id: resolved.taskId } : {}),
            path: resolved.outside ? (resolved.absPath || resolved.path) : resolved.path,
            mode: msg.mode === 'diff' ? 'diff' : 'open',
            ...(resolved.outside ? { outside_worktree: true } : {})
          });
        }
      }
    } catch (err) {
      log('warn', 'action(' + msg.action + ') failed: ' + (err instanceof Error ? err.message : String(err)));
    }
  }

  /** Coerce object or string target into a `{ id, class? }` target for `core.resolve()`. */
  function normalizeSessionTarget(rawTarget, sub) {
    if (!rawTarget) return null;
    if (typeof rawTarget === 'string') {
      if (/^[asr]:/.test(rawTarget)) return { id: rawTarget, ...(rawTarget.startsWith('s:') ? { class: 'subagent' } : {}) };
      if (typeof sub === 'string' && sub) return { id: 's:' + rawTarget + ':' + sub, class: 'subagent' };
      return { id: 'a:' + rawTarget };
    }
    if (typeof rawTarget === 'object' && typeof rawTarget.id === 'string') return rawTarget;
    return null;
  }

  /** Normalize optional epoch timestamps (seconds or ms) preserving `null` when absent. */
  function optMs(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return null;
    return normalizeMs(ts, null);
  }

  /** Sort items newest-first by `at` (preserving reverse-arrival order when timestamps tie or are absent). */
  function newestFirst(list) {
    return list
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => {
        const ta = typeof a.item.at === 'number' ? a.item.at : -Infinity;
        const tb = typeof b.item.at === 'number' ? b.item.at : -Infinity;
        return tb !== ta ? tb - ta : b.idx - a.idx;
      })
      .map(x => x.item);
  }

  async function handleThinkingOrContent(viewerId, msg, isOlder) {
    if (!isOlder && msg.target === null) {
      viewerWatch.delete(viewerId);
      return;
    }
    const watched = viewerWatch.get(viewerId);
    const target = normalizeSessionTarget(msg.target || (typeof msg.id === 'string' ? { id: msg.id } : null), msg.sub) ||
      (isOlder && watched ? watched.target : null);
    if (!target || typeof target.id !== 'string') return;
    const id = target.id;
    const cursor = msg.cursor || msg.from || (isOlder && watched ? watched.nextCursor : null);

    if (!bus.isConnected() || !bus.hasGrant('inspect.ondemand')) {
      sendToViewer(viewerId, {
        v: VERSION,
        type: 'thinking',
        id,
        state: 'permission-needed',
        recorded: 0,
        unrecorded: 0,
        more: 0,
        whole: true,
        thoughts: []
      });
      return;
    }

    const resolved = core.resolve(target);
    if ((resolved.kind !== 'session' && resolved.kind !== 'subagent') || !resolved.boardId || !Number.isInteger(resolved.taskId)) {
      sendToViewer(viewerId, {
        v: VERSION,
        type: 'thinking',
        id,
        state: 'gone',
        recorded: 0,
        unrecorded: 0,
        more: 0,
        whole: true,
        thoughts: []
      });
      return;
    }

    try {
      const conv = await bus.inspectConversation({
        board_id: resolved.boardId,
        task_id: resolved.taskId,
        ...(resolved.rawSubId ? { agent_id: resolved.rawSubId } : {}),
        direction: 'backward',
        ...(cursor ? { cursor: String(cursor) } : {}),
        limit: 80
      });

      const entries = Array.isArray(conv?.entries) ? conv.entries : [];
      const rawThoughts = Array.isArray(conv?.thoughts)
        ? conv.thoughts
        : entries.filter(e => e && e.kind === 'thinking' && typeof e.text === 'string').map(e => ({ at: e.at, text: e.text }));
      const thoughts = newestFirst(
        rawThoughts
          .filter(x => x && typeof x.text === 'string' && x.text.trim())
          .map(x => ({ at: optMs(x.at), text: x.text.slice(0, 16384) }))
      ).slice(0, 200);
      const recordedCount = Number.isSafeInteger(conv?.recorded_thoughts) && conv.recorded_thoughts >= thoughts.length
        ? conv.recorded_thoughts
        : thoughts.length;
      const unrecorded = Number.isSafeInteger(conv?.unrecorded_thoughts) && conv.unrecorded_thoughts >= 0
        ? conv.unrecorded_thoughts
        : 0;
      const moreThoughts = Math.max(0, recordedCount - thoughts.length);
      const nextCursor = typeof conv?.next === 'string' && conv.next ? conv.next : null;
      const hasMore = Boolean(conv?.more || nextCursor);
      const whole = !Boolean(conv?.truncated || hasMore);

      viewerWatch.set(viewerId, { target, id, nextCursor });

      if (!isOlder) {
        const state = thoughts.length > 0 ? 'recorded' : unrecorded > 0 ? 'unrecorded' : 'none';
        sendToViewer(viewerId, {
          v: VERSION,
          type: 'thinking',
          id,
          state,
          recorded: recordedCount,
          unrecorded,
          more: moreThoughts,
          whole,
          thoughts
        });
      }

      if (msg.content || isOlder) {
        /** @type {Array<{ command: string, output: string, at: number | null, end: number | null, call?: string }>} */
        let commands = [];
        if (!isOlder) {
          try {
            const term = await bus.inspectTerminal({
              board_id: resolved.boardId,
              task_id: resolved.taskId,
              lines: 200
            });
            if (Array.isArray(term?.commands) && term.commands.length) {
              commands = newestFirst(term.commands.map(c => ({
                command: typeof c?.command === 'string' ? c.command : '',
                output: typeof c?.output === 'string' ? c.output : '',
                at: optMs(c?.at),
                end: optMs(c?.end),
                ...(typeof (c?.call_id || c?.call) === 'string' && (c.call_id || c.call) ? { call: String(c.call_id || c.call) } : {})
              })));
            } else if (Array.isArray(term?.lines) && term.lines.length) {
              commands = [{ command: '', output: term.lines.map(String).join('\n'), at: null, end: null }];
            }
          } catch { /* terminal inspection optional */ }
        }

        const messages = newestFirst(
          entries
            .filter(e => e && (e.kind === 'prompt' || e.kind === 'user' || e.kind === 'assistant' || e.kind === 'text' || e.kind === 'message'))
            .map(e => ({
              role: (e.kind === 'prompt' || e.kind === 'user') ? 'user' : 'assistant',
              text: typeof e.text === 'string' ? e.text : '',
              at: optMs(e.at)
            }))
        );
        const tools = newestFirst(
          entries
            .filter(e => e && (e.kind === 'tool' || e.kind === 'tool_use' || e.kind === 'call'))
            .map(e => ({
              call: typeof e.call === 'string' ? e.call : '',
              tool: typeof (e.name || e.tool) === 'string' ? String(e.name || e.tool) : '',
              text: typeof e.text === 'string' ? e.text : '',
              error: Boolean(e.error),
              at: optMs(e.at)
            }))
        );

        sendToViewer(viewerId, fitPanelMessage({
          v: VERSION,
          type: isOlder ? 'session-older' : 'session-content',
          id,
          messages,
          commands,
          tools,
          more: hasMore,
          whole: !Boolean(conv?.truncated),
          from: nextCursor
        }));
      }
    } catch (err) {
      if (isOlder) {
        sendToViewer(viewerId, {
          v: VERSION,
          type: 'session-older',
          id,
          messages: [],
          commands: [],
          tools: [],
          more: false,
          whole: true
        });
      } else {
        sendToViewer(viewerId, {
          v: VERSION,
          type: 'thinking',
          id,
          state: 'unreadable',
          recorded: 0,
          unrecorded: 0,
          more: 0,
          whole: true,
          thoughts: [],
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  }

  /** Parse JSON string tool inputs cleanly so inspection.presentation extracts structured fields. */
  function parseToolInput(raw) {
    if (typeof raw !== 'string') return raw;
    const trimmed = raw.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        return JSON.parse(trimmed, (k, v) => {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') return undefined;
          return v;
        });
      } catch { /* keep as raw string */ }
    }
    return raw;
  }

  async function handleCallDetails(viewerId, msg) {
    if (msg.target === null) return;
    const reqId = msg.request;
    const target = normalizeSessionTarget(msg.target || (typeof msg.id === 'string' ? { id: msg.id } : null), msg.sub);
    const callId = typeof msg.call === 'string' ? msg.call : '';
    if (!target || typeof target.id !== 'string' || !callId) return;

    if (!bus.isConnected() || !bus.hasGrant('inspect.ondemand')) {
      sendToViewer(viewerId, {
        v: VERSION,
        type: 'call-details',
        ...(reqId !== undefined ? { request: reqId } : {}),
        id: target.id,
        call: callId,
        state: 'permission-needed'
      });
      return;
    }

    const resolved = core.resolve(target);
    if ((resolved.kind !== 'session' && resolved.kind !== 'subagent') || !resolved.boardId || !Number.isInteger(resolved.taskId)) {
      sendToViewer(viewerId, {
        v: VERSION,
        type: 'call-details',
        ...(reqId !== undefined ? { request: reqId } : {}),
        id: target.id,
        call: callId,
        state: 'missing'
      });
      return;
    }

    const sessionRec = core.session(resolved.agent + ':' + resolved.session);
    const rawCallId = (sessionRec && sessionRec.callIds && sessionRec.callIds.get(callId)) || callId;

    try {
      const res = await bus.inspectTool({
        board_id: resolved.boardId,
        task_id: resolved.taskId,
        call_id: rawCallId
      });
      const parsedInput = parseToolInput(res?.input_redacted);
      const pres = inspection.presentation({
        tool: res?.name || msg.tool,
        input: parsedInput,
        output: res?.output_redacted,
        native: res?.structured_patch ? { structuredPatch: res.structured_patch } : undefined
      }, res?.name || msg.tool);

      sendToViewer(viewerId, fitPanelMessage({
        v: VERSION,
        type: 'call-details',
        ...(reqId !== undefined ? { request: reqId } : {}),
        id: target.id,
        call: callId,
        tool: res?.name || msg.tool || '',
        state: 'ok',
        error: res?.error || null,
        durationMs: res?.duration_ms ?? null,
        truncated: Boolean(res?.truncated),
        input: inspection.displayText(parsedInput),
        output: inspection.displayText(res?.output_redacted),
        presentation: pres
      }));
    } catch (err) {
      sendToViewer(viewerId, {
        v: VERSION,
        type: 'call-details',
        ...(reqId !== undefined ? { request: reqId } : {}),
        id: target.id,
        call: callId,
        state: 'missing',
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  async function handleFileHistory(viewerId, msg) {
    if (msg.target === null) return;
    const reqId = msg.request;
    const target = typeof msg.target === 'string'
      ? { id: msg.target, class: 'file-history' }
      : (msg.target && typeof msg.target === 'object' && typeof msg.target.id === 'string')
        ? { ...msg.target, class: 'file-history' }
        : (typeof msg.id === 'string' ? { id: msg.id, class: 'file-history' } : null);
    if (!target || typeof target.id !== 'string') return;

    if (!bus.isConnected() || !bus.hasGrant('inspect.ondemand')) {
      sendToViewer(viewerId, {
        v: VERSION,
        type: 'file-history',
        ...(reqId !== undefined ? { request: reqId } : {}),
        id: target.id,
        state: 'permission-needed',
        edits: null
      });
      return;
    }

    const resolved = core.resolve(target);
    if (resolved.kind !== 'file-history' || !resolved.boardId) {
      sendToViewer(viewerId, {
        v: VERSION,
        type: 'file-history',
        ...(reqId !== undefined ? { request: reqId } : {}),
        id: target.id,
        state: 'empty',
        edits: []
      });
      return;
    }

    const normalizeEdits = list => (Array.isArray(list) ? list : []).map(e => ({
      ...e,
      label: typeof e?.label === 'string' && e.label ? e.label : 'Edited',
      at: optMs(e?.at)
    }));

    try {
      const res = await bus.inspectFileHistory({
        board_id: resolved.boardId,
        ...(Number.isInteger(resolved.taskId) ? { task_id: resolved.taskId } : {}),
        path: resolved.outside ? (resolved.absPath || resolved.path) : resolved.path,
        ...(resolved.outside ? { outside_worktree: true } : {}),
        limit: 100
      });
      const edits = normalizeEdits(res?.edits);
      sendToViewer(viewerId, fitPanelMessage({
        v: VERSION,
        type: 'file-history',
        ...(reqId !== undefined ? { request: reqId } : {}),
        id: target.id,
        path: resolved.path,
        state: edits.length ? 'ok' : 'empty',
        edits
      }));
    } catch (err) {
      // Fallback to inspect.file_diff if host doesn't implement file_history
      try {
        const diff = await bus.inspectFileDiff({
          board_id: resolved.boardId,
          task_id: resolved.taskId,
          path: resolved.path
        });
        const hunkText = Array.isArray(diff?.hunks) ? diff.hunks.join('\n') : '';
        const edits = hunkText ? [{ label: diff.status || 'Edited', diff: hunkText, at: now() }] : [];
        sendToViewer(viewerId, fitPanelMessage({
          v: VERSION,
          type: 'file-history',
          ...(reqId !== undefined ? { request: reqId } : {}),
          id: target.id,
          path: resolved.path,
          state: edits.length ? 'ok' : 'empty',
          edits
        }));
      } catch {
        sendToViewer(viewerId, {
          v: VERSION,
          type: 'file-history',
          ...(reqId !== undefined ? { request: reqId } : {}),
          id: target.id,
          path: resolved.path,
          state: 'error',
          edits: null,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  }

  async function handleReplayOpen(viewerId, msg) {
    if (!bus.isConnected() || !bus.hasGrant('inspect.ondemand')) {
      sendToViewer(viewerId, { v: VERSION, type: 'replay-data', error: 'permission_needed' });
      return;
    }
    const boardId = typeof msg.board_id === 'string' ? msg.board_id : '';
    const taskId = Number(msg.task_id);
    if (!boardId || !Number.isInteger(taskId)) {
      sendToViewer(viewerId, { v: VERSION, type: 'replay-data', error: 'invalid replay target' });
      return;
    }
    try {
      const res = await bus.inspectActivityReplay({ board_id: boardId, task_id: taskId, limit: 20000 });
      const rawRecords = Array.isArray(res?.records) ? res.records : [];
      const agent = normalizeAgent(res?.provider || tasks.get(taskKey(boardId, taskId))?.agent);
      const session = sessionIdFor(boardId, taskId);
      const events = translateReplayRecords(boardId, taskId, agent, session, rawRecords);
      const bundle = replayExport.buildBundle(events, {
        agent,
        title: typeof res?.title === 'string' ? res.title : ('Task #' + taskId)
      });
      const markers = replayExport.extractMarkers(bundle.events);
      sendToViewer(viewerId, { v: VERSION, type: 'replay-data', bundle, markers });
    } catch (err) {
      sendToViewer(viewerId, {
        v: VERSION,
        type: 'replay-data',
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  /** Convert an `inspect.activity_replay` record array into canonical Wyarden events for Replay bundles. */
  function translateReplayRecords(boardId, taskId, agent, session, records) {
    /** @type {Record<string, any>[]} */
    const out = [];
    const baseT = records.length ? normalizeMs(records[0]?.at, now()) : now();
    out.push({
      v: VERSION, t: baseT, agent, session, ws: boardId,
      ev: 'session.start', grade: 'exact', src: 'entomatica:replay',
      root: { name: contract.cleanName(boards.get(boardId)?.name || 'board') || 'board', card: '#' + taskId }
    });
    for (const rec of records) {
      if (!rec || typeof rec !== 'object') continue;
      const t = normalizeMs(rec.at, baseT);
      if (rec.type === 'call') {
        const call = contract.safeId(String(rec.call_id || ''));
        if (!call) continue;
        const isEnd = rec.state === 'end' || rec.phase === 'end' || rec.phase === 'error';
        const server = contract.safeName(rec.mcp_server || rec.server || '');
        const tool = contract.safeName(rec.mcp_tool || rec.tool || rec.name || 'tool') || 'tool';
        if (server) {
          out.push(isEnd
            ? { v: VERSION, t, agent, session, ws: boardId, ev: 'mcp.end', grade: 'exact', src: 'entomatica:replay', call, server, tool, ok: rec.ok !== false }
            : { v: VERSION, t, agent, session, ws: boardId, ev: 'mcp.start', grade: 'exact', src: 'entomatica:replay', call, server, tool });
        } else {
          out.push(isEnd
            ? { v: VERSION, t, agent, session, ws: boardId, ev: 'tool.end', grade: 'exact', src: 'entomatica:replay', call, tool, ok: rec.ok !== false }
            : { v: VERSION, t, agent, session, ws: boardId, ev: 'tool.start', grade: 'exact', src: 'entomatica:replay', call, tool, class: normalizeClass(rec.class, tool) });
        }
      } else if (rec.type === 'resource') {
        const kind = normalizeResourceKind(rec.kind);
        const op = normalizeResourceOp(rec.op);
        if (kind === 'url') {
          const url = contract.cleanUrl(rec.url || rec.target || '');
          if (url) out.push({ v: VERSION, t, agent, session, ws: boardId, ev: 'resource.touch', grade: 'exact', src: 'entomatica:replay', kind, op, url });
        } else if (kind === 'file' || kind === 'dir') {
          const p = normalizeResourcePath(rec.path || rec.target || '', Boolean(rec.outside || rec.outside_workspace));
          if (p) out.push({ v: VERSION, t, agent, session, ws: boardId, ev: 'resource.touch', grade: 'exact', src: 'entomatica:replay', kind, op, path: p });
        }
      } else if (rec.type === 'agent' && (rec.parent || (rec.depth || 0) > 0)) {
        const sub = contract.safeId(String(rec.id || ''));
        if (sub) {
          const ended = rec.state === 'completed' || rec.state === 'failed' || rec.state === 'interrupted';
          out.push(ended
            ? { v: VERSION, t, agent, session, ws: boardId, ev: 'subagent.stop', grade: 'exact', src: 'entomatica:replay', sub }
            : { v: VERSION, t, agent, session, ws: boardId, ev: 'subagent.start', grade: 'exact', src: 'entomatica:replay', sub, type: contract.safeName(rec.role || 'subagent') || 'subagent' });
        }
      } else if (rec.type === 'context') {
        const used = Number.isSafeInteger(rec.used_tokens) && rec.used_tokens > 0 ? rec.used_tokens : 0;
        const limit = Number.isSafeInteger(rec.limit_tokens) && rec.limit_tokens > 0 ? rec.limit_tokens : 0;
        if (used || limit) {
          out.push({
            v: VERSION, t, agent, session, ws: boardId,
            ev: 'session.info', grade: 'exact', src: 'entomatica:replay',
            ...(used ? { context: used } : {}),
            ...(limit ? { contextMax: limit } : {})
          });
        }
      }
    }
    return out;
  }

  /* ---------- Bus event wiring ---------- */

  function attachBusListeners() {
    if (started) return;
    started = true;
    boardsTimer = setInterval(() => { refreshBoards().catch(() => { /* the next look, or a reconnect, tries again */ }); }, BOARDS_POLL_MS);
    boardsTimer.unref();

    bus.on('connected', () => {
      syncFromBus().catch(err => log('warn', 'syncFromBus error: ' + (err instanceof Error ? err.message : String(err))));
    });

    bus.on('disconnected', () => {
      activeStreams.clear();
      lastPillJson = '';
      activeCardBadges.clear();
      broadcastAllViewers(hubStatusMessage());
    });

    bus.on('grants.changed', () => {
      if (!bus.hasGrant('board.tasks') && !bus.hasGrant('board.activity')) {
        core.reset('revoked');
        tasks.clear();
      }
      syncFromBus().catch(err => log('warn', 'resync after grants.changed failed: ' + (err instanceof Error ? err.message : String(err))));
    });

    bus.on('gap', () => {
      syncFromBus().catch(err => log('warn', 'resync after gap failed: ' + (err instanceof Error ? err.message : String(err))));
    });

    bus.on('event', params => {
      if (!params || typeof params !== 'object') return;
      const { stream, seq, board_id, topic, op, record } = params;
      const normOp = op === 'delete' ? 'delete' : 'upsert';
      if (topic === 'board.tasks') applyTaskRecord(board_id, record, normOp);
      else if (topic === 'board.activity') applyActivityRecord(board_id, record, normOp);
      else if (topic === 'board.processes') applyProcessRecord(board_id, record);
      if (typeof stream === 'string' && Number.isSafeInteger(seq)) {
        bus.ack(stream, seq).catch(() => {});
      }
    });

    bus.on('ui.event', params => {
      if (!params || typeof params !== 'object') return;
      const source = params.source || params.source_type;
      const panelId = params.panel_id || params.source_id || PANEL_ID;
      const event = typeof params.event === 'string' ? params.event : '';
      const payload = params.payload;
      if (source === 'panel' || !source) {
        const viewerId = 'panel:' + panelId;
        if (!viewerSinks.has(viewerId) && event !== 'panel_closed') {
          registerViewer(viewerId, {
            kind: 'panel',
            panelId,
            send: message => {
              if (!bus.isConnected() || !bus.hasGrant('ui.panel')) return;
              bus.uiPanelPost({ panel_id: panelId, message: fitPanelMessage(message) }).catch(err => {
                log('warn', 'ui.panel.post failed: ' + (err instanceof Error ? err.message : String(err)));
              });
            }
          });
        }
        const msg = (payload && typeof payload === 'object' && typeof payload.type === 'string')
          ? payload
          : { v: VERSION, type: event, ...(payload && typeof payload === 'object' ? payload : {}) };
        handleViewerMessage(viewerId, msg).catch(err => {
          log('warn', 'ui.event handler error: ' + (err instanceof Error ? err.message : String(err)));
        });
      }
    });
  }

  function stop() {
    if (slotTimer) { clearTimeout(slotTimer); slotTimer = null; }
    if (boardsTimer) { clearInterval(boardsTimer); boardsTimer = null; }
    viewerSinks.clear();
    viewerWatch.clear();
    viewerScope.clear();
  }

  return {
    attachBusListeners,
    syncFromBus,
    refreshBoards,
    stop,
    registerViewer,
    unregisterViewer,
    handleViewerMessage,
    applyTaskRecord,
    applyActivityRecord,
    applyProcessRecord,
    buildPillDescriptor,
    buildCardBadges,
    hubStatusMessage,
    translateReplayRecords
  };
}

module.exports = {
  createEntoAdapter,
  normalizeAgent,
  sessionIdFor,
  normalizeMs,
  normalizeClass,
  normalizeResourceKind,
  normalizeResourceOp,
  normalizeResourcePath,
  fitPanelMessage,
  PANEL_ID,
  SLOT_PILL,
  SLOT_BADGE
};
