// @ts-check
/* Monitor 3D mock-up: where things go.
 *
 * Y is the class (one fixed floor each), X and Z are ownership (one column per session, in order
 * of first appearance), and inside a column each floor has nine fixed slots. A position is a pure
 * function of (column, floor, slot): it never depends on how many nodes there are, on the clock
 * or on a name. That is what keeps an existing node still when another arrives or leaves.
 *
 * This is the floors' arithmetic: where things go in a look that carries no space of its own (NEXUS,
 * Glasshouse). A look with a space (LOOKS.md, "Spaces") places a node by its own rule, from the same
 * address: the model gives out (column, floor, slot) by this file whatever the look.
 */
(function (root) {
  'use strict';

  const FLOORS = ['agent', 'mcp', 'tool', 'resource'];            // top to bottom
  const FLOOR_LEVEL = { resource: 0, tool: 1, mcp: 2, agent: 3 };
  const FLOOR_OF = { agent: 'agent', subagent: 'agent', mcp: 'mcp', tool: 'tool', resource: 'resource' };
  const FLOOR_TITLE = { agent: 'AGENTS', mcp: 'MCP SERVERS / BOUNDARY', tool: 'TOOLS', resource: 'RESOURCES' };

  const FLOOR_GAP = 170;        // world units between two floors
  const SPREAD = 1.6;           // "Separate the floors" multiplies the gap by this
  const COLUMNS_PER_ROW = 6;
  const MAX_COLUMNS = 500;      // the hub retains at most 500 sessions
  const CELL = 200;             // a column's footprint, square
  const PITCH = 250;            // column to column, along X
  const ROW_PITCH = 320;        // row to row, along Z (the second row stands behind the first)
  const SLOT_PITCH = 62;
  const SLOTS = 9;              // a 3 x 3 grid in each cell
  const STACK_SLOT = 8;         // the last slot belongs to the "+N" stack
  const AGENT_SLOT = 4;         // the centre of the agent floor belongs to the agent itself
  const DOCK = -1;              // the column index of the boundary dock, where MCP servers stand

  /** @param {string} floor @param {number} [spread] */
  function floorY(floor, spread) {
    return FLOOR_LEVEL[floor] * FLOOR_GAP * (spread || 1);
  }
  /** @param {number} col @param {any} [model] */
  function columnOrigin(col, model) {
    if (col === DOCK) return [-PITCH, 0];
    let extra = 0;
    for (let row = 0; model && row < Math.floor(col / COLUMNS_PER_ROW); row++) {
      let longest = SLOTS;
      for (let c = row * COLUMNS_PER_ROW; c < (row + 1) * COLUMNS_PER_ROW; c++)
        for (const floor of floorsOf(c)) longest = Math.max(longest, model.cells.get(c + '|' + floor)?.slots.length || 0);
      extra += Math.ceil((longest - SLOTS) / 3) * SLOT_PITCH;
    }
    return [(col % COLUMNS_PER_ROW) * PITCH, Math.floor(col / COLUMNS_PER_ROW) * ROW_PITCH + extra];   // +Z is away from the camera
  }
  /** @param {number} slot */
  function slotOffset(slot) {
    return [(slot % 3 - 1) * SLOT_PITCH, (Math.floor(slot / 3) - 1) * SLOT_PITCH];   // row 0 is at the front
  }
  /**
   * World position of a slot. `place` is anything with col, floor and slot.
   * @param {{ col: number, floor: string, slot: number }} place
   * @param {number} [spread]
   * @param {any} [model]
   * @param {number[]} [origin]
   */
  function position(place, spread, model, origin = columnOrigin(place.col, model)) {
    const offset = slotOffset(place.slot);
    return [origin[0] + offset[0], floorY(place.floor, spread), origin[1] + offset[1]];
  }
  /**
   * The four corners of one column's tile on one floor.
   * @param {number} col
   * @param {string} floor
   * @param {number} [spread]
   * @param {any} [model]
   */
  function tile(col, floor, spread, model) {
    const origin = columnOrigin(col, model), y = floorY(floor, spread), h = CELL / 2;
    const back = h + Math.ceil(((model?.cells.get(col + '|' + floor)?.slots.length || SLOTS) - SLOTS) / 3) * SLOT_PITCH;
    return [[origin[0] - h, y, origin[1] - h], [origin[0] + h, y, origin[1] - h], [origin[0] + h, y, origin[1] + back], [origin[0] - h, y, origin[1] + back]];   // front left first
  }
  /**
   * Which floors a column has: the dock only carries the MCP floor, a session column the other three.
   * @param {number} col
   */
  function floorsOf(col) {
    return col === DOCK ? ['mcp'] : ['agent', 'tool', 'resource'];
  }
  /**
   * The slots a class may take in its cell, lowest first.
   * @param {string} cls
   */
  function slotsFor(cls) {
    if (cls === 'agent') return [AGENT_SLOT];
    if (cls === 'subagent') return [0, 1, 2, 3, 5, 6, 7];
    return [0, 1, 2, 3, 4, 5, 6, 7];
  }
  /**
   * The box around the floors of the given columns, with the dock unless `withDock` is false.
   * @param {number[]} [cols]
   * @param {number} [spread]
   * @param {boolean} [withDock]
   * @param {any} [model]
   */
  function bounds(cols, spread, withDock, model) {
    const raw = (withDock === false ? [] : [DOCK]).concat(cols || []), all = raw.length ? raw : [0], h = CELL / 2;
    const min = [Infinity, 0, Infinity], max = [-Infinity, floorY('agent', spread) + 60, -Infinity];
    for (const col of all) {
      const origin = columnOrigin(col, model);
      min[0] = Math.min(min[0], origin[0] - h); max[0] = Math.max(max[0], origin[0] + h);
      min[2] = Math.min(min[2], origin[1] - h); max[2] = Math.max(max[2], ...floorsOf(col).map(f => tile(col, f, spread, model)[2][2]));
    }
    return { min, max };
  }

  const api = {
    FLOORS, FLOOR_LEVEL, FLOOR_OF, FLOOR_TITLE, FLOOR_GAP, SPREAD, COLUMNS_PER_ROW, MAX_COLUMNS, CELL, PITCH, ROW_PITCH,
    SLOT_PITCH, SLOTS, STACK_SLOT, AGENT_SLOT, DOCK,
    floorY, columnOrigin, slotOffset, position, tile, floorsOf, slotsFor, bounds
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MonitorLayout = api;
})(typeof window === 'undefined' ? globalThis : window);
