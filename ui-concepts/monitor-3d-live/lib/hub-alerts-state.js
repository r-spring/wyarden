// @ts-check
/* Wyarden 3D monitor: hub-side alert state tracking and bounded alert list builders
 * (waiting, clashes, highContext, failing, longDone) used by lib/hub-core.js.
 */
'use strict';
const { ALL } = require('./contract.js');

const MAX_ALERTS = 12;                           // waiting sessions, clashes and opt-in alerts told to the windows, each
const HIGH_CONTEXT_ON = 0.85;                    // context usage ratio that raises a high-context alert
const HIGH_CONTEXT_OFF = 0.70;                   // ratio below which the high-context alert clears (hysteresis)
const FAIL_STREAK_MIN = 3;                       // consecutive failed tool/MCP calls that raise a failures alert
const DEFAULT_LONG_TURN_MS = 120000;             // minimum turn duration (2 min) for a long-task-finished alert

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
 * Create the hub's alert state tracker and bounded `workspaces` alert builders.
 * @param {{
 *   models: Map<string, any>,
 *   sessions: Map<string, any>,
 *   longTurnMs?: number,
 *   markWorkspaces: () => void
 * }} deps
 */
function createAlertsState({ models, sessions, longTurnMs = DEFAULT_LONG_TURN_MS, markWorkspaces }) {
  /** First model node for `s` across its owners, falling back to `all` (which can overflow at 12 columns). */
  function agentNodeOf(s) {
    for (const scope of [...s.owners, ALL]) {
      const model = models.get(scope);
      const node = model && model.nodes.get('a:' + s.key);
      if (node) return node;
    }
    return null;
  }

  /** Whether a session waits for its owner, read from an owner's model first. */
  function needsOwner(s) {
    const node = agentNodeOf(s);
    return node ? node.status === 'needs' : false;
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
    const all = models.get(ALL);
    const call = all && all.sessions.get(s.key)?.calls.get(e.call);
    const node = call && all.nodes.get(call.target);
    return node && typeof node.tool === 'string' ? node.tool : '';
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
    }
  }

  /** A waiting session, for the windows' alerts: who, why, since when, and which windows own it. */
  function waitingEntry(s) {
    const node = agentNodeOf(s);
    if (!node) return null;
    const wait = node.wait || {};
    return {
      key: s.key, agent: s.agent, why: wait.why || 'question',
      tool: String(wait.tool || '').slice(0, 80), since: wait.since || 0,
      title: String(node.title || '').slice(0, 80), folder: String(node.root || '').slice(0, 80),
      owners: s.owners.slice(0, 8)
    };
  }

  /** Clean display metadata shared by session-level alerts: tab title, folder name, and workspace owners. */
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

  /** Two sessions that wrote one file, for the windows' alerts: from the `all` model's clash arcs, newest last. */
  function clashList() {
    const all = models.get(ALL), out = [];
    for (const arc of all.arcs.values()) {
      const a = all.nodes.get(arc.a), b = all.nodes.get(arc.b);
      const keys = [a?.owner, b?.owner].filter(k => typeof k === 'string' && sessions.has(k));
      if (keys.length !== 2) continue;
      out.push({
        id: arc.id.slice(0, 600), sessions: keys, path: String(arc.paths[0] || '').slice(0, 300),
        owners: [...new Set(keys.flatMap(k => sessions.get(k).owners))].slice(0, 8)
      });
    }
    return out.slice(-MAX_ALERTS);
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
        return { waiting, clashes: clashList(), highContext, failing, longDone };
      }
    };
  }

  return {
    needsOwner,
    updateHighContext,
    resolveFailedTool,
    onDelivered,
    waitingEntry,
    sessionMeta,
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
