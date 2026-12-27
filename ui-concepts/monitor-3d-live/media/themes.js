/* Wyarden 3D monitor themes. Daylight palette adapted from Entridir (GPL v3, 63197c31);
 * Battle neon palette adapted from Entomatical (GPL v3, 0a8c20c).
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const E = inNode ? require('./engine.js') : root.MonitorEngine;

  const COLOURS = ['bg', 'panel', 'line', 'ink', 'caption', 'muted', 'accent', 'cls', 'provider', 'floor', 'state', 'clash', 'outline', 'ground', 'captionNode', 'decor'];
  const PAGE_COLOURS = ['titleColor', 'titleShadow', 'panelInk', 'panelText', 'panelMuted', 'panelLine', 'panelAccent'];
  const GROUP_KEYS = {
    cls: ['agent', 'subagent', 'tool', 'mcp', 'resource'],
    provider: ['claude', 'codex', 'grok', 'antigravity', 'gemini'],
    floor: ['agent', 'mcp', 'tool', 'resource'],
    state: ['needs', 'failed', 'working', 'unclear', 'idle', 'done']
  };
  const ORDER = ['nexus', 'lattice', 'circuit-city', 'orbital', 'synapse', 'event-horizon', 'signal-terrain', 'battle-neon', 'control-room', 'paper-dark',
    'elbows', 'abacus', 'apiary', 'switchboard', 'glasshouse', 'glasshouse-original', 'skyline', 'signal-house', 'paper', 'loom', 'editor-theme'];
  const CHROMES = ['elbows'], RENAMED = { lcars: 'elbows' };

  const OWN = {
    glasshouse: {
      name: 'Glasshouse', kind: 'light',
      palette: {
        bg: '#f1f4ee', panel: '#e6ece5', line: '#7f9c97', ink: '#12292e', caption: '#1f4046', muted: '#4f6b6a', accent: '#1f7480',
        cls: { agent: '#1f7480', subagent: '#2b5fd0', tool: '#2f7d46', resource: '#6c4bb0', mcp: '#b3541e' },
        provider: { claude: '#e36a12', codex: '#1f5fd6', antigravity: '#a02bd0', grok: '#3f9b0b', gemini: '#0e8c8c' },
        floor: { agent: '#8a9aa0' },
        state: { needs: '#b87700', failed: '#c8323f', working: '#12292e', unclear: '#6b7c7c', idle: '#6b7c7c', done: '#8d9d9a' },
        clash: '#c8323f'
      }
    },
    'glasshouse-original': {
      name: 'Daylight', kind: 'light',
      palette: {
        bg: '#f1f4ee', panel: '#e7ede6', line: '#c7d9ce', ink: '#214c52', caption: '#214c52', muted: '#6d8987', accent: '#287c83',
        cls: { agent: '#287c83', subagent: '#83a99a', tool: '#287c83', mcp: '#287c83', resource: '#83a99a' },
        floor: { resource: '#c56e53', tool: '#558e86', mcp: '#567e89', agent: '#287984' },
        state: { needs: '#b87700', failed: '#cb735c', working: '#214c52', unclear: '#6d8987', idle: '#6d8987', done: '#83a99a' },
        clash: '#cb735c', ground: { shape: 'straight', from: [.5, 0], to: [.5, 1], stops: [[0, '#f5f7f1'], [1, '#e5ede4']] },
        decor: ['#83a49f', '#507b7c', '#4c9b91', '#87a5a2']
      },
      page: { titleColor: '#214c52' }
    },
    'battle-neon': {
      name: 'Battle neon', kind: 'dark',
      palette: {
        bg: '#0b0b14', panel: '#0b0b14', line: '#ff6a00', ink: '#ff6a00', caption: '#ff6a00', muted: '#00b3ff', accent: '#00b3ff',
        cls: { agent: '#ff6a00', subagent: '#00b3ff', tool: '#ff8a33', resource: '#0069a8', mcp: '#f14c4c' },
        provider: { claude: '#ff6a00', codex: '#00b3ff', grok: '#39ff14', antigravity: '#ff2bd6', gemini: '#00ffd5' },
        floor: { agent: '#c8c8d8' },
        state: { needs: '#d18616', failed: '#f14c4c', working: '#3794ff', unclear: '#c8c8d8', idle: '#c8c8d8', done: '#89d185' },
        clash: '#f14c4c'
      },
      page: { titleColor: '#ff6a00', titleShadow: '0 0 6px rgba(0, 179, 255, 0.8)' }
    },
    abacus: {
      name: 'Abacus', kind: 'dark',
      palette: {
        bg: '#1a120c', panel: '#24180f', line: '#6b4a2e', ink: '#f3e6d0', caption: '#e7d3b0', muted: '#a08060', accent: '#e24b3a',
        cls: { agent: '#f0d8a8', subagent: '#e7b15a', tool: '#d4533a', resource: '#7d9a78', mcp: '#c9843a' },
        state: { needs: '#f0c14d', failed: '#ff5d6c', working: '#f7f1e4', unclear: '#8d7a68', idle: '#8d7a68', done: '#6e5a48' },
        clash: '#ff5d6c', ground: { shape: 'round', at: [.5, .58], stops: [[0, '#2a1c12'], [.72, '#1a120c'], [1, '#100c08']] },
        decor: ['#3d2918', '#b08948', '#e7d7b8']
      }
    }
  };

  const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const renamed = id => (typeof id === 'string' && has(RENAMED, id) ? RENAMED[id] : id);
  const copy = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const pick = (from, keys) => { const o = {}; for (const k of keys) if (has(from, k) && from[k] !== undefined) o[k] = copy(from[k]); return o; };
  const omit = (from, keys) => { const o = { ...from }; for (const k of keys) delete o[k]; return o; };

  function fresh(look, read) {
    const out = { ...look, palette: copy(look.palette), page: copy(look.page) };
    look.fromPage.call(out, read);
    return out;
  }
  function fromLook(look) {
    const t = { id: look.id, name: look.themeName || look.name, kind: look.theme, palette: pick(look.palette, COLOURS), page: pick(look.page, PAGE_COLOURS) };
    if (CHROMES.includes(look.chrome)) t.chrome = look.chrome;
    if (typeof look.fromPage === 'function') {
      t.fromPage = read => { const o = fresh(look, read); return { kind: o.theme, palette: pick(o.palette, COLOURS), page: pick(o.page, PAGE_COLOURS) }; };
      if (look.samples) t.samples = look.samples;
    }
    return t;
  }
  function shipped(looks) {
    const out = new Map();
    for (const id of ORDER) {
      if (has(OWN, id)) out.set(id, { id, page: {}, ...copy(OWN[id]) });
      else if (has(looks, id) && !looks[id].stub) out.set(id, fromLook(looks[id]));
    }
    for (const id of Object.keys(looks)) if (!out.has(id) && !looks[id].stub) out.set(id, fromLook(looks[id]));
    return out;
  }
  function presets(look, themes) {
    const list = [look.id].concat(Array.isArray(look.themes) ? look.themes : []).filter((id, i, a) => themes.has(id) && a.indexOf(id) === i);
    return list.length ? list.slice(0, 3) : [themes.keys().next().value];
  }
  function chosen(look, themes, picked, kind) {
    if (typeof picked === 'string' && (themes.has(picked) || picked === 'entomatica-sync')) return picked;
    const list = presets(look, themes);
    return list.find(id => { const t = themes.get(id); return t.kind === kind || (typeof t.fromPage === 'function' && !t.fixedKind); }) || list[0];
  }
  const NEXUS_FALLBACK = {
    bg: '#040b12', panel: '#07121b', line: '#28566b', ink: '#e8fcff', caption: '#c3dde4', muted: '#86a7b6', accent: '#61e5f5',
    cls: { agent: '#61e5f5', subagent: '#6a95ff', tool: '#7ee6ab', resource: '#b9a2ff', mcp: '#ffb36a' },
    provider: { claude: '#ff8a2a', codex: '#4d8dff', antigravity: '#c45cff', grok: '#3ddc4b', gemini: '#22d3b0' },
    floor: { agent: '#6f8996' },
    state: { needs: '#ffe14d', failed: '#ff647f', working: '#f4feff', unclear: '#b8c4cc', idle: '#9db4bf', done: '#7b919d' },
    clash: '#ff647f'
  };
  function lumOfColour(text) {
    const s = String(text || '').trim().toLowerCase();
    let rgb = null, m;
    if ((m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s))) {
      const h = m[1].length <= 4 ? m[1].split('').map(c => c + c).join('') : m[1];
      rgb = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
    } else if ((m = /^rgba?\(\s*([\d.]+)(%?)[\s,]+([\d.]+)(%?)[\s,]+([\d.]+)(%?)/.exec(s))) {
      rgb = [[m[1], m[2]], [m[3], m[4]], [m[5], m[6]]].map(([v, p]) => (p ? Number(v) * 2.55 : Number(v)));
    } else if (typeof E.luminance === 'function') return E.luminance(s);
    if (!rgb || !rgb.every(Number.isFinite)) return null;
    const lin = v => { const c = Math.min(255, Math.max(0, v)) / 255; return c <= .03928 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); };
    return .2126 * lin(rgb[0]) + .7152 * lin(rgb[1]) + .0722 * lin(rgb[2]);
  }
  function entomaticaSyncTheme(readVar) {
    const reader = typeof readVar === 'function' ? readVar
      : name => (typeof root.getComputedStyle === 'function' && root.document?.documentElement ? root.getComputedStyle(root.document.documentElement).getPropertyValue(name) : '');
    const get = name => {
      let raw = '';
      try { raw = reader(name); } catch { return ''; }
      const v = typeof raw === 'string' ? raw.trim() : '';
      return isColour(v) ? v : '';
    };
    const bgRaw = get('--ea-bg');
    const lum = bgRaw ? lumOfColour(bgRaw) : null;
    const kind = lum !== null && lum > .179 ? 'light' : 'dark';
    const base = copy(kind === 'light' ? OWN.glasshouse.palette : NEXUS_FALLBACK);
    const bg = bgRaw || base.bg;
    const fg = get('--ea-fg');
    const muted = get('--ea-muted');
    const accent = get('--ea-accent');
    const ok = get('--ea-ok');
    const warn = get('--ea-warn');
    const err = get('--ea-err');
    const cls = { ...base.cls };
    if (accent && !Object.entries(cls).some(([k, c]) => k !== 'agent' && c.toLowerCase() === accent.toLowerCase())) cls.agent = accent;
    if (ok && !Object.entries(cls).some(([k, c]) => k !== 'tool' && c.toLowerCase() === ok.toLowerCase())) cls.tool = ok;
    if (warn && !Object.entries(cls).some(([k, c]) => k !== 'mcp' && c.toLowerCase() === warn.toLowerCase())) cls.mcp = warn;
    const palette = {
      bg,
      panel: get('--ea-panel') || base.panel,
      line: get('--ea-border') || base.line,
      ink: fg || base.ink,
      caption: fg || base.caption,
      muted: muted || base.muted,
      accent: accent || base.accent,
      cls,
      provider: { ...base.provider },
      floor: { ...base.floor },
      state: {
        needs: warn || base.state.needs,
        failed: err || base.state.failed,
        working: fg || base.state.working,
        unclear: muted || base.state.unclear,
        idle: muted || base.state.idle,
        done: ok || base.state.done
      },
      clash: err || base.clash
    };
    return {
      id: 'entomatica-sync',
      name: 'Entomatica Sync',
      kind,
      palette,
      page: {},
      fromPage: read => { const next = entomaticaSyncTheme(read); return { kind: next.kind, palette: next.palette, page: next.page }; }
    };
  }
  function resolveTheme(themes, id, readVar) {
    if (id === 'entomatica-sync') return entomaticaSyncTheme(readVar);
    return themes && typeof themes.get === 'function' ? themes.get(id) : undefined;
  }
  function apply(look, theme, read) {
    const base = read && typeof look.fromPage === 'function' ? fresh(look, read) : look;
    const t = read && typeof theme.fromPage === 'function' ? theme.fromPage(read) : theme;
    const palette = Object.assign(omit(base.palette, COLOURS), copy(t.palette));
    const page = Object.assign(omit(base.page || {}, PAGE_COLOURS), copy(t.page || {}));
    return {
      ...base, theme: t.kind, palette, page, themeId: theme.id, themeName: theme.name,
      chrome: CHROMES.includes(theme.chrome) ? theme.chrome : '', glow: !!base.glow && t.kind === 'dark',
      claims: { classes: !!look.claims?.classes && new Set(GROUP_KEYS.cls.map(c => String(palette.cls[c]).toLowerCase())).size === 5, providers: !!(palette.provider && Object.keys(palette.provider).length) },
      fromPage: undefined, samples: undefined
    };
  }

  const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
  const NAMED_COLOURS = new Set(('transparent aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen').split(' '));
  const NUM = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)', PCT = NUM + '%', CH = `(?:${NUM}%?)`, HUE = NUM + '(?:deg|rad|grad|turn)?';
  const HEX_COLOUR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  const RGB_COLOUR = new RegExp(`^rgba?\\(\\s*(?:${CH}\\s*,\\s*${CH}\\s*,\\s*${CH}(?:\\s*,\\s*${CH})?|${CH}\\s+${CH}\\s+${CH}(?:\\s*\\/\\s*${CH})?)\\s*\\)$`, 'i');
  const HSL_COLOUR = new RegExp(`^hsla?\\(\\s*(?:${HUE}\\s*,\\s*${PCT}\\s*,\\s*${PCT}(?:\\s*,\\s*${CH})?|${HUE}\\s+${PCT}\\s+${PCT}(?:\\s*\\/\\s*${CH})?)\\s*\\)$`, 'i');
  const isColour = v => { if (typeof v !== 'string') return false; const s = v.trim(); return HEX_COLOUR.test(s) || RGB_COLOUR.test(s) || HSL_COLOUR.test(s) || NAMED_COLOURS.has(s.toLowerCase()); };
  const CSS_VALUE = v => typeof v === 'string' && !!v.trim() && v.length <= 120 && !/[;{}<>]|url\(|@import|\\/i.test(v);
  const DROPPABLE = new Set(['provider', 'floor']);

  function readEntry(entry) {
    const out = { palette: {}, page: {}, drop: [], dropSub: {}, problems: [] }, bad = w => out.problems.push(w);
    for (const [k, v] of Object.entries(entry)) {
      if (k === 'name') { if (typeof v === 'string' && v.trim() && v.length <= 40) out.name = v.trim(); else bad('name must be a short text'); }
      else if (k === 'base') {}
      else if (k === 'kind') { if (v === 'dark' || v === 'light') out.kind = v; else bad('kind must be "dark" or "light"'); }
      else if (PAGE_COLOURS.includes(k)) { if (k === 'titleShadow' ? CSS_VALUE(v) : isColour(v)) out.page[k] = v.trim(); else bad(k + (k === 'titleShadow' ? ' must be a CSS text-shadow' : ' must be a CSS colour')); }
      else if (v === null && ['provider', 'outline', 'ground', 'decor', 'floor'].includes(k)) out.drop.push(k);
      else if (has(GROUP_KEYS, k)) {
        if (!v || typeof v !== 'object' || Array.isArray(v)) { bad(k + ' must be an object of colours'); continue; }
        const grp = {}, drops = [];
        for (const [sub, c] of Object.entries(v)) {
          if (GROUP_KEYS[k].includes(sub) && c === null && DROPPABLE.has(k)) drops.push(sub);
          else if (GROUP_KEYS[k].includes(sub) && isColour(c)) grp[sub] = c.trim();
          else bad(k + '.' + sub + ' is not a colour of this group');
        }
        if (Object.keys(grp).length) out.palette[k] = grp;
        if (drops.length) out.dropSub[k] = drops;
      } else if (k === 'decor') { if (Array.isArray(v) && v.length >= 1 && v.length <= 12 && v.every(isColour)) out.palette.decor = v.map(c => c.trim()); else bad('decor must be 1 to 12 colours'); }
      else if (k === 'ground') { const w = E.groundProblem(v); if (!w && v.stops.every(s => isColour(s[1]))) out.palette.ground = copy(v); else bad('ground: ' + (w || 'a stop is not a colour')); }
      else if (k === 'captionNode') { if (typeof v === 'boolean') out.palette.captionNode = v; else bad('captionNode must be true or false'); }
      else if (COLOURS.includes(k)) { if (isColour(v)) out.palette[k] = v.trim(); else bad(k + ' must be a colour'); }
      else bad(k + ' is not a theme key');
    }
    return out;
  }
  function over(t, ch) {
    const palette = copy(t.palette), page = { ...t.page, ...ch.page };
    for (const k of ch.drop) delete palette[k];
    for (const [k, subs] of Object.entries(ch.dropSub || {})) {
      if (!palette[k] || typeof palette[k] !== 'object') continue;
      for (const s of subs) delete palette[k][s];
      if (!Object.keys(palette[k]).length) delete palette[k];
    }
    for (const [k, v] of Object.entries(ch.palette)) palette[k] = has(GROUP_KEYS, k) ? { ...palette[k], ...v } : v;
    return { kind: ch.kind || t.kind, palette, page };
  }
  function withOwn(themes, setting) {
    const out = new Map(themes), problems = [];
    if (setting === undefined || setting === null) return { themes: out, problems };
    if (typeof setting !== 'object' || Array.isArray(setting)) return { themes: out, problems: ['wyardenMonitor.themes must be an object of themes'] };
    for (const [key, entry] of Object.entries(setting).slice(0, 64)) {
      if (!ID.test(key)) { problems.push('"' + key + '": an id is lower case letters, digits and hyphens'); continue; }
      const id = renamed(key);
      if (id !== key && has(setting, id)) continue;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { problems.push(key + ': must be an object'); continue; }
      const from = renamed(entry.base), shippedOne = themes.get(id);
      const base = shippedOne || themes.get(typeof from === 'string' && themes.has(from) ? from : 'nexus') || themes.values().next().value;
      const ch = readEntry(entry);
      problems.push(...ch.problems.map(p => key + ': ' + p));
      const theme = { id, name: ch.name || (shippedOne ? base.name : id), edited: !!shippedOne, own: !shippedOne, fixedKind: Boolean(ch.kind), ...over(base, ch) };
      if (base.chrome) theme.chrome = base.chrome;
      if (typeof base.fromPage === 'function') theme.fromPage = read => over(base.fromPage(read), ch);
      out.set(id, theme);
    }
    return { themes: out, problems };
  }
  const seed = t => (typeof t.fromPage === 'function' ? {} : { name: t.name, kind: t.kind, ...copy(t.palette), ...copy(t.page || {}) });

  const PROC_KINDS = E.PROC_KINDS || [];
  const api = { COLOURS, PAGE_COLOURS, GROUP_KEYS, ORDER, OWN, CHROMES, RENAMED, PROC_KINDS, renamed, fromLook, shipped, presets, chosen, resolveTheme, entomaticaSyncTheme, apply, withOwn, readEntry, seed, isColour };
  if (inNode) module.exports = api; else root.MonitorThemes = api;
})(typeof window === 'undefined' ? globalThis : window);
