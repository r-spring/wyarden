// @ts-check
/* Wyarden 3D monitor: validated atomic preference store persisted in $ENTOMATICA_ADDON_DATA_DIR/prefs.json.
 *
 * Matches media/page-settings.js & media/host-feed.js schemas 1:1:
 *   - timestamps: { style: 'time-and-age'|'time'|'age'|'off', clock: '24-hour'|'12-hour', seconds: boolean, timeZone: 'local'|'utc' }
 *   - alerts: { waiting, clash, context, failures, done }
 *   - remote: { showHostSummary }
 *   - customThemes: { [themeId]: { bg?: '#rrggbb', cls?: { agent?: '#rrggbb' }, provider?: {...}, state?: {...} } }
 */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 256 * 1024;
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const RENAMED_THEMES = { lcars: 'elbows' };
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const KEY_RE = /^[a-zA-Z0-9_-]{1,32}$/;

const TIMESTAMP_STYLES = new Set(['time-and-age', 'time', 'age', 'off']);
const CLOCK_MODES = new Set(['24-hour', '12-hour']);
const TIME_ZONES = new Set(['local', 'utc']);
const ALERT_KEYS = new Set(['waiting', 'clash', 'context', 'failures', 'done']);

const DEFAULT_PREFS = Object.freeze({
  look: 'nexus',
  theme: '',
  customThemes: /** @type {Record<string, Record<string, any>>} */ ({}),
  timestamps: {
    style: 'time-and-age',
    clock: '24-hour',
    seconds: false,
    timeZone: 'local'
  },
  alerts: {
    waiting: true,
    clash: true,
    context: false,
    failures: false,
    done: false
  },
  remote: {
    showHostSummary: true
  },
  scope: 'all'
});

/** @param {unknown} v */
function isPlain(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Sanitize one theme's colour overrides (flat `#rrggbb` keys and 1-level colour groups like `cls`/`provider`/`state`). */
function sanitizeThemeMap(colours) {
  if (!isPlain(colours)) return null;
  /** @type {Record<string, string | Record<string, string>>} */
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (colours))) {
    if (count >= 32) break;
    if (FORBIDDEN.has(k) || !KEY_RE.test(k)) continue;
    if (typeof v === 'string' && HEX_COLOR.test(v)) {
      out[k] = v.toLowerCase();
      count++;
    } else if (isPlain(v)) {
      /** @type {Record<string, string>} */
      const sub = {};
      let subCount = 0;
      for (const [sk, sv] of Object.entries(/** @type {Record<string, unknown>} */ (v))) {
        if (subCount >= 32) break;
        if (FORBIDDEN.has(sk) || !KEY_RE.test(sk)) continue;
        if (typeof sv === 'string' && HEX_COLOR.test(sv)) {
          sub[sk] = sv.toLowerCase();
          subCount++;
        }
      }
      if (subCount > 0) {
        out[k] = sub;
        count++;
      }
    }
  }
  return count > 0 ? out : null;
}

/** @param {unknown} raw */
function sanitizeCustomThemes(raw) {
  /** @type {Record<string, Record<string, any>>} */
  const out = {};
  if (!isPlain(raw)) return out;
  let count = 0;
  for (const [themeId, colours] of Object.entries(/** @type {Record<string, unknown>} */ (raw))) {
    if (count >= 32) break;
    if (FORBIDDEN.has(themeId) || !ID_RE.test(themeId)) continue;
    const mappedId = RENAMED_THEMES[themeId] || themeId;
    const clean = sanitizeThemeMap(colours);
    if (clean) {
      out[mappedId] = clean;
      count++;
    }
  }
  return out;
}

