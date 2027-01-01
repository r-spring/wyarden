/* Wyarden 3D monitor: NEXUS look. Palette & base wireframes adapted from Entridir (GPL v3, 63197c31). */
(function (root) {
  'use strict';
  const S = (typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine).shapes;
  const look = {
    id: 'nexus', name: 'NEXUS', themeName: 'NEXUS', themes: ['glasshouse', 'editor-theme'], theme: 'dark',
    claims: { classes: true, providers: true }, providerShapes: true,
    font: "Consolas, 'Cascadia Code', 'SFMono-Regular', 'Liberation Mono', monospace",
    lineWidth: 1.15, glow: true, caption: t => t.toUpperCase(),
    palette: {
      bg: '#040b12', panel: '#07121b', line: '#28566b', ink: '#e8fcff', caption: '#c3dde4', muted: '#86a7b6', accent: '#61e5f5',
      cls: { agent: '#61e5f5', subagent: '#6a95ff', tool: '#7ee6ab', resource: '#b9a2ff', mcp: '#ffb36a' },
      provider: { claude: '#ff8a2a', codex: '#4d8dff', antigravity: '#c45cff', grok: '#3ddc4b', gemini: '#22d3b0' },
      floor: { agent: '#6f8996' },
      state: { needs: '#ffe14d', failed: '#ff647f', working: '#f4feff', unclear: '#b8c4cc', idle: '#9db4bf', done: '#7b919d' },
      clash: '#ff647f', fill: .1, solid: .88, floorFill: 0, floorLine: .5, post: .55, captionBack: 0, captionHalo: .8
    },
    mesh: key => S.nexusMesh(key, 'NEXUS')
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else (root.MonitorLooks = root.MonitorLooks || {})[look.id] = look;
})(typeof window === 'undefined' ? globalThis : window);
