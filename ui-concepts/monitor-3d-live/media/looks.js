/* Wyarden 3D monitor: the looks. Which looks there are, what a look may set on the page around the
 * scene, and the switcher that chooses one. LOOKS.md (beside media/) is the guide to writing a look.
 *
 * A look is one file, look-<id>.js, which puts one object on `MonitorLooks`: where things stand and what shape they
 * are. Its colours are a theme (themes.js), which any other look can wear too; a look's id is also its own theme's id,
 * so a look file named for its colours (look-paper.js) holds the layout named here (Score). This file names the 17
 * ids, grouped by the kind of place each draws. A look that is not built yet is a stub: `stub(id)` gives the NEXUS look
 * under that id, marked `stub: true`, so the page loads and the switcher says "not built".
 *
 * Nothing here draws the scene (engine.js does) and nothing here says where a thing stands: a look's own
 * space does (look.space, LOOKS.md "Spaces"), and layout.js for a look that has none.
 */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;

  const GROUPS = ['Buildings', 'Boards and maps', 'Rings and webs', 'Instruments'];
  const LIST = [
    { id: 'nexus', name: 'NEXUS', group: GROUPS[0] },
    { id: 'skyline', name: 'Skyline', group: GROUPS[0] },
    { id: 'circuit-city', name: 'Circuit City', group: GROUPS[0] },
    { id: 'signal-house', name: 'Signal House', group: GROUPS[0] },
    { id: 'editor-theme', name: 'Board', group: GROUPS[1] },
    { id: 'control-room', name: 'Control Room', group: GROUPS[1] },
    { id: 'paper', name: 'Score', group: GROUPS[1] },
    { id: 'signal-terrain', name: 'Signal Terrain', group: GROUPS[1] },
    { id: 'lattice', name: 'Lattice', group: GROUPS[2] },
    { id: 'orbital', name: 'Orbital', group: GROUPS[2] },
    { id: 'event-horizon', name: 'Event Horizon', group: GROUPS[2] },
    { id: 'synapse', name: 'Synapse', group: GROUPS[2] },
    { id: 'paper-dark', name: 'Star Chart', group: GROUPS[2] },
    { id: 'apiary', name: 'Apiary', group: GROUPS[3] },
    { id: 'loom', name: 'Loom', group: GROUPS[3] },
    { id: 'switchboard', name: 'Switchboard', group: GROUPS[3] },
    { id: 'elbows', name: 'Elbow Room', group: GROUPS[3] }
  ];
  /** Looks retired from the roster (their palettes stay as standalone themes in themes.js), mapped to a kept replacement. */
  const RETIRED = { 'glasshouse-original': 'nexus', 'battle-neon': 'control-room', abacus: 'loom' };
  const ids = () => LIST.map(entry => entry.id);
  const entry = id => LIST.find(e => e.id === id) || null;
  /** The kept look id for a retired look, else `id` unchanged. */
  const fallback = id => (typeof id === 'string' && Object.prototype.hasOwnProperty.call(RETIRED, id) ? RETIRED[id] : id);

  /* What a look may set on the page besides its palette: `look.page = { key: 'a CSS value' }`.
     Each key is one CSS custom property that style.css uses with a fall-back, so a look that sets
     none of them (NEXUS, Glasshouse) leaves the page as it was. The list is fixed: a key that is not
     here is ignored. A size is never in it except the title's, because the bar keeps its height. */
  const PAGE = {
    ui: '--ui',                       // the page's text: a font-family list
    titleFont: '--title-font',        // "Monitor 3D" in the top bar: a font-family list
    titleStyle: '--title-style',      // normal | italic
    titleWeight: '--title-weight',    // 100 to 900
    titleSize: '--title-size',        // up to about 20px: the bar does not grow
    titleSpacing: '--title-spacing',  // letter-spacing
    titleCase: '--title-case',        // uppercase | none | lowercase | capitalize
    titleColor: '--title-color',
    titleShadow: '--title-shadow',    // a text-shadow, for a glow
    headFont: '--head-font',          // the panels' headings: a font-family list
    labelFont: '--label-font',        // the small spaced headings: a font-family list; absent, they have headFont's
    labelSpacing: '--label-spacing',  // the small headings' letter-spacing
    labelCase: '--label-case',        // the small headings: uppercase | none
    radius: '--radius',               // corners of buttons, chips and the boxes over the scene
    panelInk: '--panel-ink',          // the five below: the panels' own colours, where a panel is dark
    panelText: '--panel-text',        //   and the stage is light (or the other way round). The palette's
    panelMuted: '--panel-muted',      //   ink, caption, muted, line and accent are used on a panel
    panelLine: '--panel-line',        //   when these are absent.
    panelAccent: '--panel-accent'
  };

  /** The NEXUS look under another id, marked as not built. For look-<id>.js until its look is written. */
  function stub(id) {
    const e = entry(id);
    if (!e) throw new Error('looks: "' + id + '" is not in the list');
    const base = inNode ? require('./look-nexus.js') : root.MonitorLooks && root.MonitorLooks.nexus;
    if (!base) throw new Error('looks: look-nexus.js must load before the stub of "' + id + '"');
    return Object.assign({}, base, { id, name: e.name, stub: true });
  }

  /* ---------- the page around the scene ---------- */

  /** read(name, fallback): a CSS variable of the page as it is now, or the fall-back when it is absent or empty. */
  function reader(doc) {
    const style = doc.defaultView.getComputedStyle(doc.documentElement);
    return (name, fallback) => { const value = String(style.getPropertyValue(name) || '').trim(); return value || fallback; };
  }
  /** Let a look work out its colours from the page (look.fromPage), each time it is applied. */
  function refresh(look, doc) {
    if (typeof look.fromPage === 'function') look.fromPage(reader(doc));
    return look;
  }
  /** Everything of a look that the page shows, as one text: two equal texts need no second apply. */
  function signature(look) {
    return JSON.stringify([look.theme, look.font, look.lineWidth, look.glow, look.captionSize, look.palette, look.page || null, look.chrome || '']);
  }
  /** Set the look's lettering and panel variables, and clear every one it does not set. */
  function applyPage(look, style) {
    const page = look.page && typeof look.page === 'object' ? look.page : {};
    for (const key of Object.keys(PAGE)) {
      const value = Object.prototype.hasOwnProperty.call(page, key) && typeof page[key] === 'string' ? page[key].trim() : '';
      if (value) style.setProperty(PAGE[key], value); else style.removeProperty(PAGE[key]);
    }
  }
  /**
   * The colour behind a swatch that is drawn on a panel (the legend's and the inspector's shapes and marks).
   * A look's class and state colours are made for the stage. Where its panels have their own ink they may not show
   * on a panel, so there each swatch stands on the stage's colour. '' for every other look: nothing behind a swatch.
   */
  function swatchBack(look) {
    const page = look.page && typeof look.page === 'object' ? look.page : {};
    return ['panelInk', 'panelText', 'panelMuted'].some(key => typeof page[key] === 'string' && page[key].trim()) ? look.palette.bg : '';
  }
  /**
   * Call `changed` when the editor's theme changes under the page. VS Code rewrites the variables on
   * <html> and the classes on <body>; neither is a timer and neither asks for a frame. The page's own
   * writes to the same attributes arrive here too, so `changed` must do nothing when nothing changed.
   */
  function watchTheme(doc, changed) {
    const Observer = doc.defaultView.MutationObserver;
    if (typeof Observer !== 'function') return null;
    const observer = new Observer(() => changed());
    observer.observe(doc.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    if (doc.body) observer.observe(doc.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-kind', 'data-vscode-theme-id', 'data-vscode-theme-name'] });
    return observer;
  }

  /* ---------- the switchers: buttons only ---------- */

  /**
   * One switcher of page.html: "previous", the current one's name (which opens the list), "next", and in the list one
   * button for each choice, grouped. The look switcher and the theme switcher are both this one.
   *   spec.key        'look' or 'theme': the elements are #<key>-prev, #<key>-name, #<key>-next and #<key>-panel, and
   *                   each button in the list carries data-<key>
   *   spec.groups()   [{ name, items: [{ id, name, tag, label, title, swatch, data }] }], asked again by rebuild()
   *   spec.describe(id)  { text, tag, aria, title } for the name in the bar
   *   spec.footer()   optional: elements after the groups, rebuilt with them
   *   spec.current(), spec.choose(id)
   * Returns { show(id), rebuild(), open(), close(), isOpen }.
   */
  function picker(doc, spec) {
    const $ = id => doc.getElementById(id), key = spec.key;
    const prev = $(key + '-prev'), next = $(key + '-next'), name = $(key + '-name'), panel = $(key + '-panel');
    const el = (tag, cls, text) => { const node = doc.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
    const buttons = () => [...panel.querySelectorAll('button[data-' + key + ']:not(:disabled)')];
    const label = el('span', 'look-label'), tag = el('span', 'look-tag'), caret = el('span', 'look-caret', '▾');
    caret.setAttribute('aria-hidden', 'true'); tag.hidden = true;
    name.replaceChildren(label, tag, caret);

    function rebuild() {
      const parts = [];
      for (const group of spec.groups()) {
        if (!group.items.length) continue;
        const box = el('div', 'look-group'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', group.name);
        box.append(el('span', 'group-name', group.name));
        for (const it of group.items) {
          const b = el('button'); b.type = 'button'; b.dataset[key] = it.id; b.setAttribute('aria-pressed', String(it.id === spec.current())); b.tabIndex = -1;
          if (it.swatch) {
            const strip = el('span', 'swatch'); strip.setAttribute('aria-hidden', 'true');
            for (const colour of it.swatch) { const dot = el('span'); dot.style.background = colour; strip.append(dot); }      // CSSOM: allowed by the page's policy
            b.append(strip);
          }
          b.append(el('span', 'look-label', it.name));
          if (it.tag) b.append(el('span', 'look-tag', it.tag));
          if (it.label) b.setAttribute('aria-label', it.label);
          if (it.title) b.title = it.title;
          if (it.disabled) b.disabled = true;
          Object.assign(b.dataset, it.data || {});
          box.append(b);
        }
        parts.push(box);
      }
      const hadFocus = panel.contains(doc.activeElement);
      const focusedKey = hadFocus && doc.activeElement?.dataset ? doc.activeElement.dataset[key] : '';
      if (spec.footer) parts.push(...spec.footer());
      panel.replaceChildren(...parts);
      if (isOpen) {
        const next = buttons().find(b => b.dataset[key] === (focusedKey || spec.current())) || buttons()[0];
        rove(next);
        if (hadFocus && next) next.focus({ preventScroll: true });
      }
    }

    let isOpen = false;
    const outside = e => { if (!panel.contains(e.target) && !name.contains(e.target)) close(false); };
    function rove(to) { for (const b of buttons()) b.tabIndex = b === to ? 0 : -1; }
    function open() {
      if (isOpen) return;
      isOpen = true; panel.hidden = false; name.setAttribute('aria-expanded', 'true');
      doc.addEventListener('pointerdown', outside, true);
      const at = buttons().find(b => b.dataset[key] === spec.current()) || buttons()[0];
      if (at) { rove(at); at.focus(); }
    }
    function close(refocus) {
      if (!isOpen) return;
      isOpen = false; panel.hidden = true; name.setAttribute('aria-expanded', 'false');
      doc.removeEventListener('pointerdown', outside, true);
      if (refocus) name.focus();
    }
    function step(by) {
      const list = buttons().map(b => b.dataset[key]), at = list.indexOf(spec.current());
      if (list.length) spec.choose(list[((at < 0 ? 0 : at + by) + list.length) % list.length]);
    }
    function show(id) {
      const d = spec.describe(id);
      if (label.textContent !== d.text) label.textContent = d.text;
      tag.hidden = !d.tag; tag.textContent = d.tag || '';
      name.setAttribute('aria-label', d.aria);
      name.title = d.title;
      for (const b of panel.querySelectorAll('button[data-' + key + ']')) b.setAttribute('aria-pressed', String(b.dataset[key] === id));
      rove(buttons().find(b => b.dataset[key] === id) || buttons()[0]);
    }

    prev.addEventListener('click', () => step(-1));
    next.addEventListener('click', () => step(1));
    name.addEventListener('click', () => { if (isOpen) close(true); else open(); });
    name.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' && !isOpen) { e.preventDefault(); open(); }
      else if (e.key === 'Escape' && isOpen) { e.preventDefault(); close(true); }
    });
    panel.addEventListener('click', e => {
      const b = e.target.closest ? e.target.closest('button[data-' + key + ']') : null;
      if (!b || b.disabled) return;
      spec.choose(b.dataset[key]);
      close(true);
    });
    panel.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); close(true); return; }
      const list = buttons(), at = list.indexOf(doc.activeElement);
      if (at < 0) return;
      const to = { ArrowRight: (at + 1) % list.length, ArrowDown: (at + 1) % list.length, ArrowLeft: (at - 1 + list.length) % list.length, ArrowUp: (at - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault(); rove(list[to]); list[to].focus();
    });
    // Tab leaves the list: it closes behind the focus.
    panel.addEventListener('focusout', e => { if (isOpen && e.relatedTarget && !panel.contains(e.relatedTarget) && !name.contains(e.relatedTarget)) close(false); });

    rebuild();
    return { show, rebuild, open, close: () => close(false), get isOpen() { return isOpen; } };
  }

  /**
   * The look switcher: one button for each look, grouped as LIST groups them. A look that is not registered is shown
   * and disabled ("missing"); a stub is marked "not built".
   *   options.looks        the registered looks, by id (MonitorLooks)
   *   options.current()    the id of the look shown now
   *   options.choose(id)   the owner chose a look
   */
  function switcher(doc, options) {
    const looks = options.looks || {}, has = id => Object.prototype.hasOwnProperty.call(looks, id) && !!looks[id] && typeof looks[id] === 'object';
    return picker(doc, {
      key: 'look', current: options.current,
      choose: id => { if (has(id)) options.choose(id); },
      groups: () => GROUPS.map(group => ({
        name: group,
        items: LIST.filter(e => e.group === group).map(e => !has(e.id) ? { id: e.id, name: e.name, tag: 'missing', label: e.name + ', missing', disabled: true, data: { missing: 'true' } }
          : looks[e.id].stub ? { id: e.id, name: e.name, tag: 'not built', label: e.name + ', not built', title: e.name + ' is not built yet. Until it is, it is drawn like NEXUS.', data: { stub: 'true' } }
          : { id: e.id, name: e.name })
      })),
      describe: id => {
        const e = entry(id), text = e ? e.name : id, stubbed = !!(has(id) && looks[id].stub);
        return { text, tag: stubbed ? 'not built' : '', aria: 'Look: ' + text + (stubbed ? ', not built' : '') + '. Choose a look',
          title: 'Look: ' + text + (stubbed ? ' (not built: drawn like NEXUS)' : '') + '. Opens the list of looks.' };
      }
    });
  }

  /**
   * The theme switcher: the current look's three themes first, then every other theme, then the owner's own; each
   * with a strip of its colours. Under the lists, "Edit colours…" (the page opens its colour pickers) and what was wrong
   * in the owner's setting.
   *   options.themes()     the themes now (themes.js withOwn): a Map by id
   *   options.presets()    the current look's three theme ids
   *   options.lookName()   the current look's name, for the first group's heading
   *   options.problems()   what is wrong in the owner's setting: a list of short texts
   *   options.current(), options.choose(id), options.edit()   the owner pressed "Edit colours…"
   */
  function themeSwitcher(doc, options) {
    const item = t => ({ id: t.id, name: t.name, tag: t.edited ? 'edited' : '', label: t.name + (t.edited ? ', edited' : '') + ', ' + t.kind,
      swatch: [t.palette.bg, t.palette.accent, t.palette.cls.agent, t.palette.cls.tool, t.palette.cls.mcp] });
    return picker(doc, {
      key: 'theme', current: options.current,
      choose: id => { if (options.themes().has(id)) options.choose(id); },
      groups: () => {
        const all = options.themes(), first = options.presets();
        const rest = [...all.values()].filter(t => !first.includes(t.id));
        return [
          { name: 'For ' + options.lookName(), items: first.map(id => all.get(id)).filter(Boolean).map(item) },
          { name: 'More themes', items: rest.filter(t => !t.own).map(item) },
          { name: 'Your themes', items: rest.filter(t => t.own).map(item) }
        ];
      },
      footer: () => {
        const row = doc.createElement('div'); row.className = 'theme-foot';
        const edit = doc.createElement('button'); edit.type = 'button'; edit.id = 'theme-edit'; edit.textContent = 'Edit colours…';
        edit.title = 'Opens the settings at this theme\'s colours, with a picker for each.';
        edit.addEventListener('click', () => options.edit());
        row.append(edit);
        const problems = options.problems();
        if (problems.length) {
          const note = doc.createElement('p'); note.className = 'theme-problems';
          note.textContent = 'Left out of your themes setting: ' + problems.slice(0, 3).join('; ') + (problems.length > 3 ? '; and ' + (problems.length - 3) + ' more.' : '.');
          row.append(note);
        }
        return [row];
      },
      describe: id => {
        const t = options.themes().get(id), text = t ? t.name : id;
        return { text, tag: '', aria: 'Theme: ' + text + '. Choose a theme', title: 'Theme: ' + text + '. Opens the list of themes.' };
      }
    });
  }

  const api = { GROUPS, LIST, RETIRED, PAGE, ids, entry, fallback, stub, reader, refresh, signature, applyPage, swatchBack, watchTheme, switcher, themeSwitcher };
  if (inNode) module.exports = api; else root.MonitorLookRegistry = api;
})(typeof window === 'undefined' ? globalThis : window);