/** @param {unknown} raw */
function sanitizePrefs(raw) {
  const src = isPlain(raw) ? /** @type {Record<string, any>} */ (raw) : {};
  const rawLook = typeof src.look === 'string' && ID_RE.test(src.look) ? src.look : DEFAULT_PREFS.look;
  const look = RENAMED_THEMES[rawLook] || rawLook;
  const rawTheme = typeof src.theme === 'string' && (src.theme === '' || ID_RE.test(src.theme)) ? src.theme : DEFAULT_PREFS.theme;
  const theme = rawTheme ? (RENAMED_THEMES[rawTheme] || rawTheme) : '';

  const srcTs = isPlain(src.timestamps) ? src.timestamps : {};
  const timestamps = {
    style: typeof srcTs.style === 'string' && TIMESTAMP_STYLES.has(srcTs.style) ? srcTs.style : DEFAULT_PREFS.timestamps.style,
    clock: typeof srcTs.clock === 'string' && CLOCK_MODES.has(srcTs.clock) ? srcTs.clock : DEFAULT_PREFS.timestamps.clock,
    seconds: typeof srcTs.seconds === 'boolean' ? srcTs.seconds : DEFAULT_PREFS.timestamps.seconds,
    timeZone: typeof srcTs.timeZone === 'string' && TIME_ZONES.has(srcTs.timeZone) ? srcTs.timeZone : DEFAULT_PREFS.timestamps.timeZone
  };

  const srcAlerts = isPlain(src.alerts) ? src.alerts : {};
  const alerts = {
    waiting: typeof srcAlerts.waiting === 'boolean' ? srcAlerts.waiting : DEFAULT_PREFS.alerts.waiting,
    clash: typeof srcAlerts.clash === 'boolean' ? srcAlerts.clash : DEFAULT_PREFS.alerts.clash,
    context: typeof srcAlerts.context === 'boolean' ? srcAlerts.context : DEFAULT_PREFS.alerts.context,
    failures: typeof srcAlerts.failures === 'boolean' ? srcAlerts.failures : DEFAULT_PREFS.alerts.failures,
    done: typeof srcAlerts.done === 'boolean' ? srcAlerts.done : DEFAULT_PREFS.alerts.done
  };

  const srcRemote = isPlain(src.remote) ? src.remote : {};
  const remote = {
    showHostSummary: typeof srcRemote.showHostSummary === 'boolean'
      ? srcRemote.showHostSummary : DEFAULT_PREFS.remote.showHostSummary
  };

  const scope = typeof src.scope === 'string' && src.scope.length > 0 && src.scope.length <= 128 && !FORBIDDEN.has(src.scope)
    ? src.scope : DEFAULT_PREFS.scope;

  return {
    look,
    theme,
    customThemes: sanitizeCustomThemes(src.customThemes),
    timestamps,
    alerts,
    remote,
    scope
  };
}

function deepCloneThemes(customThemes) {
  /** @type {Record<string, Record<string, any>>} */
  const out = {};
  for (const [id, map] of Object.entries(customThemes)) {
    /** @type {Record<string, any>} */
    const copy = {};
    for (const [k, v] of Object.entries(map)) {
      copy[k] = typeof v === 'string' ? v : { ...v };
    }
    out[id] = copy;
  }
  return out;
}

/**
 * Create a file-backed or in-memory preference store.
 * @param {{ dataDir?: string | null }} [options]
 */
