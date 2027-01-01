// @ts-check
(function (root) {
  'use strict';
  const VERSION = 1;
  const DIRECT = { hub: 'onHub', thinking: 'onThinking', 'call-details': 'onCallDetails', 'session-content': 'onSessionContent', 'session-older': 'onSessionOlder', 'file-history': 'onFileHistory' };

  /**
   * @param {{ postMessage: (message: any) => any }} api
   * @param {{ window?: any }} [options]
   */
  function create(api, options) {
    if (!api || typeof api.postMessage !== 'function') throw new Error('host feed: the VS Code API is required');
    /** @type {any} */
    const target = (options && options.window) || root;
    /** @type {Set<(event: any, scope: string) => void>} */
    const listeners = new Set();
    let started = false, listening = false;

    const feed = {
      /** @type {((state: string, scope: string, record: any) => void) | null} */ onSnapshot: null,
      /** @type {((key: string, why: any, scope: string) => void) | null} */ onDrop: null,
      /** @type {((scope: string) => void) | null} */ onRecordsEnd: null,
      /** @type {((message: any) => void) | null} */ onWorkspaces: null,
      /** @type {((message: any) => void) | null} */ onHub: null,
      /** @type {((kind: 'dark' | 'light') => void) | null} */ onKind: null,
      /** @type {((setting: any) => void) | null} */ onThemes: null,
      /** @type {((vars: Record<string, string>) => void) | null} */ onThemeVars: null,
      /** @type {((message: any) => void) | null} */ onThinking: null,
      /** @type {((message: any) => void) | null} */ onCallDetails: null,
      /** @type {((message: any) => void) | null} */ onSessionContent: null,
      /** @type {((message: any) => void) | null} */ onSessionOlder: null,
      /** @type {((message: any) => void) | null} */ onFileHistory: null,
      /** @type {((timestamps: any, alerts?: any, remote?: any) => void) | null} */ onSettings: null,
      errors: 0, lastError: '', received: 0, ignored: 0,
      /** @param {(event: any, scope: string) => void} onEvent */
      subscribe(onEvent) { listeners.add(onEvent); return () => listeners.delete(onEvent); },
      /** @param {Record<string, any>} message */
      post(message) { api.postMessage({ ...message, v: VERSION }); },
      start() { listen(); if (!started) { started = true; feed.post({ type: 'ready' }); } },
      close() { if (listening) target.removeEventListener('message', onMessage); listening = false; },
      handle
    };

    function call(fn, args) {
      if (typeof fn !== 'function') return;
      try { fn.apply(null, args); } catch (e) {
        feed.errors++; feed.lastError = String(e && e.message || e);
        if (root.console) root.console.warn('monitor host feed: ' + feed.lastError);
      }
    }
    function record(r, scope) {
      if (!r || typeof r !== 'object') { feed.ignored++; return; }
      if (r.ctl === 'snapshot') { if (typeof r.state === 'string') call(feed.onSnapshot, [r.state, typeof r.scope === 'string' ? r.scope : scope, r]); else feed.ignored++; }
      else if (r.ctl === 'drop') { if (typeof r.key === 'string' && r.key) call(feed.onDrop, [r.key, r.why, scope]); else feed.ignored++; }
      else if (typeof r.ev === 'string') { for (const fn of [...listeners]) call(fn, [r, scope]); }
      else feed.ignored++;
    }
    function handle(m) {
      if (!m || typeof m !== 'object' || m.v !== VERSION || typeof m.type !== 'string') { feed.ignored++; return; }
      feed.received++;
      if (m.type === 'records') { if (Array.isArray(m.records)) { const s = typeof m.scope === 'string' ? m.scope : ''; for (const r of m.records) record(r, s); call(feed.onRecordsEnd, [s]); } else feed.ignored++; }
      else if (m.type === 'workspaces') { if (Array.isArray(m.list)) call(feed.onWorkspaces, [m]); else feed.ignored++; }
      else if (m.type === 'look') { if (m.kind === 'dark' || m.kind === 'light') call(feed.onKind, [m.kind]); else feed.ignored++; }
      else if (m.type === 'themes') call(feed.onThemes, [m.themes === undefined ? null : m.themes]);
      else if (m.type === 'settings') call(feed.onSettings, [m.timestamps, m.alerts, m.remote]);
      else if (m.type === 'theme-vars') { if (m.vars && typeof m.vars === 'object') call(feed.onThemeVars, [m.vars]); else feed.ignored++; }
      else if (Object.prototype.hasOwnProperty.call(DIRECT, m.type)) call(feed[DIRECT[m.type]], [m]);
      else feed.ignored++;
    }
    function onMessage(e) { try { handle(e && e.data); } catch (err) { feed.errors++; feed.lastError = String(err && err.message || err); } }
    function listen() { if (!listening && typeof target.addEventListener === 'function') { target.addEventListener('message', onMessage); listening = true; } }
    listen();
    return feed;
  }

  const api = { create, VERSION };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MonitorHostFeed = api;
})(typeof window === 'undefined' ? globalThis : window);
