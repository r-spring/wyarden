// @ts-check
/* Wyarden 3D monitor: alert state tracking and bounded alert list builders
 * (waiting, clashes, highContext, failing, longDone) used by lib/hub-core.js
 * and Entomatica ui.slots (bar.pill / card.badge).
 *
 * Clash detection scans ALL scope models (fixing the 12-column `all`-model overflow
 * blindspot) AND merges explicit engine-reported clashes from Entomatica `board.activity`.
 */
'use strict';
const { ALL, ELSEWHERE } = require('./contract.js');

const MAX_ALERTS = 12;                           // max items per alert category in workspaces payload
const HIGH_CONTEXT_ON = 0.85;                    // context usage ratio that raises a high-context alert
const HIGH_CONTEXT_OFF = 0.70;                   // ratio below which the high-context alert clears (hysteresis)
const FAIL_STREAK_MIN = 3;                       // consecutive failed tool/MCP calls that raise a failures alert
const DEFAULT_LONG_TURN_MS = 120000;             // minimum turn duration (2 min) for a long-task-finished alert
const MAX_ENGINE_CLASHES = 128;

/** Default alert-tracking fields attached to each session record. */
function initialAlertFields() {
  return {
    highContext: false,
    failStreak: 0,
    failStreakSince: 0,
    lastFailedTool: '',
    /** @type {number | null} */
    busySince: null,
    /** @type {{ at: number, durationMs: number } | null} */
    lastLongDone: null
  };
}

/**
 * Create the alert state tracker and bounded `workspaces` alert builders.
 * @param {{
 *   models: Map<string, any>,
 *   sessions: Map<string, any>,
 *   longTurnMs?: number,
 *   markWorkspaces: () => void
 * }} deps
 */
