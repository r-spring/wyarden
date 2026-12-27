// @ts-check
(function (root) {
  'use strict';
  const VERSION = 1;
  const DIRECT = {
    hub: 'onHub',
    thinking: 'onThinking',
    'call-details': 'onCallDetails',
    'session-content': 'onSessionContent',
    'session-older': 'onSessionOlder',
    'file-history': 'onFileHistory'
  };

  /**
   * Adapt an embedded Entomatica `window.entomaticaAddon` (`onMessage`/`emit`) handle
   * to the `MonitorHostFeed` contract with zero VS Code, filesystem, or process APIs.
   * @param {{ onMessage: (cb: (msg: any) => void) => (void | (() => void)), offMessage?: (cb: (msg: any) => void) => void, emit: (message: any) => any }} addonApi
   * @param {{ onError?: (err: string) => void }} [options]
   */
  function createEmbeddedBridge(addonApi, options) {
    if (!addonApi || typeof addonApi.onMessage !== 'function' || typeof addonApi.emit !== 'function') {
      throw new Error('embedded bridge: addonApi with onMessage and emit is required');
    }
    /** @type {Set<(event: any, scope: string) => void>} */
    const listeners = new Set();
    let started = false;
    let listening = false;
    /** @type {(() => void) | null} */
    let detach = null;

    const feed = {
      /** @type {((state: string, scope: string, record: any) => void) | null} */ onSnapshot: null,
      /** @type {((key: string, why: any, scope: string) => void) | null} */ onDrop: null,
      /** @type {((scope: string) => void) | null} */ onRecordsEnd: null,
      /** @type {((message: any) => void) | null} */ onWorkspaces: null,
      /** @type {((message: any) => void) | null} */ onHub: null,
      /** @type {((kind: 'dark' | 'light') => void) | null} */ onKind: null,
      /** @type {((setting: any) => void) | null} */ onThemes: null,
      /** @type {((message: any) => void) | null} */ onThinking: null,
      /** @type {((message: any) => void) | null} */ onCallDetails: null,
      /** @type {((message: any) => void) | null} */ onSessionContent: null,
      /** @type {((message: any) => void) | null} */ onSessionOlder: null,
      /** @type {((message: any) => void) | null} */ onFileHistory: null,
      /** @type {((timestamps: any, alerts?: any) => void) | null} */ onSettings: null,
      errors: 0,
      lastError: '',
      received: 0,
      ignored: 0,
      /** @param {(event: any, scope: string) => void} onEvent */
      subscribe(onEvent) {
        listeners.add(onEvent);
        return () => listeners.delete(onEvent);
      },
      /** @param {Record<string, any>} message */
      post(message) {
        addonApi.emit({ ...message, v: VERSION });
      },
      start() {
        listen();
        if (!started) {
          started = true;
          feed.post({ type: 'ready' });
        }
      },
      close() {
        if (!listening) return;
        listening = false;
        if (typeof detach === 'function') {
          try { detach(); } catch {}
          detach = null;
        } else if (typeof addonApi.offMessage === 'function') {
          try { addonApi.offMessage(onMessage); } catch {}
        }
      },
      handle
    };

    /**
     * @param {any} fn
     * @param {any[]} args
     */
    function call(fn, args) {
      if (typeof fn !== 'function') return;
      try {
        fn.apply(null, args);
      } catch (e) {
        feed.errors++;
        feed.lastError = String((e && e.message) || e);
        if (options && typeof options.onError === 'function') options.onError(feed.lastError);
      }
    }

    /**
     * @param {any} r
     * @param {string} scope
     */
    function record(r, scope) {
      if (!r || typeof r !== 'object') { feed.ignored++; return; }
      if (r.ctl === 'snapshot') {
        if (typeof r.state === 'string') call(feed.onSnapshot, [r.state, typeof r.scope === 'string' ? r.scope : scope, r]);
        else feed.ignored++;
      } else if (r.ctl === 'drop') {
        if (typeof r.key === 'string' && r.key) call(feed.onDrop, [r.key, r.why, scope]);
        else feed.ignored++;
      } else if (typeof r.ev === 'string') {
        for (const fn of [...listeners]) call(fn, [r, scope]);
      } else {
        feed.ignored++;
      }
    }

    /** @param {any} raw */
    function handle(raw) {
      const m = raw && typeof raw === 'object' && raw.message && typeof raw.message === 'object' && typeof raw.message.type === 'string'
        ? raw.message
        : raw;
      if (!m || typeof m !== 'object' || typeof m.type !== 'string') { feed.ignored++; return; }
      if (m.v !== undefined && m.v !== VERSION) { feed.ignored++; return; }
      feed.received++;
      if (m.type === 'records') {
        if (Array.isArray(m.records)) {
          const s = typeof m.scope === 'string' ? m.scope : '';
          for (const r of m.records) record(r, s);
          call(feed.onRecordsEnd, [s]);
        } else feed.ignored++;
      } else if (m.type === 'workspaces') {
        if (Array.isArray(m.list)) call(feed.onWorkspaces, [m]);
        else feed.ignored++;
      } else if (m.type === 'look') {
        if (m.kind === 'dark' || m.kind === 'light') call(feed.onKind, [m.kind]);
        else feed.ignored++;
      } else if (m.type === 'themes') {
        call(feed.onThemes, [m.themes === undefined ? null : m.themes]);
      } else if (m.type === 'settings') {
        call(feed.onSettings, [m.timestamps, m.alerts]);
      } else if (Object.prototype.hasOwnProperty.call(DIRECT, m.type)) {
        call(feed[DIRECT[m.type]], [m]);
      } else {
        feed.ignored++;
      }
    }

    /** @param {any} payload */
    function onMessage(payload) {
      try {
        handle(payload);
      } catch (err) {
        feed.errors++;
        feed.lastError = String((err && err.message) || err);
        if (options && typeof options.onError === 'function') options.onError(feed.lastError);
      }
    }

    function listen() {
      if (listening) return;
      listening = true;
      const unsub = addonApi.onMessage(onMessage);
      detach = typeof unsub === 'function' ? unsub : null;
    }

    listen();
    return feed;
  }

  const api = { createEmbeddedBridge, VERSION };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MonitorEmbeddedBridge = api;
})(typeof window === 'undefined' ? globalThis : window);
