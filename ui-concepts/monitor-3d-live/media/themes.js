/* Wyarden 3D monitor: the themes. A theme is a set of colours that any look can wear; a look is where things stand and
 * what shape they are (looks.js, LOOKS.md). The two are chosen apart: the "Theme" switcher beside the look's.
 *
 * Where the themes come from:
 *   - Each look file's palette is a theme, under the look's id and the name in `look.themeName`. On its own look it draws
 *     exactly what that look always drew.
 *   - OWN below: the shipped themes that no look wears first (Glasshouse, which was a look of its own until 0.5.0,
 *     and Daylight, Battle neon and Abacus, whose looks were retired before 1.0).
 *   - The owner's setting `wyardenMonitor.themes` (withOwn): it changes a shipped theme, or adds one. The colour pickers
 *     under the gear ("Edit colours") write one colour at a time into it; "Open settings file…" beside them fills it
 *     with the current theme's colours and opens the settings file.
 * Each look names its three best themes in `look.themes`, its own first. Until the owner picks a theme for a look, the
 * look wears the first of those three that matches the editor's light or dark, else the first.
 *
 * What a theme sets is fixed (COLOURS, PAGE_COLOURS): the palette's colours, light or dark, and the page's colour
 * variables. Everything else stays the look's: its shapes, space, lettering, line width, and how solid it draws.
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const E = inNode ? require('./engine.js') : root.MonitorEngine;

  const COLOURS = ['bg', 'panel', 'line', 'ink', 'caption', 'muted', 'accent', 'cls', 'provider', 'floor', 'state', 'clash', 'outline', 'ground', 'captionNode', 'decor'];
  const PAGE_COLOURS = ['titleColor', 'titleShadow', 'panelInk', 'panelText', 'panelMuted', 'panelLine', 'panelAccent'];
  /** The keys inside the palette's colour groups. */
  const GROUP_KEYS = {
    cls: ['agent', 'subagent', 'tool', 'mcp', 'resource'],
    provider: ['claude', 'codex', 'grok', 'antigravity', 'gemini'],
    floor: ['agent', 'mcp', 'tool', 'resource'],
    state: ['needs', 'failed', 'working', 'unclear', 'idle', 'done']
  };
  /** The order of the theme list: dark ones, light ones, then the one that takes the editor's colours. */
  const ORDER = ['nexus', 'lattice', 'circuit-city', 'orbital', 'synapse', 'event-horizon', 'signal-terrain', 'battle-neon', 'control-room', 'paper-dark',
    'elbows', 'abacus', 'apiary', 'switchboard',
    'glasshouse', 'glasshouse-original', 'skyline', 'signal-house', 'paper', 'loom', 'editor-theme'];

  /** Shipped themes that are not a look's own palette. */
  const OWN = {
    glasshouse: {
      name: 'Glasshouse', kind: 'light',
      palette: {
        bg: '#f1f4ee', panel: '#e6ece5', line: '#7f9c97', ink: '#12292e', caption: '#1f4046', muted: '#4f6b6a', accent: '#1f7480',
        cls: { agent: '#1f7480', subagent: '#2b5fd0', tool: '#2f7d46', resource: '#6c4bb0', mcp: '#b3541e' },
        // One colour for each provider, as the owner named them, dark enough for the light floor: Claude orange, Codex
        // blue, Antigravity purple, Grok green, and Gemini CLI teal. Each is a shade well away from the class that shares
        // its hue (an MCP server's burnt orange, a resource's purple, a tool's green) and from the amber of "needs you".
        provider: { claude: '#e36a12', codex: '#1f5fd6', antigravity: '#a02bd0', grok: '#3f9b0b', gemini: '#0e8c8c' },
        floor: { agent: '#8a9aa0' },          // a quiet slate, so that no provider's colour runs into it
        state: { needs: '#b87700', failed: '#c8323f', working: '#12292e', unclear: '#6b7c7c', idle: '#6b7c7c', done: '#8d9d9a' },
        clash: '#c8323f'
      }
    },
    // Daylight (formerly Glass Tower's palette): adapted from Entridir (GPL v3), commit 63197c31,
    // nexus-3d/ui-concepts/nexus-worlds-29d4d1/modes-glass-synapse.js, world.js and worlds.css.
    'glasshouse-original': {
      name: 'Daylight', kind: 'light',
      palette: {
        bg: '#f1f4ee', panel: '#e7ede6', line: '#c7d9ce', ink: '#214c52', caption: '#214c52', muted: '#6d8987', accent: '#287c83',
        cls: { agent: '#287c83', subagent: '#83a99a', tool: '#287c83', mcp: '#287c83', resource: '#83a99a' },
        floor: { resource: '#c56e53', tool: '#558e86', mcp: '#567e89', agent: '#287984' },
        state: { needs: '#b87700', failed: '#cb735c', working: '#214c52', unclear: '#6d8987', idle: '#6d8987', done: '#83a99a' },
        clash: '#cb735c',
        ground: { shape: 'straight', from: [.5, 0], to: [.5, 1], stops: [[0, '#f5f7f1'], [1, '#e5ede4']] },
        decor: ['#83a49f', '#507b7c', '#4c9b91', '#87a5a2']
      },
      page: { titleColor: '#214c52' }
    },
    // Battle neon (formerly Arena's palette): adapted from the Entomatical repository (GPL v3, the same owner),
    // media/board.css at commit 0a8c20c (lines 23-31, 297-348).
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
    // Abacus (formerly the Abacus look's palette): original to Wyarden.
    abacus: {
      name: 'Abacus', kind: 'dark',
      palette: {
        bg: '#1a120c', panel: '#24180f', line: '#6b4a2e', ink: '#f3e6d0', caption: '#e7d3b0', muted: '#a08060', accent: '#e24b3a',
        cls: { agent: '#f0d8a8', subagent: '#e7b15a', tool: '#d4533a', resource: '#7d9a78', mcp: '#c9843a' },
        state: { needs: '#f0c14d', failed: '#ff5d6c', working: '#f7f1e4', unclear: '#8d7a68', idle: '#8d7a68', done: '#6e5a48' },
        clash: '#ff5d6c',
        ground: { shape: 'round', at: [.5, .58], stops: [[0, '#2a1c12'], [.72, '#1a120c'], [1, '#100c08']] },
        decor: ['#3d2918', '#b08948', '#e7d7b8']
      }
    }
  };
  /** The page dressings a theme may name in `chrome`: each is media/chrome-<name>.css, keyed on <html data-chrome>. A
      look names its own theme's in `look.chrome` (Elbow Room does); it dresses the page in that theme alone, under any look. */
  const CHROMES = ['elbows'];
  /** Ids a shipped look and its theme had before: a look or theme saved under an old id, and the owner's colours kept
      under one, are read as the id it has now. lib/view.js moves the owner's colours to the new id once (RENAMED_THEMES). */
  const RENAMED = { lcars: 'elbows' };
  /** The id `id` has now. */
  const renamed = id => (typeof id === 'string' && Object.prototype.hasOwnProperty.call(RENAMED, id) ? RENAMED[id] : id);

  const copy = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const has = (object, key) => !!object && Object.prototype.hasOwnProperty.call(object, key);
  const pick = (from, keys) => { const out = {}; for (const k of keys) if (has(from, k) && from[k] !== undefined) out[k] = copy(from[k]); return out; };
  const omit = (from, keys) => { const out = Object.assign({}, from); for (const k of keys) delete out[k]; return out; };

  /** A look with its own fromPage, run on a copy: the look file is never changed. */
  function fresh(look, read) {
    const out = Object.assign({}, look, { palette: copy(look.palette), page: copy(look.page) });
    look.fromPage.call(out, read);
    return out;
  }
  /** The theme a look's palette makes. A look that reads the editor's colours gives a theme that reads them too. */
  function fromLook(look) {
    const theme = { id: look.id, name: look.themeName || look.name, kind: look.theme, palette: pick(look.palette, COLOURS), page: pick(look.page, PAGE_COLOURS) };
    if (CHROMES.includes(look.chrome)) theme.chrome = look.chrome;
    if (typeof look.fromPage === 'function') {
      theme.fromPage = read => { const o = fresh(look, read); return { kind: o.theme, palette: pick(o.palette, COLOURS), page: pick(o.page, PAGE_COLOURS) }; };
      if (look.samples) theme.samples = look.samples;
    }
    return theme;
  }
  /** Every shipped theme, by id, in the list's order. `looks` is MonitorLooks; a stub's palette is NEXUS's and makes no theme. */
  function shipped(looks) {
    const out = new Map();
    for (const id of ORDER) {
      if (has(OWN, id)) out.set(id, Object.assign({ id, page: {} }, copy(OWN[id])));
      else if (has(looks, id) && !looks[id].stub) out.set(id, fromLook(looks[id]));
    }
    for (const id of Object.keys(looks)) if (!out.has(id) && !looks[id].stub) out.set(id, fromLook(looks[id]));      // a look added later
    return out;
  }

  /** A look's three themes, those that exist, its own first. */
  function presets(look, themes) {
    const list = [look.id].concat(Array.isArray(look.themes) ? look.themes : []).filter((id, i, all) => themes.has(id) && all.indexOf(id) === i);
    return list.length ? list.slice(0, 3) : [themes.keys().next().value];
  }
  /** The theme a look wears: the owner's pick for it, else its first preset of the editor's kind ('dark' or 'light'), else its
      first. A theme that reads the editor's colours suits either kind: it is light in a light editor. */
  function chosen(look, themes, picked, kind) {
    if (typeof picked === 'string' && themes.has(picked)) return picked;
    const list = presets(look, themes), suits = t => t.kind === kind || (typeof t.fromPage === 'function' && !t.fixedKind);
    return list.find(id => suits(themes.get(id))) || list[0];
  }

  /**
   * The look as it is drawn in a theme: a new object, so the engine sees it as a look of its own (LOOKS.md). `read` is
   * looks.js's reader of the page's variables, or absent (the tests, and before a page exists): then fromPage is not run
   * and the fixed fall-backs stand.
   */
  function apply(look, theme, read) {
    const base = read && typeof look.fromPage === 'function' ? fresh(look, read) : look;            // the look's own lettering from the editor
    const t = read && typeof theme.fromPage === 'function' ? theme.fromPage(read) : theme;
    const palette = Object.assign(omit(base.palette, COLOURS), copy(t.palette));
    const page = Object.assign(omit(base.page || {}, PAGE_COLOURS), copy(t.page || {}));
    return Object.assign({}, base, {
      theme: t.kind, palette, page, themeId: theme.id, themeName: theme.name,
      chrome: CHROMES.includes(theme.chrome) ? theme.chrome : '',        // the page's dress, for the page alone: the engine never reads it
      glow: !!base.glow && t.kind === 'dark',              // a glow is a halo of light: on a light ground it is a smudge
      claims: {
        classes: !!(look.claims && look.claims.classes) && new Set(GROUP_KEYS.cls.map(c => String(palette.cls[c]).toLowerCase())).size === 5,
        providers: !!(palette.provider && Object.keys(palette.provider).length)
      },
      fromPage: undefined, samples: undefined
    });
  }

  /* ---------- the owner's own colours: the setting wyardenMonitor.themes ---------- */

  const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
  const NAMED_COLOURS = new Set([
    'transparent', 'aliceblue', 'antiquewhite', 'aqua', 'aquamarine', 'azure', 'beige', 'bisque', 'black', 'blanchedalmond',
    'blue', 'blueviolet', 'brown', 'burlywood', 'cadetblue', 'chartreuse', 'chocolate', 'coral', 'cornflowerblue', 'cornsilk',
    'crimson', 'cyan', 'darkblue', 'darkcyan', 'darkgoldenrod', 'darkgray', 'darkgreen', 'darkgrey', 'darkkhaki', 'darkmagenta',
    'darkolivegreen', 'darkorange', 'darkorchid', 'darkred', 'darksalmon', 'darkseagreen', 'darkslateblue', 'darkslategray',
    'darkslategrey', 'darkturquoise', 'darkviolet', 'deeppink', 'deepskyblue', 'dimgray', 'dimgrey', 'dodgerblue', 'firebrick',
    'floralwhite', 'forestgreen', 'fuchsia', 'gainsboro', 'ghostwhite', 'gold', 'goldenrod', 'gray', 'green', 'greenyellow',
    'grey', 'honeydew', 'hotpink', 'indianred', 'indigo', 'ivory', 'khaki', 'lavender', 'lavenderblush', 'lawngreen',
    'lemonchiffon', 'lightblue', 'lightcoral', 'lightcyan', 'lightgoldenrodyellow', 'lightgray', 'lightgreen', 'lightgrey',
    'lightpink', 'lightsalmon', 'lightseagreen', 'lightskyblue', 'lightslategray', 'lightslategrey', 'lightsteelblue',
    'lightyellow', 'lime', 'limegreen', 'linen', 'magenta', 'maroon', 'mediumaquamarine', 'mediumblue', 'mediumorchid',
    'mediumpurple', 'mediumseagreen', 'mediumslateblue', 'mediumspringgreen', 'mediumturquoise', 'mediumvioletred',
    'midnightblue', 'mintcream', 'mistyrose', 'moccasin', 'navajowhite', 'navy', 'oldlace', 'olive', 'olivedrab', 'orange',
    'orangered', 'orchid', 'palegoldenrod', 'palegreen', 'paleturquoise', 'palevioletred', 'papayawhip', 'peachpuff', 'peru',
    'pink', 'plum', 'powderblue', 'purple', 'rebeccapurple', 'red', 'rosybrown', 'royalblue', 'saddlebrown', 'salmon',
    'sandybrown', 'seagreen', 'seashell', 'sienna', 'silver', 'skyblue', 'slateblue', 'slategray', 'slategrey', 'snow',
    'springgreen', 'steelblue', 'tan', 'teal', 'thistle', 'tomato', 'turquoise', 'violet', 'wheat', 'white', 'whitesmoke',
    'yellow', 'yellowgreen'
  ]);
  const NUM = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)';
  const PCT = NUM + '%';
  const CHAN = '(?:' + NUM + '%?)';
  const HUE = NUM + '(?:deg|rad|grad|turn)?';
  const ALPHA = '(?:' + NUM + '%?)';
  const HEX_COLOUR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  const RGB_COLOUR = new RegExp('^rgba?\\(\\s*(?:' + CHAN + '\\s*,\\s*' + CHAN + '\\s*,\\s*' + CHAN + '(?:\\s*,\\s*' + ALPHA + ')?|' + CHAN + '\\s+' + CHAN + '\\s+' + CHAN + '(?:\\s*\\/\\s*' + ALPHA + ')?)\\s*\\)$', 'i');
  const HSL_COLOUR = new RegExp('^hsla?\\(\\s*(?:' + HUE + '\\s*,\\s*' + PCT + '\\s*,\\s*' + PCT + '(?:\\s*,\\s*' + ALPHA + ')?|' + HUE + '\\s+' + PCT + '\\s+' + PCT + '(?:\\s*\\/\\s*' + ALPHA + ')?)\\s*\\)$', 'i');
  const isColour = value => {
    if (typeof value !== 'string') return false;
    const s = value.trim();
    return HEX_COLOUR.test(s) || RGB_COLOUR.test(s) || HSL_COLOUR.test(s) || NAMED_COLOURS.has(s.toLowerCase());
  };
  const CSS_VALUE = value => typeof value === 'string' && !!value.trim() && value.length <= 120 && !/[;{}<>]|url\(|@import|\\/i.test(value);

  /**
   * One entry of the setting, read as a change: { palette, page, kind, name } with only what is valid, and `problems` for
   * the rest. null in a droppable colour group (`provider`, `floor`), or on `provider`, `outline`, `ground`, `decor` or `floor`, takes that key away.
   */
  const DROPPABLE_GROUPS = new Set(['provider', 'floor']);
  function readEntry(entry) {
    const out = { palette: {}, page: {}, drop: [], dropSub: {}, problems: [] }, bad = why => out.problems.push(why);
    for (const [key, value] of Object.entries(entry)) {
      if (key === 'name') { if (typeof value === 'string' && value.trim() && value.length <= 40) out.name = value.trim(); else bad('name must be a short text'); }
      else if (key === 'base') { /* read by withOwn */ }
      else if (key === 'kind') { if (value === 'dark' || value === 'light') out.kind = value; else bad('kind must be "dark" or "light"'); }
      else if (PAGE_COLOURS.includes(key)) { if (CSS_VALUE(value)) out.page[key] = value.trim(); else bad(key + ' must be a CSS colour'); }
      else if (value === null && ['provider', 'outline', 'ground', 'decor', 'floor'].includes(key)) out.drop.push(key);
      else if (has(GROUP_KEYS, key)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) { bad(key + ' must be an object of colours'); continue; }
        const group = {}, dropList = [];
        for (const [sub, colour] of Object.entries(value)) {
          if (GROUP_KEYS[key].includes(sub) && colour === null && DROPPABLE_GROUPS.has(key)) dropList.push(sub);
          else if (GROUP_KEYS[key].includes(sub) && isColour(colour)) group[sub] = colour.trim();
          else bad(key + '.' + sub + ' is not a colour of this group');
        }
        if (Object.keys(group).length) out.palette[key] = group;
        if (dropList.length) out.dropSub[key] = dropList;
      } else if (key === 'decor') {
        if (Array.isArray(value) && value.length >= 1 && value.length <= 12 && value.every(isColour)) out.palette.decor = value.map(c => c.trim()); else bad('decor must be 1 to 12 colours');
      } else if (key === 'ground') {
        const wrong = E.groundProblem(value);
        if (!wrong && value.stops.every(stop => isColour(stop[1]))) out.palette.ground = copy(value); else bad('ground: ' + (wrong || 'a stop is not a colour'));
      } else if (key === 'captionNode') { if (typeof value === 'boolean') out.palette.captionNode = value; else bad('captionNode must be true or false'); }
      else if (COLOURS.includes(key)) { if (isColour(value)) out.palette[key] = value.trim(); else bad(key + ' must be a colour'); }
      else bad(key + ' is not a theme key');
    }
    return out;
  }
  /** `change` (readEntry's) laid over a theme's colours. */
  function over(t, change) {
    const palette = copy(t.palette), page = Object.assign({}, t.page, change.page);
    for (const key of change.drop) delete palette[key];
    for (const [key, subs] of Object.entries(change.dropSub || {})) {
      if (!palette[key] || typeof palette[key] !== 'object') continue;
      for (const sub of subs) delete palette[key][sub];
      if (!Object.keys(palette[key]).length) delete palette[key];
    }
    for (const [key, value] of Object.entries(change.palette)) palette[key] = has(GROUP_KEYS, key) ? Object.assign({}, palette[key], value) : value;
    return { kind: change.kind || t.kind, palette, page };
  }
  /**
   * The shipped themes with the owner's setting laid over them: an id of a shipped theme changes it (marked `edited`),
   * a new id makes a theme from `base` (NEXUS when absent or unknown). Anything that is not valid is left out and named in
   * `problems`, so a mistake in the setting can never stop the page. Returns { themes, problems }.
   */
  function withOwn(themes, setting) {
    const out = new Map(themes), problems = [];
    if (setting === undefined || setting === null) return { themes: out, problems };
    if (typeof setting !== 'object' || Array.isArray(setting)) return { themes: out, problems: ['wyardenMonitor.themes must be an object of themes'] };
    for (const [key, entry] of Object.entries(setting).slice(0, 64)) {
      if (!ID.test(key)) { problems.push('"' + key + '": an id is lower case letters, digits and hyphens'); continue; }
      // An entry under a theme's old id is that theme's, unless the setting has one under its new id too.
      const id = renamed(key);
      if (id !== key && has(setting, id)) continue;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { problems.push(key + ': must be an object'); continue; }
      const from = renamed(entry.base);
      const shippedOne = themes.get(id), base = shippedOne || themes.get(typeof from === 'string' && themes.has(from) ? from : 'nexus') || themes.values().next().value;
      const change = readEntry(entry);
      problems.push(...change.problems.map(p => key + ': ' + p));
      const theme = { id, name: change.name || (shippedOne ? base.name : id), edited: !!shippedOne, own: !shippedOne, fixedKind: Boolean(change.kind) };
      if (base.chrome) theme.chrome = base.chrome;          // a theme made from one that dresses the page is dressed the same
      if (typeof base.fromPage === 'function') theme.fromPage = read => over(base.fromPage(read), change);     // the editor's colours, then the owner's
      Object.assign(theme, over(base, change));
      out.set(id, theme);
    }
    return { themes: out, problems };
  }
  /** What "Open settings file…" writes into the setting for a theme: its colours as plain data. A theme that reads the editor's
      colours gets none, so it keeps following the editor; what the owner adds is laid over it. */
  function seed(theme) {
    if (typeof theme.fromPage === 'function') return {};
    return Object.assign({ name: theme.name, kind: theme.kind }, copy(theme.palette), copy(theme.page || {}));
  }

  const api = { COLOURS, PAGE_COLOURS, GROUP_KEYS, ORDER, OWN, CHROMES, RENAMED, renamed, fromLook, shipped, presets, chosen, apply, withOwn, readEntry, seed, isColour };
  if (inNode) module.exports = api; else root.MonitorThemes = api;
})(typeof window === 'undefined' ? globalThis : window);