function createAlertsState({ models, sessions, longTurnMs = DEFAULT_LONG_TURN_MS, markWorkspaces }) {
  /**
   * Explicit clashes reported directly by Entomatica (`board.activity` type `"clash"`),
   * ensuring clashes are never dropped even if >12 sessions are active in one board.
   * @type {Map<string, { id: string, sessions: string[], path: string, owners: string[], kind?: string, at: number }>}
   */
  const engineClashes = new Map();

  /** First model node for `s` across its owners, falling back to `all` (which can overflow at 12 columns). */
  function agentNodeOf(s) {
    for (const scope of [...s.owners, ALL, ELSEWHERE]) {
      const model = models.get(scope);
      const node = model && model.nodes.get('a:' + s.key);
      if (node) return node;
    }
    return null;
  }

  /** Whether a session waits for its owner, read from an owner's model first. */
  function needsOwner(s) {
    const node = agentNodeOf(s);
    if (node) return node.status === 'needs';
    return s.status === 'waiting';
  }

  /** Update context-usage alert state with hysteresis (on >= 85 %, off < 70 %). */
  function updateHighContext(s) {
    if (s.context > 0 && s.contextMax > 0) {
      const ratio = s.context / s.contextMax;
      if (ratio >= HIGH_CONTEXT_ON) s.highContext = true;
      else if (ratio < HIGH_CONTEXT_OFF) s.highContext = false;
    } else {
      s.highContext = false;
    }
  }

  /** Resolve a failed tool/MCP call's name before `model.apply(e)` removes the call record. */
  function resolveFailedTool(s, e) {
    if ((e.ev !== 'tool.end' && e.ev !== 'mcp.end') || e.ok !== false) return '';
    if (e.ev === 'mcp.end') return e.server ? e.server + ' / ' + (e.tool || '') : (e.tool || '');
    if (typeof e.tool === 'string' && e.tool) return e.tool;
    for (const scope of [...s.owners, ALL, ELSEWHERE]) {
      const m = models.get(scope);
      const call = m && m.sessions.get(s.key)?.calls.get(e.call);
      const node = call && m.nodes.get(call.target);
      if (node && typeof node.tool === 'string' && node.tool) return node.tool;
    }
    return '';
  }

  /** Update consecutive failure streaks, long-turn state, and end-of-session resets after event delivery. */
  function onDelivered(s, e, et, failedToolName) {
    if (e.ev === 'tool.end' || e.ev === 'mcp.end') {
      const wasFailing = s.failStreak >= FAIL_STREAK_MIN;
      if (e.ok === false && e.interrupted !== true && e.error !== 'interrupted') {
        if (s.failStreak === 0) s.failStreakSince = et;
        s.failStreak++;
        s.lastFailedTool = String(failedToolName).slice(0, 80);
        if (s.failStreak >= FAIL_STREAK_MIN) markWorkspaces();
      } else if (e.ok === true) {
        s.failStreak = 0; s.failStreakSince = 0; s.lastFailedTool = '';
        if (wasFailing) markWorkspaces();
      }
    } else if (e.ev === 'turn.start') {
      s.lastLongDone = null;
      if (s.busySince === null) s.busySince = et;
    } else if (e.ev === 'turn.end') {
      const since = s.busySince;
      s.busySince = null;
      if (since !== null && e.outcome === 'done' && !e.asks && et - since >= longTurnMs) {
        s.lastLongDone = { at: et, durationMs: et - since };
      }
    } else if (e.ev === 'session.end') {
      s.busySince = null; s.lastLongDone = null;
      s.failStreak = 0; s.failStreakSince = 0; s.lastFailedTool = '';
      s.highContext = false;
      pruneSessionClashes(s.key);
    }
  }

  /** Record an explicit clash reported by Entomatica (`board.activity` type `"clash"`). */
  function recordEngineClash(clash) {
    if (!clash || !Array.isArray(clash.sessions) || clash.sessions.length < 1) return;
    const keys = [...new Set(clash.sessions.filter(k => typeof k === 'string' && sessions.has(k)))].sort();
    if (!keys.length) return;
    const filePath = String(clash.path || '').slice(0, 300);
    const id = keys.join('|') + '|' + filePath;
    if (engineClashes.size >= MAX_ENGINE_CLASHES && !engineClashes.has(id)) {
      engineClashes.delete(engineClashes.keys().next().value);
    }
    const owners = [...new Set(keys.flatMap(k => sessions.get(k)?.owners || []))].slice(0, 8);
    engineClashes.set(id, {
      id: String(clash.id || id).slice(0, 600),
      sessions: keys,
      path: filePath,
      owners,
      kind: typeof clash.kind === 'string' ? clash.kind : undefined,
      at: Number.isFinite(clash.at) ? clash.at : Date.now()
    });
    markWorkspaces();
  }

  /** Remove an explicit clash cleared by Entomatica (`board.activity` op `"delete"`). */
  function removeEngineClash(clash) {
    if (!clash) return;
    const keys = Array.isArray(clash.sessions)
      ? [...new Set(clash.sessions.filter(k => typeof k === 'string'))].sort()
      : [];
    const filePath = String(clash.path || '').slice(0, 300);
    let changed = false;
    if (keys.length) {
      const id = keys.join('|') + '|' + filePath;
      if (engineClashes.delete(id)) changed = true;
    }
    if (!changed && filePath) {
      for (const [id, c] of engineClashes) {
        if (c.path === filePath && (!keys.length || keys.every(k => c.sessions.includes(k)))) {
          engineClashes.delete(id);
          changed = true;
        }
      }
    }
    if (changed) markWorkspaces();
  }

  /** Remove engine clashes involving a forgotten or ended session. */
  function pruneSessionClashes(sessionKey) {
    let changed = false;
    for (const [id, c] of engineClashes) {
      if (c.sessions.includes(sessionKey)) {
        engineClashes.delete(id);
        changed = true;
      }
    }
    if (changed) markWorkspaces();
  }

  /** Clear all engine clashes belonging to a board (e.g. on board snapshot refresh). */
  function clearBoardClashes(boardId) {
    let changed = false;
    for (const [id, c] of engineClashes) {
      if (c.owners.includes(boardId)) {
        engineClashes.delete(id);
        changed = true;
      }
    }
    if (changed) markWorkspaces();
  }

  /** A waiting session, for alerts/slots: who, why, since when, and which boards own it. */
  function waitingEntry(s) {
    const node = agentNodeOf(s);
    const wait = (node && node.wait) || s.wait || {};
    return {
      key: s.key, agent: s.agent, why: wait.why || 'question',
      tool: String(wait.tool || '').slice(0, 80), since: wait.since || 0,
      title: String((node && node.title) || s.title || '').slice(0, 80),
      folder: String((node && node.root) || (s.root && s.root.name) || '').slice(0, 80),
      owners: s.owners.slice(0, 8)
    };
  }

  /** Clean display metadata shared by session-level alerts. */
  function sessionMeta(s) {
    const node = agentNodeOf(s);
    if (node) {
      return {
        title: String(node.title || '').slice(0, 80),
        folder: String(node.root || '').slice(0, 80),
        owners: s.owners.slice(0, 8)
      };
    }
    return {
      title: String(s.title || '').slice(0, 80),
      folder: String((s.root && s.root.name) || '').slice(0, 80),
      owners: s.owners.slice(0, 8)
    };
  }

  /**
   * All active file clashes across EVERY scope model (never blind past 12 sessions in `all`)
   * plus explicit Entomatica engine clashes, deduplicated by `(sorted session pair, path)`.
   */
  function allClashes() {
    /** @type {Map<string, { id: string, sessions: string[], path: string, owners: string[], kind?: string }>} */
    const byKey = new Map();
    for (const model of models.values()) {
      if (!model || !model.arcs) continue;
      for (const arc of model.arcs.values()) {
        const a = model.nodes.get(arc.a), b = model.nodes.get(arc.b);
        const keys = [a?.owner, b?.owner].filter(k => typeof k === 'string' && sessions.has(k)).sort();
        if (keys.length !== 2) continue;
        const filePath = String((arc.paths && arc.paths[0]) || '').slice(0, 300);
        const dedupeKey = keys[0] + '|' + keys[1] + '|' + filePath;
        if (byKey.has(dedupeKey)) continue;
        byKey.set(dedupeKey, {
          id: String(arc.id || dedupeKey).slice(0, 600),
          sessions: keys,
          path: filePath,
          owners: [...new Set(keys.flatMap(k => sessions.get(k).owners))].slice(0, 8)
        });
      }
    }
    for (const c of engineClashes.values()) {
      const liveKeys = c.sessions.filter(k => sessions.has(k) && !sessions.get(k).ended).sort();
      if (!liveKeys.length) continue;
      const dedupeKey = liveKeys.join('|') + '|' + c.path;
      if (byKey.has(dedupeKey)) continue;
      byKey.set(dedupeKey, {
        id: c.id,
        sessions: liveKeys,
        path: c.path,
        owners: [...new Set(liveKeys.flatMap(k => sessions.get(k).owners))].slice(0, 8),
        ...(c.kind ? { kind: c.kind } : {})
      });
    }
    return [...byKey.values()];
  }

  function clashCount() {
    return allClashes().length;
  }

  /** Bounded newest-last clash list for `workspaces` messages. */
  function clashList() {
    return allClashes().slice(-MAX_ALERTS);
  }

  /** Create a bounded collector over active sessions for one `workspaces` flush. */
  function beginBuild() {
    const waiting = [], highContext = [], failing = [], longDone = [];
    return {
      visit(s, needs) {
        if (needs && waiting.length < MAX_ALERTS) {
          const entry = waitingEntry(s);
          if (entry) waiting.push(entry);
        }
        if (s.highContext && s.context > 0 && s.contextMax > 0 && highContext.length < MAX_ALERTS) {
          highContext.push({
            key: s.key, agent: s.agent, context: s.context, contextMax: s.contextMax,
            pct: Math.round(s.context * 100 / s.contextMax), ...sessionMeta(s)
          });
        }
        if (s.failStreak >= FAIL_STREAK_MIN && failing.length < MAX_ALERTS) {
          failing.push({
            key: s.key, agent: s.agent, count: s.failStreak, tool: s.lastFailedTool,
            since: s.failStreakSince, ...sessionMeta(s)
          });
        }
        if (s.lastLongDone && longDone.length < MAX_ALERTS) {
          longDone.push({
            key: s.key, agent: s.agent, at: s.lastLongDone.at, durationMs: s.lastLongDone.durationMs,
            ...sessionMeta(s)
          });
        }
      },
      finish() {
        const clashes = allClashes();
        return { waiting, clashes: clashes.slice(-MAX_ALERTS), totalClashes: clashes.length, highContext, failing, longDone };
      }
    };
  }

  return {
    agentNodeOf,
    needsOwner,
    updateHighContext,
    resolveFailedTool,
    onDelivered,
    recordEngineClash,
    removeEngineClash,
    pruneSessionClashes,
    clearBoardClashes,
    waitingEntry,
    sessionMeta,
    allClashes,
    clashCount,
    clashList,
    beginBuild
  };
}

module.exports = {
  createAlertsState,
  initialAlertFields,
  MAX_ALERTS,
  HIGH_CONTEXT_ON,
  HIGH_CONTEXT_OFF,
  FAIL_STREAK_MIN,
  DEFAULT_LONG_TURN_MS
};
