/* Wyarden 3D monitor, the page: the find box. Ctrl+F, or / outside a text box, finds a node by name, and the match is
 * selected as a selection by keys is.
 *
 * Split from page.js, which calls MonitorPageFind once, where this section stood, with P, what the page's parts share;
 * it gives nothing back. Nothing here runs before that call.
 */
window.MonitorPageFind = function (P) {
  'use strict';
  const L = window.MonitorLayout, N = window.MonitorNav;
  const { $, el, view, canvas, select, setIsolated } = P;

  /* ---------- find a node by name: Ctrl+F, or / outside a text box ---------- */

  const findBox = $('find'), findInput = $('find-input'), findList = $('find-list');
  let findHits = [], findAt = 0;
  function openFind() {
    P.closeFilters?.(false);
    findBox.hidden = false; findInput.value = ''; findAt = 0;
    renderFind(); findInput.focus();
  }
  function closeFind(back) {
    if (findBox.hidden) return;
    findBox.hidden = true; findHits = []; findList.textContent = ''; findInput.setAttribute('aria-expanded', 'false'); findInput.removeAttribute('aria-activedescendant');
    if (back) canvas.focus();
  }
  function renderFind() {
    findHits = N.find(P.model, findInput.value, 8);
    findAt = Math.max(0, Math.min(findAt, findHits.length - 1));
    findList.textContent = '';
    findHits.forEach((hit, i) => {
      const li = el('li', '', hit.text);
      li.id = 'find-' + i; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === findAt));
      li.addEventListener('mousedown', e => { e.preventDefault(); chooseFind(i); });         // before the input loses the focus
      findList.appendChild(li);
    });
    if (!findHits.length && findInput.value.trim()) findList.appendChild(el('li', 'none', 'No node has that name.'));
    findInput.setAttribute('aria-expanded', String(findHits.length > 0));
    if (findHits.length) findInput.setAttribute('aria-activedescendant', 'find-' + findAt); else findInput.removeAttribute('aria-activedescendant');
  }
  /** The match is selected, and the view moves to it as a selection by keys does; an isolated column that hides it is let go. */
  function chooseFind(i) {
    const hit = findHits[i];
    if (!hit) return;
    const n = P.model.nodes.get(hit.id);
    if (view.isolated != null && n && n.col !== L.DOCK && n.col !== view.isolated) setIsolated(false);
    closeFind(true);
    select(hit.id, 'keys');
  }
  findInput.addEventListener('input', () => { findAt = 0; renderFind(); });
  findInput.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (findHits.length) { findAt = (findAt + (e.key === 'ArrowDown' ? 1 : findHits.length - 1)) % findHits.length; renderFind(); }
    } else if (e.key === 'Enter') { e.preventDefault(); chooseFind(findAt); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(true); }
  });
  findInput.addEventListener('blur', () => closeFind(false));
  document.addEventListener('keydown', e => {
    const t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    const ctrlF = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f';
    if (ctrlF || (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)) { e.preventDefault(); openFind(); }
  });

  return { refreshFind: () => { if (!findBox.hidden) renderFind(); } };
};
