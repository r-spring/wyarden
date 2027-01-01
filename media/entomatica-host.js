/* Wyarden 3D monitor: seamless host adapter for Entomatica Add-on v2.
 *
 * Loaded in ui/page.html immediately before page.js. Detects the runtime environment and supplies
 * window.WyardenHost.acquireApi() (and best-effort window.acquireVsCodeApi()) when running inside:
 *   1. An Entomatica VS Code add-on panel (window.entomaticaAddon injected by clients/vscode/addons.js,
 *      even when VS Code already defines and locks window.acquireVsCodeApi)
 *   2. Wyarden's optional local browser server (<meta name="wyarden-web" content="1"> served by lib/web-server.js)
 *
 * When neither Entomatica host signal is present (test harness, demo-host.js, replay-host.js, or
 * static exported demo), this adapter does nothing so Demo, Replay and test harnesses stay 100% compatible.
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;

  const EA_VAR_RE = /^--ea-[a-z0-9-]{1,40}$/;
  const SAFE_CSS_VAL_RE = /^[#A-Za-z0-9(),.%/_"'+\s-]{1,160}$/;
  const TOKEN_STORAGE_KEY = 'wyarden:web-token';

  function copyJson(value) {
    if (value === undefined) return undefined;
    try { return JSON.parse(JSON.stringify(value)); } catch { return undefined; }
  }

  function storageGet(storage, key) {
    try {
      const raw = storage && typeof storage.getItem === 'function' ? storage.getItem(key) : null;
      return raw ? JSON.parse(raw) : undefined;
    } catch { return undefined; }
  }

  function storageSet(storage, key, value) {
    try {
      if (storage && typeof storage.setItem === 'function') storage.setItem(key, JSON.stringify(value));
    } catch { /* storage may be unavailable in restricted sandboxes */ }
  }

  function applyThemeVars(doc, vars) {
    let applied = 0;
    let kind = '';
    if (!doc || !doc.documentElement || !doc.documentElement.style || !vars || typeof vars !== 'object') {
      return { applied, kind };
    }
    const style = doc.documentElement.style;
    for (const [name, raw] of Object.entries(vars)) {
      if (!EA_VAR_RE.test(name) || typeof raw !== 'string') continue;
      const value = raw.trim();
      if (!value || !SAFE_CSS_VAL_RE.test(value)) continue;
      if (name === '--ea-kind') {
        if (value === 'light' || value === 'dark') {
          kind = value;
          doc.documentElement.dataset.eaKind = value;
        }
      }
      style.setProperty(name, value);
      applied++;
    }
    return { applied, kind };
  }

  function deliver(win, message) {
    if (!win || !message || typeof message !== 'object') return;
    if (typeof win.MessageEvent === 'function' && typeof win.dispatchEvent === 'function') {
      try {
        win.dispatchEvent(new win.MessageEvent('message', { data: message }));
        return;
      } catch { /* fall back to postMessage */ }
    }
    if (typeof win.postMessage === 'function') {
      try { win.postMessage(message, '*'); } catch { /* ignore */ }
    }
  }

  function extractToken(loc, storage, hist) {
    let token = '';
    let shouldScrub = false;
    try {
      const hash = typeof loc?.hash === 'string' ? loc.hash.replace(/^#/, '') : '';
      if (hash) {
        const hp = new URLSearchParams(hash);
        if (hp.get('token')) { token = hp.get('token').trim(); shouldScrub = true; }
      }
      if (!token && typeof loc?.search === 'string' && loc.search) {
        const sp = new URLSearchParams(loc.search);
        if (sp.get('token')) { token = sp.get('token').trim(); shouldScrub = true; }
      }
    } catch { /* ignore malformed URL params */ }
    if (token) {
      try { storage?.setItem?.(TOKEN_STORAGE_KEY, token); } catch { /* ignore */ }
      if (shouldScrub && hist && typeof hist.replaceState === 'function') {
        try { hist.replaceState(null, '', loc.pathname || '/'); } catch { /* ignore */ }
      }
      return token;
    }
    try {
      const cached = storage?.getItem?.(TOKEN_STORAGE_KEY);
      return typeof cached === 'string' ? cached.trim() : '';
    } catch { return ''; }
  }

  /** Bridge Entomatica's VS Code panel host (window.entomaticaAddon) to acquireVsCodeApi(). */
  function createPanelApi(addon, win, doc) {
    const stateKey = 'wyarden:state:' + (addon.addonId || 'wyarden') + ':' + (addon.panelId || 'monitor');
    const store = (() => { try { return win.sessionStorage; } catch { return null; } })();
    let memState = storageGet(store, stateKey);
    let lastKind = '';

    const handleTheme = vars => {
      const res = applyThemeVars(doc, vars);
      if (res.applied) deliver(win, { v: 1, type: 'theme-vars', vars });
      if (res.kind && res.kind !== lastKind) {
        lastKind = res.kind;
        deliver(win, { v: 1, type: 'look', kind: res.kind });
      }
    };

    if (addon.theme && typeof addon.theme === 'object') {
      const res = applyThemeVars(doc, addon.theme);
      if (res.kind) lastKind = res.kind;
    }

    const onThemeEvent = e => {
      if (e && e.detail && typeof e.detail === 'object') handleTheme(e.detail);
    };
    if (typeof win.addEventListener === 'function') {
      win.addEventListener('entomatica-theme', onThemeEvent);
    }

    let subscribed = false;
    const ensureSubscribed = () => {
      if (subscribed || typeof addon.onMessage !== 'function') return;
      subscribed = true;
      addon.onMessage(msg => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'theme-vars' && msg.vars && typeof msg.vars === 'object') {
          handleTheme(msg.vars);
          return;
        }
        deliver(win, msg);
      });
    };
    ensureSubscribed();

    let readySent = false;
    return Object.freeze({
      getState: () => copyJson(memState),
      setState: next => {
        memState = copyJson(next);
        storageSet(store, stateKey, memState);
        return next;
      },
      postMessage: message => {
        const msg = message && typeof message === 'object' ? message : { type: 'message', payload: message };
        if (msg.type === 'ready' && !readySent) {
          readySent = true;
          if (addon.theme && typeof addon.theme === 'object') {
            queueMicrotask(() => {
              const res = applyThemeVars(doc, addon.theme);
              if (res.applied) deliver(win, { v: 1, type: 'theme-vars', vars: addon.theme });
              if (res.kind) { lastKind = res.kind; deliver(win, { v: 1, type: 'look', kind: res.kind }); }
            });
          }
        }
        if (typeof addon.emit === 'function') {
          addon.emit(msg);
        } else if (typeof addon.post === 'function') {
          const ev = typeof msg.type === 'string' && /^[a-zA-Z0-9._:-]{1,64}$/.test(msg.type) ? msg.type : 'message';
          addon.post(ev, msg);
        }
      }
    });
  }

  /** Bridge Wyarden's loopback browser server (lib/web-server.js) to acquireVsCodeApi(). */
  function createWebApi(win, doc, env = {}) {
    const fetchFn = env.fetch || win.fetch?.bind(win);
    const EventSourceCtor = env.EventSource || win.EventSource;
    const setTimer = env.setTimeout || win.setTimeout.bind(win);
    const clearTimer = env.clearTimeout || win.clearTimeout.bind(win);
    const sessionStore = env.sessionStorage !== undefined ? env.sessionStorage : (() => { try { return win.sessionStorage; } catch { return null; } })();
    const stateStore = env.localStorage !== undefined ? env.localStorage : (() => { try { return win.localStorage; } catch { return sessionStore; } })();
    const stateKey = 'wyarden:state:web';
    const token = extractToken(env.location || win.location, sessionStore, env.history || win.history);

    let memState = storageGet(stateStore, stateKey);
    let source = null;
    let reconnectTimer = null;
    let backoff = 500;
    let closed = false;
    let started = false;
    let connectedOnce = false;

    const authHeaders = () => {
      const h = { 'Content-Type': 'application/json' };
      if (token) h.Authorization = 'Bearer ' + token;
      return h;
    };

    async function sendHttp(message) {
      if (typeof fetchFn !== 'function') return;
      try {
        await fetchFn('/api/message', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify(message),
          credentials: 'same-origin'
        });
      } catch {
        deliver(win, { v: 1, type: 'hub', mode: 'entomatica', connected: false, status: 'disconnected' });
      }
    }

    function scheduleReconnect() {
      if (closed || reconnectTimer !== null) return;
      const delay = backoff;
      backoff = Math.min(10000, Math.round(backoff * 1.8));
      reconnectTimer = setTimer(() => {
        reconnectTimer = null;
        void connectSse();
      }, delay);
    }

    async function connectSse() {
      if (closed || typeof fetchFn !== 'function' || typeof EventSourceCtor !== 'function') return;
      if (source) { try { source.close(); } catch { /* ignore */ } source = null; }
      try {
        const res = await fetchFn('/api/ticket', {
          method: 'POST',
          headers: authHeaders(),
          credentials: 'same-origin'
        });
        if (!res || !res.ok) throw new Error('ticket ' + (res ? res.status : 'failed'));
        const data = await res.json();
        const ticket = data && typeof data.ticket === 'string' ? data.ticket : '';
        if (!ticket) throw new Error('missing ticket');
        if (closed) return;

        const es = new EventSourceCtor('/api/events?ticket=' + encodeURIComponent(ticket));
        source = es;
        es.onopen = () => {
          backoff = 500;
          if (connectedOnce) void sendHttp({ v: 1, type: 'ready' });
          connectedOnce = true;
        };
        es.onmessage = e => {
          try {
            const msg = JSON.parse(e.data);
            if (msg && msg.type === 'theme-vars' && msg.vars) {
              const resVars = applyThemeVars(doc, msg.vars);
              if (resVars.kind) deliver(win, { v: 1, type: 'look', kind: resVars.kind });
            }
            deliver(win, msg);
          } catch { /* ignore malformed frame */ }
        };
        es.onerror = () => {
          if (source === es) { try { es.close(); } catch { /* ignore */ } source = null; }
          deliver(win, { v: 1, type: 'hub', mode: 'entomatica', connected: false, status: 'disconnected' });
          scheduleReconnect();
        };
      } catch {
        deliver(win, { v: 1, type: 'hub', mode: 'entomatica', connected: false, status: 'disconnected' });
        scheduleReconnect();
      }
    }

    if (typeof win.addEventListener === 'function') {
      win.addEventListener('beforeunload', () => {
        closed = true;
        if (reconnectTimer !== null) clearTimer(reconnectTimer);
        if (source) { try { source.close(); } catch { /* ignore */ } }
      });
    }

    return Object.freeze({
      getState: () => copyJson(memState),
      setState: next => {
        memState = copyJson(next);
        storageSet(stateStore, stateKey, memState);
        return next;
      },
      postMessage: message => {
        if (!started && message && message.type === 'ready') {
          started = true;
          void connectSse();
        }
        void sendHttp(message);
      }
    });
  }

  function install(win = root, doc = root.document) {
    if (!win) return null;
    if (win.entomaticaAddon && typeof win.entomaticaAddon.onMessage === 'function') {
      let acquired = false;
      const api = createPanelApi(win.entomaticaAddon, win, doc);
      const acquireApi = () => {
        if (acquired) throw new Error('acquireVsCodeApi may be called only once');
        acquired = true;
        return api;
      };
      try { win.acquireVsCodeApi = acquireApi; } catch { /* host may lock acquireVsCodeApi */ }
      win.WyardenHost = {
        mode: 'entomatica-panel',
        addonId: win.entomaticaAddon.addonId || '',
        panelId: win.entomaticaAddon.panelId || '',
        acquireApi
      };
      return win.WyardenHost;
    }
    if (typeof win.acquireVsCodeApi === 'function') return null;
    const webMeta = doc && typeof doc.querySelector === 'function'
      ? doc.querySelector('meta[name="wyarden-web"][content="1"]')
      : null;
    if (webMeta) {
      let acquired = false;
      const api = createWebApi(win, doc);
      const acquireApi = () => {
        if (acquired) throw new Error('acquireVsCodeApi may be called only once');
        acquired = true;
        return api;
      };
      try { win.acquireVsCodeApi = acquireApi; } catch { /* ignore */ }
      win.WyardenHost = { mode: 'web', acquireApi };
      return win.WyardenHost;
    }
    return null;
  }

  if (inNode) {
    module.exports = { install, createPanelApi, createWebApi, applyThemeVars, extractToken };
  } else {
    install(root, root.document);
  }
})(typeof window === 'undefined' ? globalThis : window);