function createPrefsStore(options = {}) {
  const dataDir = typeof options.dataDir === 'string' && options.dataDir ? options.dataDir : null;
  const filePath = dataDir ? path.join(dataDir, 'prefs.json') : null;
  let state = load();

  function load() {
    if (!filePath) return sanitizePrefs({});
    try {
      const st = fs.lstatSync(filePath);
      if (!st.isFile() || st.size > MAX_BYTES) return sanitizePrefs({});
      const text = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(text, (k, v) => {
        if (FORBIDDEN.has(k)) throw new Error('forbidden key');
        return v;
      });
      return sanitizePrefs(parsed);
    } catch {
      return sanitizePrefs({});
    }
  }

  function save() {
    if (!filePath || !dataDir) return;
    try {
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const tmp = path.join(dataDir, '.prefs-' + process.pid + '-' + crypto.randomBytes(6).toString('hex') + '.tmp');
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flush: true });
      fs.renameSync(tmp, filePath);
    } catch {
      // Best-effort persistence: volatile/read-only data dir keeps in-memory state working.
    }
  }

  function get() {
    return {
      ...state,
      timestamps: { ...state.timestamps },
      alerts: { ...state.alerts },
      remote: { ...state.remote },
      customThemes: deepCloneThemes(state.customThemes)
    };
  }

  /**
   * Apply a UI `setting` message (`{ key, value }`).
   * @param {string} key
   * @param {unknown} value
   */
  function setSetting(key, value) {
    if (key === 'look') {
      if (typeof value === 'string' && ID_RE.test(value)) {
        state.look = RENAMED_THEMES[value] || value;
        save();
        return true;
      }
      return false;
    }
    if (key === 'theme') {
      if (typeof value === 'string' && (value === '' || ID_RE.test(value))) {
        state.theme = value ? (RENAMED_THEMES[value] || value) : '';
        save();
        return true;
      }
      return false;
    }
    if (key === 'style' || key === 'timestamps.style') {
      if (typeof value === 'string' && TIMESTAMP_STYLES.has(value)) {
        state.timestamps.style = value;
        save();
        return true;
      }
      return false;
    }
    if (key === 'clock' || key === 'timestamps.clock') {
      if (typeof value === 'string' && CLOCK_MODES.has(value)) {
        state.timestamps.clock = value;
        save();
        return true;
      }
      return false;
    }
    if (key === 'seconds' || key === 'timestamps.seconds') {
      if (typeof value === 'boolean') {
        state.timestamps.seconds = value;
        save();
        return true;
      }
      return false;
    }
    if (key === 'timeZone' || key === 'timestamps.timeZone') {
      if (typeof value === 'string' && TIME_ZONES.has(value)) {
        state.timestamps.timeZone = value;
        save();
        return true;
      }
      return false;
    }
    if (key === 'scope') {
      if (typeof value === 'string' && value.length > 0 && value.length <= 128 && !FORBIDDEN.has(value)) {
        state.scope = value;
        save();
        return true;
      }
      return false;
    }
    if (key === 'remote.showHostSummary' || key === 'showHostSummary') {
      if (typeof value === 'boolean') {
        state.remote.showHostSummary = value;
        save();
        return true;
      }
      return false;
    }
    const alertKey = key.startsWith('alerts.') ? key.slice('alerts.'.length) : key;
    if (ALERT_KEYS.has(alertKey) && typeof value === 'boolean') {
      state.alerts[/** @type {keyof typeof state.alerts} */ (alertKey)] = value;
      save();
      return true;
    }
    return false;
  }

  /** Merge flat or nested theme colour overrides (`page-settings.js` shape). */
  function setThemeColours(themeId, colours) {
    if (typeof themeId !== 'string' || !ID_RE.test(themeId) || FORBIDDEN.has(themeId)) return false;
    const mapped = RENAMED_THEMES[themeId] || themeId;
    const cleaned = sanitizeThemeMap(colours);
    if (!cleaned) return false;
    const prev = state.customThemes[mapped] || {};
    const next = { ...prev };
    for (const [k, v] of Object.entries(cleaned)) {
      if (typeof v === 'string') next[k] = v;
      else next[k] = { ...(isPlain(prev[k]) ? prev[k] : {}), ...v };
    }
    state.customThemes[mapped] = next;
    save();
    return true;
  }

  /** @param {string} [themeId] */
  function resetTheme(themeId) {
    if (!themeId) {
      state.customThemes = {};
      save();
      return true;
    }
    if (typeof themeId !== 'string' || !ID_RE.test(themeId)) return false;
    const mapped = RENAMED_THEMES[themeId] || themeId;
    delete state.customThemes[mapped];
    save();
    return true;
  }

  return { get, setSetting, setThemeColours, resetTheme, filePath };
}

module.exports = {
  createPrefsStore,
  sanitizePrefs,
  DEFAULT_PREFS,
  RENAMED_THEMES,
  TIMESTAMP_STYLES,
  CLOCK_MODES,
  TIME_ZONES,
  ALERT_KEYS
};
