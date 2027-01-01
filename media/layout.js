// @ts-check
(function (root) {
  'use strict';
  const FLOORS = ['agent', 'mcp', 'tool', 'resource'];
  const FLOOR_LEVEL = { resource: 0, tool: 1, mcp: 2, agent: 3 };
  const FLOOR_OF = { agent: 'agent', subagent: 'agent', mcp: 'mcp', tool: 'tool', resource: 'resource' };
  const FLOOR_TITLE = { agent: 'AGENTS', mcp: 'MCP SERVERS / BOUNDARY', tool: 'TOOLS', resource: 'RESOURCES' };
  const FLOOR_GAP = 170, SPREAD = 1.6, COLUMNS_PER_ROW = 6, MAX_COLUMNS = 500;
  const CELL = 200, PITCH = 250, ROW_PITCH = 320, SLOT_PITCH = 62, SLOTS = 9, STACK_SLOT = 8, AGENT_SLOT = 4, DOCK = -1;

  /** @param {string} floor @param {number} [spread] */
  const floorY = (floor, spread) => FLOOR_LEVEL[floor] * FLOOR_GAP * (spread || 1);
  /** @param {number} col */
  const floorsOf = col => (col === DOCK ? ['mcp'] : ['agent', 'tool', 'resource']);
  /** @param {string} cls */
  const slotsFor = cls => (cls === 'agent' ? [AGENT_SLOT] : cls === 'subagent' ? [0, 1, 2, 3, 5, 6, 7] : [0, 1, 2, 3, 4, 5, 6, 7]);
  /** @param {number} slot */
  const slotOffset = slot => [(slot % 3 - 1) * SLOT_PITCH, (Math.floor(slot / 3) - 1) * SLOT_PITCH];

  const rowCache = new WeakMap();
  /** @param {number} row @param {any} model */
  function rowExtra(row, model) {
    let longest = SLOTS;
    for (let c = row * COLUMNS_PER_ROW; c < (row + 1) * COLUMNS_PER_ROW; c++)
      for (const f of floorsOf(c)) longest = Math.max(longest, model.cells.get(c + '|' + f)?.slots.length || 0);
    return Math.ceil((longest - SLOTS) / 3) * SLOT_PITCH;
  }

  /** @param {number} col @param {any} [model] */
  function columnOrigin(col, model) {
    if (col === DOCK) return [-PITCH, 0];
    const targetRow = Math.floor(col / COLUMNS_PER_ROW);
    let extra = 0;
    if (model && targetRow > 0) {
      if (typeof model.rev === 'number') {
        let entry = rowCache.get(model);
        if (!entry || entry.rev !== model.rev || entry.cells !== model.cells) {
          entry = { rev: model.rev, cells: model.cells, extras: [0] };
          rowCache.set(model, entry);
        }
        for (let r = entry.extras.length; r <= targetRow; r++) entry.extras[r] = entry.extras[r - 1] + rowExtra(r - 1, model);
        extra = entry.extras[targetRow];
      } else {
        for (let row = 0; row < targetRow; row++) extra += rowExtra(row, model);
      }
    }
    return [(col % COLUMNS_PER_ROW) * PITCH, targetRow * ROW_PITCH + extra];
  }
  /** @param {{ col: number, floor: string, slot: number }} place @param {number} [spread] @param {any} [model] @param {number[]} [origin] */
  function position(place, spread, model, origin = columnOrigin(place.col, model)) {
    const [dx, dz] = slotOffset(place.slot);
    return [origin[0] + dx, floorY(place.floor, spread), origin[1] + dz];
  }
  const tileBack = (col, floor, model) => CELL / 2 + Math.ceil(((model?.cells.get(col + '|' + floor)?.slots.length || SLOTS) - SLOTS) / 3) * SLOT_PITCH;
  /** @param {number} col @param {string} floor @param {number} [spread] @param {any} [model] @param {number[]} [origin] */
  function tile(col, floor, spread, model, origin = columnOrigin(col, model)) {
    const o = origin, y = floorY(floor, spread), h = CELL / 2, back = tileBack(col, floor, model);
    return [[o[0] - h, y, o[1] - h], [o[0] + h, y, o[1] - h], [o[0] + h, y, o[1] + back], [o[0] - h, y, o[1] + back]];
  }
  /** @param {number[]} [cols] @param {number} [spread] @param {boolean} [withDock] @param {any} [model] */
  function bounds(cols, spread, withDock, model) {
    const raw = (withDock === false ? [] : [DOCK]).concat(cols || []), all = raw.length ? raw : [0], h = CELL / 2;
    const min = [Infinity, 0, Infinity], max = [-Infinity, floorY('agent', spread) + 60, -Infinity];
    for (const col of all) {
      const o = columnOrigin(col, model);
      min[0] = Math.min(min[0], o[0] - h); max[0] = Math.max(max[0], o[0] + h);
      min[2] = Math.min(min[2], o[1] - h);
      for (const f of floorsOf(col)) max[2] = Math.max(max[2], o[1] + tileBack(col, f, model));
    }
    return { min, max };
  }

  const api = {
    FLOORS, FLOOR_LEVEL, FLOOR_OF, FLOOR_TITLE, FLOOR_GAP, SPREAD, COLUMNS_PER_ROW, MAX_COLUMNS, CELL, PITCH, ROW_PITCH,
    SLOT_PITCH, SLOTS, STACK_SLOT, AGENT_SLOT, DOCK, floorY, columnOrigin, slotOffset, position, tile, floorsOf, slotsFor, bounds
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MonitorLayout = api;
})(typeof window === 'undefined' ? globalThis : window);
