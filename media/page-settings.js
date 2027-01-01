/* Wyarden 3D monitor, the page: settings popover (timestamps, alerts, theme colour pickers). */
window.MonitorPageSettings = function (P) {
  'use strict';
  const E = window.MonitorEngine, M = window.MonitorModel, N = window.MonitorNav, T = window.MonitorThemes;
  const { $, el, setText, state, feed, SHIPPED, refreshLook, editThemeFile, tick } = P;
  const gear = $('settings'), settingsPanel = $('settings-panel'), coloursButton = $('settings-theme-edit'), coloursBox = $('theme-colours');
  const ALERTS = ['waiting', 'clash', 'context', 'failures', 'done'];
  const REMOTE_BOOLS = ['showHostSummary'];
  let alerts = Object.fromEntries(ALERTS.map(k => [k, false]));

  const allRow = settingsPanel.querySelector('.setting-all');
  const TELL = [['true', 'Tell me'], ['false', 'Don\u2019t']];
  for (const [key, label, options] of [['context', 'Context nears limit (85 %)', TELL], ['failures', 'Repeated tool failures', TELL], ['done', 'Long task finishes (2 min+)', TELL],
    ['showHostSummary', 'Remote host details', [['true', 'Show'], ['false', 'Hide']]]]) {
    if (settingsPanel.querySelector('button[data-setting="' + key + '"]')) continue;
    const row = el('div', 'setting'), name = el('span', 'group-name', label), seg = el('span', 'seg');
    name.id = 'setting-' + key; row.setAttribute('role', 'group'); row.setAttribute('aria-labelledby', name.id);
    for (const [val, text] of options) { const b = el('button', '', text); b.type = 'button'; b.dataset.setting = key; b.dataset.value = val; seg.append(b); }
    row.append(name, seg);
    if (allRow) settingsPanel.insertBefore(row, allRow); else settingsPanel.append(row);
  }
  const valueOf = b => (b.dataset.setting === 'seconds' || ALERTS.includes(b.dataset.setting) || REMOTE_BOOLS.includes(b.dataset.setting) ? b.dataset.value === 'true' : b.dataset.value);
  const chosen = key => (ALERTS.includes(key) ? alerts[key] : REMOTE_BOOLS.includes(key) ? state.remote?.[key] !== false : P.times[key]);

  function showSettings() {
    for (const b of settingsPanel.querySelectorAll('button[data-setting]')) b.setAttribute('aria-pressed', String(chosen(b.dataset.setting) === valueOf(b)));
    showColours();
    const now = Date.now();
    setText($('settings-example'), P.times.style === 'off' ? 'Times are hidden. Work that is happening now still says “Running now”.'
      : 'For example: ' + N.when(now - 125000, P.times, now, { ms: 3200 }) + ', and while it runs: ' + N.when(now - 12000, P.times, now, { live: 'Running now' }) + '.');
  }
  function openSettings(open) {
    settingsPanel.hidden = !open; gear.setAttribute('aria-expanded', String(open));
    if (!open) { revertPreview(); return; }
    showSettings(); (settingsPanel.querySelector('button[aria-pressed="true"]') || settingsPanel.querySelector('button')).focus();
  }
  gear.addEventListener('click', () => openSettings(settingsPanel.hidden));
  document.addEventListener('pointerdown', e => { if (!settingsPanel.hidden && !settingsPanel.contains(e.target) && !gear.contains(e.target)) openSettings(false); }, true);
  settingsPanel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); openSettings(false); gear.focus(); } });
  settingsPanel.addEventListener('focusout', e => { if (e.relatedTarget && !settingsPanel.contains(e.relatedTarget) && !gear.contains(e.relatedTarget)) openSettings(false); });
  settingsPanel.addEventListener('click', e => {
    const b = e.target.closest?.('button[data-setting]');
    if (!b) return;
    const key = b.dataset.setting, value = valueOf(b);
    if (chosen(key) === value) return;
    if (ALERTS.includes(key)) alerts = { ...alerts, [key]: value };
    else if (REMOTE_BOOLS.includes(key)) { state.remote = { ...state.remote, [key]: value }; P.renderEnvBadge?.(); }
    else P.times = N.timeSettings({ ...P.times, [key]: value });
    feed.post({ type: 'setting', key, value }); showSettings(); tick();
    $('live').textContent = (ALERTS.includes(key) || REMOTE_BOOLS.includes(key) ? b.closest('.setting')?.querySelector('.group-name')?.textContent + ': ' : 'Timestamps: ') + b.textContent + '.';
  });
  feed.onSettings = (value, told, remote) => {
    P.times = N.timeSettings(value); alerts = Object.fromEntries(ALERTS.map(k => [k, told?.[k] === true]));
    if (remote && typeof remote === 'object') { state.remote = { ...state.remote, showHostSummary: remote.showHostSummary !== false }; P.renderEnvBadge?.(); }
    showSettings(); tick();
  };
  $('settings-all').addEventListener('click', () => { openSettings(false); gear.focus(); feed.post({ type: 'settings-open' }); $('live').textContent = 'Opening Entomatica add-on settings for Wyarden.'; });

  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const PICKERS = [
    ['Page', [['bg', '', 'Background'], ['panel', '', 'Panels'], ['line', '', 'Lines'], ['ink', '', 'Strong text'], ['caption', '', 'Text'], ['muted', '', 'Quiet text'], ['accent', '', 'Accent']]],
    ['Classes', [['cls', 'agent', 'Agent'], ['cls', 'subagent', 'Subagent'], ['cls', 'tool', 'Tool'], ['cls', 'mcp', 'MCP server'], ['cls', 'resource', 'Resource']]],
    ['Providers', T.GROUP_KEYS.provider.map(k => ['provider', k, (E.PROVIDERS || {})[k] || cap(k)])],
    ['States', T.GROUP_KEYS.state.map(k => ['state', k, cap(M.STATES[k] ? M.STATES[k].name : k)])]
  ];
  for (const [name, list] of PICKERS) {
    const group = el('div', 'colour-group'), grid = el('div', 'colour-grid');
    group.setAttribute('role', 'group'); group.setAttribute('aria-label', name);
    for (const [key, sub, label] of list) {
      const row = el('label', 'colour'), input = document.createElement('input');
      input.type = 'color'; input.dataset.colour = key; if (sub) input.dataset.sub = sub;
      row.append(input, el('span', '', label)); grid.append(row);
    }
    group.append(el('span', 'group-name', name), grid); $('theme-pickers').append(group);
  }
  const plain = v => !!v && typeof v === 'object' && !Array.isArray(v), hexCtx = document.createElement('canvas').getContext('2d');
  function hexOf(colour) {
    if (!hexCtx) return /^#[0-9a-f]{6}$/i.test(colour) ? colour.toLowerCase() : '#000000';
    hexCtx.fillStyle = '#000000'; hexCtx.fillStyle = String(colour);
    const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(hexCtx.fillStyle);
    return m ? '#' + [m[1], m[2], m[3]].map(v => Number(v).toString(16).padStart(2, '0')).join('') : hexCtx.fillStyle;
  }
  function showColours() {
    const theme = P.themes.get(P.applied.themeId), pal = P.applied.palette, edited = !!(theme && theme.edited);
    setText($('setting-theme'), 'Theme: ' + P.applied.themeName + (edited ? ', edited' : ''));
    for (const input of coloursBox.querySelectorAll('input[data-colour]')) {
      const group = pal[input.dataset.colour], colour = input.dataset.sub ? plain(group) && group[input.dataset.sub] : group;
      input.parentNode.hidden = typeof colour !== 'string';
      if (typeof colour === 'string') { const hex = hexOf(colour); if (input.value !== hex) input.value = hex; }
    }
    for (const group of coloursBox.querySelectorAll('.colour-group')) group.hidden = !group.querySelector('.colour:not([hidden])');
    $('theme-reset').hidden = !edited;
  }
  let previewing = false, previewRaf = 0, pendingPreview = null;
  function revertPreview() {
    if (previewRaf) { cancelAnimationFrame(previewRaf); previewRaf = 0; }
    pendingPreview = null;
    if (!previewing) return;
    previewing = false;
    const own = T.withOwn(SHIPPED, state.own);
    P.themes = own.themes; state.problems = own.problems;
    refreshLook();
  }
  function openColours(open) {
    coloursBox.hidden = !open; coloursButton.setAttribute('aria-expanded', String(open));
    setText(coloursButton, open ? 'Hide colours' : 'Edit colours');
    if (open) showColours(); else revertPreview();
  }
  function pickColour(input, chosenNow) {
    const id = P.applied.themeId, key = input.dataset.colour, sub = input.dataset.sub || '', value = input.value;
    if (!/^#[0-9a-f]{6}$/.test(value)) return;
    const all = plain(state.own) ? state.own : {}, had = Object.prototype.hasOwnProperty.call(all, id) && plain(all[id]) ? all[id] : {};
    const setting = { ...all, [id]: { ...had, [key]: sub ? { ...(plain(had[key]) ? had[key] : {}), [sub]: value } : value } };
    const own = T.withOwn(SHIPPED, setting);
    P.themes = own.themes; state.problems = own.problems;
    if (chosenNow) { previewing = false; state.own = setting; } else previewing = true;
    refreshLook();
    if (!chosenNow) return;
    feed.post({ type: 'theme-colours', theme: id, colours: sub ? { [key]: { [sub]: value } } : { [key]: value } });
    $('live').textContent = 'Theme colour set: ' + input.parentNode.textContent + '.';
  }
  coloursBox.addEventListener('input', e => {
    const inp = e.target?.matches?.('input[data-colour]') ? e.target : null;
    if (!inp) return;
    if (typeof requestAnimationFrame !== 'function') { pickColour(inp, false); return; }
    if (!previewRaf) {
      pickColour(inp, false);
      previewRaf = requestAnimationFrame(() => {
        previewRaf = 0;
        const next = pendingPreview; pendingPreview = null;
        if (next) pickColour(next, false);
      });
    } else pendingPreview = inp;
  });
  coloursBox.addEventListener('change', e => {
    const inp = e.target?.matches?.('input[data-colour]') ? e.target : null;
    if (!inp) return;
    if (previewRaf) { cancelAnimationFrame(previewRaf); previewRaf = 0; }
    pendingPreview = null;
    pickColour(inp, true);
  });
  coloursButton.addEventListener('click', () => openColours(coloursBox.hidden));
  $('theme-reset').addEventListener('click', () => { feed.post({ type: 'theme-reset', theme: P.applied.themeId }); $('live').textContent = 'Asking before ' + P.applied.themeName + ' is reset.'; });
  $('theme-file').addEventListener('click', () => { openSettings(false); gear.focus(); editThemeFile(); });

  return { openSettings, openColours, showColours, settingsPanel, coloursBox };
};
