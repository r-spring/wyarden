/* Wyarden 3D monitor, the page: the settings, under the gear in the top right corner. How a time is written, the
 * editor's alerts, a colour picker for each colour of the theme shown, and the buttons that open the owner's settings.
 * The host keeps every choice in the owner's settings.
 *
 * Split from page.js, which calls MonitorPageSettings once, where this section stood, with P, what the page's parts share;
 * it gives back what the page calls. Nothing here runs before that call.
 */
window.MonitorPageSettings = function (P) {
  'use strict';
  const E = window.MonitorEngine, M = window.MonitorModel, N = window.MonitorNav;
  const T = window.MonitorThemes;            // themes.js: the colours a look is drawn in
  const { $, el, setText, state, feed, SHIPPED, refreshLook, editThemeFile, tick } = P;

  /* ---------- the settings: the gear in the top right corner, after Motion ---------- */

  const gear = $('settings'), settingsPanel = $('settings-panel');
  const coloursButton = $('settings-theme-edit'), coloursBox = $('theme-colours');
  // Alerts & host summary preferences saved in Entomatica add-on data.
  const ALERTS = ['waiting', 'clash', 'context', 'failures', 'done'];
  const REMOTE_BOOLS = ['showHostSummary'];
  let alerts = { waiting: false, clash: false, context: false, failures: false, done: false };
  const EXTRA_ROWS = [
    ['context', 'Context nears limit (85 %)', [['true', 'Tell me'], ['false', 'Don\u2019t']]],
    ['failures', 'Repeated tool failures', [['true', 'Tell me'], ['false', 'Don\u2019t']]],
    ['done', 'Long task finishes (2 min+)', [['true', 'Tell me'], ['false', 'Don\u2019t']]],
    ['showHostSummary', 'Remote host details', [['true', 'Show'], ['false', 'Hide']]]
  ];
  const allRow = settingsPanel.querySelector('.setting-all');
  for (const [key, label, options] of EXTRA_ROWS) {
    if (settingsPanel.querySelector('button[data-setting="' + key + '"]')) continue;
    const row = el('div', 'setting'), name = el('span', 'group-name', label), seg = el('span', 'seg');
    name.id = 'setting-' + key;
    row.setAttribute('role', 'group'); row.setAttribute('aria-labelledby', name.id);
    for (const [val, text] of options) {
      const b = el('button', '', text);
      b.type = 'button'; b.dataset.setting = key; b.dataset.value = val;
      seg.append(b);
    }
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
    settingsPanel.hidden = !open;
    gear.setAttribute('aria-expanded', String(open));
    if (!open) return;
    showSettings();
    (settingsPanel.querySelector('button[aria-pressed="true"]') || settingsPanel.querySelector('button')).focus();
  }
  gear.addEventListener('click', () => openSettings(settingsPanel.hidden));
  document.addEventListener('pointerdown', e => { if (!settingsPanel.hidden && !settingsPanel.contains(e.target) && !gear.contains(e.target)) openSettings(false); }, true);
  settingsPanel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); openSettings(false); gear.focus(); } });
  settingsPanel.addEventListener('focusout', e => { if (e.relatedTarget && !settingsPanel.contains(e.relatedTarget) && !gear.contains(e.relatedTarget)) openSettings(false); });
  // A choice shows at once, and goes to the host, which keeps it in the owner's settings and sends it back.
  settingsPanel.addEventListener('click', e => {
    const b = e.target.closest ? e.target.closest('button[data-setting]') : null;
    if (!b) return;
    const key = b.dataset.setting, value = valueOf(b);
    if (chosen(key) === value) return;
    if (ALERTS.includes(key)) alerts = Object.assign({}, alerts, { [key]: value });
    else if (REMOTE_BOOLS.includes(key)) {
      state.remote = Object.assign({}, state.remote, { [key]: value });
      P.renderEnvBadge?.();
    }
    else P.times = N.timeSettings(Object.assign({}, P.times, { [key]: value }));
    feed.post({ type: 'setting', key, value });
    showSettings(); tick();
    const group = b.closest('.setting')?.querySelector('.group-name')?.textContent;
    $('live').textContent = (ALERTS.includes(key) || REMOTE_BOOLS.includes(key) ? group + ': ' : 'Timestamps: ') + b.textContent + '.';
  });
  feed.onSettings = (value, told, remote) => {
    P.times = N.timeSettings(value);
    alerts = Object.fromEntries(ALERTS.map(k => [k, told?.[k] === true]));
    if (remote && typeof remote === 'object') {
      state.remote = Object.assign({}, state.remote, { showHostSummary: remote.showHostSummary !== false });
      P.renderEnvBadge?.();
    }
    showSettings(); tick();
  };
  // Opens Entomatica add-on settings for Wyarden.
  $('settings-all').addEventListener('click', () => { openSettings(false); gear.focus(); feed.post({ type: 'settings-open' }); $('live').textContent = 'Opening Entomatica add-on settings for Wyarden.'; });

  /* The colours of the theme shown, a picker each, under "Edit colours". A colour shows while it is being chosen, on
     this page only; once it is chosen the host keeps it in the owner's setting wyardenMonitor.themes, as a change to
     that theme, and sends the setting back. What has no picker (a floor's own colour, the ground, the scenery, the
     title) is set in the settings file: "Open settings file…". Each row: the palette's key, the key inside its
     group or '', and the picker's name. */
  const sentence = text => text.charAt(0).toUpperCase() + text.slice(1);
  const PICKERS = [
    ['Page', [['bg', '', 'Background'], ['panel', '', 'Panels'], ['line', '', 'Lines'], ['ink', '', 'Strong text'], ['caption', '', 'Text'], ['muted', '', 'Quiet text'], ['accent', '', 'Accent']]],
    ['Classes', [['cls', 'agent', 'Agent'], ['cls', 'subagent', 'Subagent'], ['cls', 'tool', 'Tool'], ['cls', 'mcp', 'MCP server'], ['cls', 'resource', 'Resource']]],
    ['Providers', T.GROUP_KEYS.provider.map(key => ['provider', key, (E.PROVIDERS || {})[key] || sentence(key)])],
    ['States', T.GROUP_KEYS.state.map(key => ['state', key, sentence(M.STATES[key] ? M.STATES[key].name : key)])]
  ];
  for (const [name, list] of PICKERS) {
    const group = el('div', 'colour-group'), grid = el('div', 'colour-grid');
    group.setAttribute('role', 'group'); group.setAttribute('aria-label', name);
    for (const [key, sub, label] of list) {
      const row = el('label', 'colour'), input = document.createElement('input');
      input.type = 'color'; input.dataset.colour = key;
      if (sub) input.dataset.sub = sub;
      row.append(input, el('span', '', label));
      grid.append(row);
    }
    group.append(el('span', 'group-name', name), grid);
    $('theme-pickers').append(group);
  }
  const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const hexContext = document.createElement('canvas').getContext('2d');
  /** A colour as a picker takes it: #rrggbb. A see-through colour is shown solid, and what is no colour is black. */
  function hexOf(colour) {
    if (!hexContext) return /^#[0-9a-f]{6}$/i.test(colour) ? colour.toLowerCase() : '#000000';
    hexContext.fillStyle = '#000000'; hexContext.fillStyle = String(colour);
    const text = hexContext.fillStyle, m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(text);
    return m ? '#' + [m[1], m[2], m[3]].map(v => Number(v).toString(16).padStart(2, '0')).join('') : text;
  }
  /** Each picker at its colour in the theme shown. A colour the theme does not have (a look without providers' colours) has no picker. */
  function showColours() {
    const theme = P.themes.get(P.applied.themeId), pal = P.applied.palette, edited = !!(theme && theme.edited);
    setText($('setting-theme'), 'Theme: ' + P.applied.themeName + (edited ? ', edited' : ''));
    for (const input of coloursBox.querySelectorAll('input[data-colour]')) {
      const group = pal[input.dataset.colour], colour = input.dataset.sub ? plain(group) && group[input.dataset.sub] : group;
      input.parentNode.hidden = typeof colour !== 'string';
      if (typeof colour !== 'string') continue;
      const hex = hexOf(colour);
      if (input.value !== hex) input.value = hex;
    }
    for (const group of coloursBox.querySelectorAll('.colour-group')) group.hidden = !group.querySelector('.colour:not([hidden])');
    $('theme-reset').hidden = !edited;        // only a shipped theme the owner changed has colours to go back to
  }
  function openColours(open) {
    coloursBox.hidden = !open;
    coloursButton.setAttribute('aria-expanded', String(open));
    setText(coloursButton, open ? 'Hide colours' : 'Edit colours');
    if (open) showColours();
  }
  /** The owner's setting with one colour of one theme changed: what the host will write, worked out here to show it at once. */
  function withColour(setting, id, key, sub, value) {
    const all = plain(setting) ? setting : {}, had = Object.prototype.hasOwnProperty.call(all, id) && plain(all[id]) ? all[id] : {};
    return Object.assign({}, all, { [id]: Object.assign({}, had, { [key]: sub ? Object.assign({}, plain(had[key]) ? had[key] : {}, { [sub]: value }) : value }) });
  }
  /** A picker moved (`chosen` false: shown here only) or closed on a colour (`chosen`: the host keeps it). */
  function pickColour(input, chosen) {
    const id = P.applied.themeId, key = input.dataset.colour, sub = input.dataset.sub || '', value = input.value;
    if (!/^#[0-9a-f]{6}$/.test(value)) return;
    const setting = withColour(state.own, id, key, sub, value), own = T.withOwn(SHIPPED, setting);
    P.themes = own.themes; state.own = setting; state.problems = own.problems;
    refreshLook();
    if (!chosen) return;
    feed.post({ type: 'theme-colours', theme: id, colours: sub ? { [key]: { [sub]: value } } : { [key]: value } });
    $('live').textContent = 'Theme colour set: ' + input.parentNode.textContent + '.';
  }
  const picker = e => (e.target && e.target.matches && e.target.matches('input[data-colour]') ? e.target : null);
  coloursBox.addEventListener('input', e => { if (picker(e)) pickColour(picker(e), false); });
  coloursBox.addEventListener('change', e => { if (picker(e)) pickColour(picker(e), true); });
  coloursButton.addEventListener('click', () => openColours(coloursBox.hidden));
  $('theme-reset').addEventListener('click', () => { feed.post({ type: 'theme-reset', theme: P.applied.themeId }); $('live').textContent = 'Asking before ' + P.applied.themeName + ' is reset.'; });
  $('theme-file').addEventListener('click', () => { openSettings(false); gear.focus(); editThemeFile(); });

  return { openSettings, openColours, showColours, settingsPanel, coloursBox };
};
