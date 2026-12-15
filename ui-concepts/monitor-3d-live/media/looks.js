/* Wyarden 3D monitor: look registry, page CSS variable bindings, and look/theme switchers. */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;

  const GROUPS = ['Buildings', 'Boards and maps', 'Rings and webs', 'Instruments'];
  const LIST = [
    ['nexus', 'NEXUS', 0], ['skyline', 'Skyline', 0], ['circuit-city', 'Circuit City', 0], ['signal-house', 'Signal House', 0],
    ['editor-theme', 'Board', 1], ['control-room', 'Control Room', 1], ['paper', 'Score', 1], ['signal-terrain', 'Signal Terrain', 1],
    ['lattice', 'Lattice', 2], ['orbital', 'Orbital', 2], ['event-horizon', 'Event Horizon', 2], ['synapse', 'Synapse', 2], ['paper-dark', 'Star Chart', 2],
    ['apiary', 'Apiary', 3], ['loom', 'Loom', 3], ['switchboard', 'Switchboard', 3], ['elbows', 'Elbow Room', 3]
  ].map(([id, name, g]) => ({ id, name, group: GROUPS[g] }));
  const RETIRED = { 'glasshouse-original': 'nexus', 'battle-neon': 'control-room', abacus: 'loom' };
  const ids = () => LIST.map(e => e.id);
  const entry = id => LIST.find(e => e.id === id) || null;
  const fallback = id => (typeof id === 'string' && Object.prototype.hasOwnProperty.call(RETIRED, id) ? RETIRED[id] : id);

  const PAGE = {
    ui: '--ui', titleFont: '--title-font', titleStyle: '--title-style', titleWeight: '--title-weight', titleSize: '--title-size',
    titleSpacing: '--title-spacing', titleCase: '--title-case', titleColor: '--title-color', titleShadow: '--title-shadow',
    headFont: '--head-font', labelFont: '--label-font', labelSpacing: '--label-spacing', labelCase: '--label-case', radius: '--radius',
    panelInk: '--panel-ink', panelText: '--panel-text', panelMuted: '--panel-muted', panelLine: '--panel-line', panelAccent: '--panel-accent'
  };

  function stub(id) {
    const e = entry(id);
    if (!e) throw new Error('looks: "' + id + '" is not in the list');
    const base = inNode ? require('./look-nexus.js') : root.MonitorLooks && root.MonitorLooks.nexus;
    if (!base) throw new Error('looks: look-nexus.js must load before the stub of "' + id + '"');
    return { ...base, id, name: e.name, stub: true };
  }

  function reader(doc) {
    const st = doc.defaultView.getComputedStyle(doc.documentElement);
    return (name, fb) => String(st.getPropertyValue(name) || '').trim() || fb;
  }
  function refresh(look, doc) { if (typeof look.fromPage === 'function') look.fromPage(reader(doc)); return look; }
  const signature = l => JSON.stringify([l.theme, l.font, l.lineWidth, l.glow, l.captionSize, l.palette, l.page || null, l.chrome || '']);
  function applyPage(look, style) {
    const page = look.page && typeof look.page === 'object' ? look.page : {};
    for (const k of Object.keys(PAGE)) {
      const v = Object.prototype.hasOwnProperty.call(page, k) && typeof page[k] === 'string' ? page[k].trim() : '';
      if (v) style.setProperty(PAGE[k], v); else style.removeProperty(PAGE[k]);
    }
  }
  function swatchBack(look) {
    const page = look.page && typeof look.page === 'object' ? look.page : {};
    return ['panelInk', 'panelText', 'panelMuted'].some(k => typeof page[k] === 'string' && page[k].trim()) ? look.palette.bg : '';
  }
  function watchTheme(doc, changed) {
    const Obs = doc.defaultView.MutationObserver;
    if (typeof Obs !== 'function') return null;
    const obs = new Obs(() => changed());
    obs.observe(doc.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    if (doc.body) obs.observe(doc.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-kind', 'data-vscode-theme-id', 'data-vscode-theme-name'] });
    return obs;
  }

  function picker(doc, spec) {
    const $ = id => doc.getElementById(id), key = spec.key;
    const prev = $(key + '-prev'), next = $(key + '-next'), name = $(key + '-name'), panel = $(key + '-panel');
    const el = (t, cls, text) => { const n = doc.createElement(t); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
    const buttons = () => [...panel.querySelectorAll('button[data-' + key + ']:not(:disabled)')];
    const label = el('span', 'look-label'), tag = el('span', 'look-tag'), caret = el('span', 'look-caret', '▾');
    caret.setAttribute('aria-hidden', 'true'); tag.hidden = true;
    name.replaceChildren(label, tag, caret);

    let isOpen = false;
    const outside = e => { if (!panel.contains(e.target) && !name.contains(e.target)) close(false); };
    const rove = to => { for (const b of buttons()) b.tabIndex = b === to ? 0 : -1; };

    function rebuild() {
      const parts = [];
      for (const g of spec.groups()) {
        if (!g.items.length) continue;
        const box = el('div', 'look-group'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', g.name);
        box.append(el('span', 'group-name', g.name));
        for (const it of g.items) {
          const b = el('button'); b.type = 'button'; b.dataset[key] = it.id; b.setAttribute('aria-pressed', String(it.id === spec.current())); b.tabIndex = -1;
          if (it.swatch) {
            const strip = el('span', 'swatch'); strip.setAttribute('aria-hidden', 'true');
            for (const c of it.swatch) { const dot = el('span'); dot.style.background = c; strip.append(dot); }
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
      const hadFocus = panel.contains(doc.activeElement), focused = hadFocus && doc.activeElement?.dataset ? doc.activeElement.dataset[key] : '';
      if (spec.footer) parts.push(...spec.footer());
      panel.replaceChildren(...parts);
      if (isOpen) {
        const cur = buttons().find(b => b.dataset[key] === (focused || spec.current())) || buttons()[0];
        rove(cur); if (hadFocus && cur) cur.focus({ preventScroll: true });
      }
    }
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
      name.setAttribute('aria-label', d.aria); name.title = d.title;
      for (const b of panel.querySelectorAll('button[data-' + key + ']')) b.setAttribute('aria-pressed', String(b.dataset[key] === id));
      rove(buttons().find(b => b.dataset[key] === id) || buttons()[0]);
    }

    prev.addEventListener('click', () => step(-1));
    next.addEventListener('click', () => step(1));
    name.addEventListener('click', () => (isOpen ? close(true) : open()));
    name.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' && !isOpen) { e.preventDefault(); open(); }
      else if (e.key === 'Escape' && isOpen) { e.preventDefault(); close(true); }
    });
    panel.addEventListener('click', e => {
      const b = e.target.closest ? e.target.closest('button[data-' + key + ']') : null;
      if (!b || b.disabled) return;
      spec.choose(b.dataset[key]); close(true);
    });
    panel.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); close(true); return; }
      const list = buttons(), at = list.indexOf(doc.activeElement);
      if (at < 0) return;
      const to = { ArrowRight: (at + 1) % list.length, ArrowDown: (at + 1) % list.length, ArrowLeft: (at - 1 + list.length) % list.length, ArrowUp: (at - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault(); rove(list[to]); list[to].focus();
    });
    panel.addEventListener('focusout', e => { if (isOpen && e.relatedTarget && !panel.contains(e.relatedTarget) && !name.contains(e.relatedTarget)) close(false); });
    rebuild();
    return { show, rebuild, open, close: () => close(false), get isOpen() { return isOpen; } };
  }

  function switcher(doc, options) {
    const looks = options.looks || {}, has = id => Object.prototype.hasOwnProperty.call(looks, id) && !!looks[id] && typeof looks[id] === 'object';
    return picker(doc, {
      key: 'look', current: options.current, choose: id => { if (has(id)) options.choose(id); },
      groups: () => GROUPS.map(group => ({
        name: group,
        items: LIST.filter(e => e.group === group).map(e => !has(e.id) ? { id: e.id, name: e.name, tag: 'missing', label: e.name + ', missing', disabled: true, data: { missing: 'true' } }
          : looks[e.id].stub ? { id: e.id, name: e.name, tag: 'not built', label: e.name + ', not built', title: e.name + ' is not built yet. Until it is, it is drawn like NEXUS.', data: { stub: 'true' } }
          : { id: e.id, name: e.name })
      })),
      describe: id => {
        const e = entry(id), text = e ? e.name : id, st = !!(has(id) && looks[id].stub);
        return { text, tag: st ? 'not built' : '', aria: `Look: ${text}${st ? ', not built' : ''}. Choose a look`, title: `Look: ${text}${st ? ' (not built: drawn like NEXUS)' : ''}. Opens the list of looks.` };
      }
    });
  }

  function themeSwitcher(doc, options) {
    const item = t => ({ id: t.id, name: t.name, tag: t.edited ? 'edited' : '', label: `${t.name}${t.edited ? ', edited' : ''}, ${t.kind}`,
      swatch: [t.palette.bg, t.palette.accent, t.palette.cls.agent, t.palette.cls.tool, t.palette.cls.mcp] });
    return picker(doc, {
      key: 'theme', current: options.current, choose: id => { if (options.themes().has(id)) options.choose(id); },
      groups: () => {
        const all = options.themes(), first = options.presets(), rest = [...all.values()].filter(t => !first.includes(t.id));
        return [
          { name: 'For ' + options.lookName(), items: first.map(id => all.get(id)).filter(Boolean).map(item) },
          { name: 'More themes', items: rest.filter(t => !t.own).map(item) },
          { name: 'Your themes', items: rest.filter(t => t.own).map(item) }
        ];
      },
      footer: () => {
        const row = doc.createElement('div'); row.className = 'theme-foot';
        const edit = doc.createElement('button'); edit.type = 'button'; edit.id = 'theme-edit'; edit.textContent = 'Edit colours…';
        edit.title = "Opens the settings at this theme's colours, with a picker for each.";
        edit.addEventListener('click', () => options.edit());
        row.append(edit);
        const problems = options.problems();
        if (problems.length) {
          const note = doc.createElement('p'); note.className = 'theme-problems';
          note.textContent = 'Left out of your themes setting: ' + problems.slice(0, 3).join('; ') + (problems.length > 3 ? `; and ${problems.length - 3} more.` : '.');
          row.append(note);
        }
        return [row];
      },
      describe: id => {
        const t = options.themes().get(id), text = t ? t.name : id;
        return { text, tag: '', aria: `Theme: ${text}. Choose a theme`, title: `Theme: ${text}. Opens the list of themes.` };
      }
    });
  }

  const api = { GROUPS, LIST, RETIRED, PAGE, ids, entry, fallback, stub, reader, refresh, signature, applyPage, swatchBack, watchTheme, switcher, themeSwitcher };
  if (inNode) module.exports = api; else root.MonitorLookRegistry = api;
})(typeof window === 'undefined' ? globalThis : window);
