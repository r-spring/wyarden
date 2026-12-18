// @ts-check
'use strict';
const { ALL, ELSEWHERE } = require('./contract.js');

const MAX_ALERTS = 12, HIGH_CONTEXT_ON = 0.85, HIGH_CONTEXT_OFF = 0.70, FAIL_STREAK_MIN = 3, DEFAULT_LONG_TURN_MS = 120000;

const initialAlertFields = () => ({
  highContext: false, failStreak: 0, failStreakSince: 0, lastFailedTool: '',
  /** @type {number | null} */ busySince: null,
  /** @type {{ at: number, durationMs: number } | null} */ lastLongDone: null
});

/** @param {{ models: Map<string, any>, sessions: Map<string, any>, longTurnMs?: number, markWorkspaces: () => void }} deps */
function createAlertsState({ models, sessions, longTurnMs = DEFAULT_LONG_TURN_MS, markWorkspaces }) {
  function agentNodeOf(s) {
    for (const scope of [...s.owners, ALL, ELSEWHERE]) {
      const node = models.get(scope)?.nodes.get('a:' + s.key);
      if (node) return node;
    }
    return null;
  }
  const needsOwner = s => agentNodeOf(s)?.status === 'needs';

  function updateHighContext(s) {
    if (s.context > 0 && s.contextMax > 0) {
      const r = s.context / s.contextMax;
      if (r >= HIGH_CONTEXT_ON) s.highContext = true;
      else if (r < HIGH_CONTEXT_OFF) s.highContext = false;
    } else s.highContext = false;
  }

  function resolveFailedTool(s, e) {
    if ((e.ev !== 'tool.end' && e.ev !== 'mcp.end') || e.ok !== false) return '';
    if (e.ev === 'mcp.end') return e.server ? `${e.server} / ${e.tool || ''}` : (e.tool || '');
    if (typeof e.tool === 'string' && e.tool) return e.tool;
    for (const scope of [...s.owners, ALL, ELSEWHERE]) {
      const m = models.get(scope), call = m?.sessions.get(s.key)?.calls.get(e.call), node = call && m.nodes.get(call.target);
      if (typeof node?.tool === 'string' && node.tool) return node.tool;
    }
    return '';
  }

  function onDelivered(s, e, et, failedToolName) {
    if (e.ev === 'tool.end' || e.ev === 'mcp.end') {
      const was = s.failStreak >= FAIL_STREAK_MIN;
      if (e.ok === false && e.interrupted !== true && e.error !== 'interrupted') {
        if (s.failStreak === 0) s.failStreakSince = et;
        s.failStreak++;
        s.lastFailedTool = String(failedToolName).slice(0, 80);
        if (s.failStreak >= FAIL_STREAK_MIN) markWorkspaces();
      } else if (e.ok === true) {
        s.failStreak = 0; s.failStreakSince = 0; s.lastFailedTool = '';
        if (was) markWorkspaces();
      }
    } else if (e.ev === 'turn.start') {
      s.lastLongDone = null;
      if (s.busySince === null) s.busySince = et;
    } else if (e.ev === 'turn.end') {
      const since = s.busySince;
      s.busySince = null;
      if (since !== null && e.outcome === 'done' && !e.asks && et - since >= longTurnMs) s.lastLongDone = { at: et, durationMs: et - since };
    } else if (e.ev === 'session.end') {
      Object.assign(s, initialAlertFields());
    }
  }

  function sessionMeta(s) {
    const n = agentNodeOf(s);
    return {
      title: String((n ? n.title : s.title) || '').slice(0, 80),
      folder: String((n ? n.root : s.root?.name) || '').slice(0, 80),
      owners: s.owners.slice(0, 8)
    };
  }

  function waitingEntry(s) {
    const n = agentNodeOf(s);
    if (!n) return null;
    const w = n.wait || {};
    return { key: s.key, agent: s.agent, why: w.why || 'question', tool: String(w.tool || '').slice(0, 80), since: w.since || 0, ...sessionMeta(s) };
  }

  function clashList() {
    const all = models.get(ALL), out = [];
    for (const arc of all.arcs.values()) {
      const keys = [all.nodes.get(arc.a)?.owner, all.nodes.get(arc.b)?.owner].filter(k => typeof k === 'string' && sessions.has(k));
      if (keys.length === 2) {
        out.push({ id: arc.id.slice(0, 600), sessions: keys, path: String(arc.paths[0] || '').slice(0, 300),
          owners: [...new Set(keys.flatMap(k => sessions.get(k).owners))].slice(0, 8) });
      }
    }
    return out.slice(-MAX_ALERTS);
  }

  function beginBuild() {
    const waiting = [], highContext = [], failing = [], longDone = [];
    return {
      visit(s, needs) {
        if (needs && waiting.length < MAX_ALERTS) { const e = waitingEntry(s); if (e) waiting.push(e); }
        if (s.highContext && s.context > 0 && s.contextMax > 0 && highContext.length < MAX_ALERTS) {
          highContext.push({ key: s.key, agent: s.agent, context: s.context, contextMax: s.contextMax, pct: Math.round(s.context * 100 / s.contextMax), ...sessionMeta(s) });
        }
        if (s.failStreak >= FAIL_STREAK_MIN && failing.length < MAX_ALERTS) {
          failing.push({ key: s.key, agent: s.agent, count: s.failStreak, tool: s.lastFailedTool, since: s.failStreakSince, ...sessionMeta(s) });
        }
        if (s.lastLongDone && longDone.length < MAX_ALERTS) {
          longDone.push({ key: s.key, agent: s.agent, at: s.lastLongDone.at, durationMs: s.lastLongDone.durationMs, ...sessionMeta(s) });
        }
      },
      finish: () => ({ waiting, clashes: clashList(), highContext, failing, longDone })
    };
  }

  return { agentNodeOf, needsOwner, updateHighContext, resolveFailedTool, onDelivered, waitingEntry, sessionMeta, clashList, beginBuild };
}

module.exports = { createAlertsState, initialAlertFields, MAX_ALERTS, HIGH_CONTEXT_ON, HIGH_CONTEXT_OFF, FAIL_STREAK_MIN, DEFAULT_LONG_TURN_MS };
