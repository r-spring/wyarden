# How to write a look

**What a look is:** one file, `media/look-<id>.js`, that puts one object on `MonitorLooks`. It says where each thing stands (a space of its own, see "Spaces"), what shape it is, and how the scene is lettered. A look without a space stands on the floors, as NEXUS does; every other look carries a space, and the looks test fails one that does not. A look is never told a state or a time, and it adds no control.
**What a theme is:** the colours. A look's palette is also a theme, under the look's id, that every other look can wear; the owner picks a look and a theme apart (see "Themes"). So a look must draw every colour from the palette it is handed, never from a constant.
**What you change:** your own `media/look-<id>.js`. Nothing else: the list, the switcher, the script tags and the tests already know your id.
**Done when:** `node --test ui-concepts/monitor-3d-live/test/looks.test.js` no longer counts your look as "to do" and fails nothing (a look other than NEXUS fails without a space of its own, and one that draws a colour its theme does not hold fails in every other theme).

## The file

Replace the whole stub by this, and leave out `stub`. Keep the first and last lines as they are: the same file is loaded by the page and by the tests in Node.

```js
(function (root) {
  'use strict';
  const E = typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.MonitorEngine;
  const S = E.shapes;

  const look = {
    id: 'circuit-city',                 // the file's id, and its own theme's id; the switcher shows the name in media/looks.js
    name: 'Circuit City',
    themeName: 'Circuit City',          // the name of this palette in the theme list
    themes: ['battle-neon', 'skyline'], // two more themes this look offers first, beside its own (see "Themes")
    theme: 'dark',                      // 'dark' or 'light': the browser's own colour scheme (scroll bars), and its theme's kind
    claims: {},                         // see "What a look claims"
    font: "Consolas, monospace",        // captions in the scene, the figures under it, the inspector's lists
    lineWidth: 1.2,                     // a shape's edges, 0.5 to 4
    glow: true,                         // a wide faint stroke under each edge, in the class's colour
    caption: text => text.toUpperCase(),// every caption and tile label passes through it: its case; return a text
    palette: { /* below */ },
    mesh(key) { /* below */ }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = look;
  else { root.MonitorLooks = root.MonitorLooks || {}; root.MonitorLooks[look.id] = look; }
})(typeof window === 'undefined' ? globalThis : window);
```

`look-nexus.js` is a complete small example (it stands on the floors); `look-synapse.js` is one with a space. `test/fixtures/looks/look-every-knob.js` uses every knob below at once (it is a test's look, not a pretty one).

## The palette (all required unless marked)

| Key | What it does |
|---|---|
| `bg` | The scene's background, and the stage round it. |
| `panel` | The background of the bar, the list, the inspector, the legend and the boxes over the scene. |
| `line` | Borders and rules on the page; a backdrop item's colour when it names none. |
| `ink` | The strongest text; the outline of the selected shape. |
| `caption` | Ordinary text on the page; a caption in the scene. |
| `muted` | Quiet text; a caption's second line. |
| `accent` | A pressed button, the focus ring, the selected row. |
| `cls: { agent, subagent, tool, resource, mcp }` | A class's colour: its shapes, its floor, its calls. |
| `provider: { claude, codex, grok, antigravity, gemini }` (optional) | With it, an agent and its subagents take their provider's colour and the legend lists the five. Without it they take `cls.agent` and `cls.subagent`. |
| `floor: { agent, mcp, tool, resource }` (optional) | Another colour for a floor than its class's. |
| `state: { needs, failed, working, unclear, idle, done }` | The colour of each state's mark. A mark is all a state ever colours. |
| `clash` | The arc between two sessions that wrote one file. |
| `outline` (optional) | One colour for every shape's edges, apart from the fill. Skyline: dark ink round solid blocks. Absent: the edges have the class's colour. |
| `fill` | 0 to 1: how solid a shape is filled in its colour. 0.1 is a wireframe; 0.85 and more is a solid shape. |
| `solid` | 0 to 1: how much of what lies behind a shape is hidden, in the background's colour. |
| `floorFill`, `floorLine`, `post` | 0 to 1: a floor's tint, its outline, and the posts that join a column's floors. |
| `captionBack`, `captionHalo` | 0 to 1: a plate behind a caption; a thin outline of the background's colour round its letters. Use one of the two. |
| `ground` (optional) | The scene's background as one still gradient, round or straight, in place of the flat `bg`. See below. |
| `captionNode` (optional) | `true`: the first line of a caption is in its node's colour, where that can be read. See below. |
| `decor` (optional) | 1 to 12 colours that the look's own scenery and backdrop are drawn in (rings, streets, signs, contours), most used first. Read them with `E.decor(pal, i)`: a theme with fewer gives its `accent`, `line`, `muted` and `caption` in their place. Put a colour here only when it is none of the roles above. |

A colour is any CSS colour.

**A ground that is not flat (`ground`).** One gradient fills the scene where the flat `bg` did. Absent, the scene is drawn exactly as before.

```js
ground: { shape: 'round', at: [.5, .75], stops: [[0, '#0b2630'], [.45, '#06111c'], [.95, '#030910']] }
ground: { shape: 'straight', from: [.5, 0], to: [.5, 1], stops: [[0, '#f5f7f1'], [1, '#e5ede4']] }
```

- **`round`** is an ellipse round `at` that reaches the scene's farthest corner, as CSS's `radial-gradient(ellipse at 50% 75%, …)` does. `at` is the middle when absent.
- **`straight`** runs from `from` to `to`, as CSS's `linear-gradient(…)` does. Absent, they are the top and the bottom.
- **A position is a fraction of the scene:** `[0, 0]` is its top left corner, `[1, 1]` its bottom right one.
- **`stops`** are 2 to 6 of `[offset, colour]`, the offsets from 0 to 1 and never falling.
- **Its limits:** it is the one fill that begins a frame, so it costs nothing more and nothing is drawn at rest. It does not move. The stage round the scene and the panels keep `bg` and `panel`. What a shape hides (`solid`), a mark's disc and a caption's halo keep `bg` too, so choose stops near `bg`.
- **A ground that cannot be drawn** (a wrong shape, a colour the browser refuses) leaves the flat `bg`, and the test fails.

**A caption in its node's colour (`captionNode: true`).** The first line of a caption at rest takes its node's colour: its class's, or its provider's where the palette has `provider`.

- **What stays:** the selected and the pointed-at caption keep `ink`; a caption's second line keeps `muted`; the workspace names on the tiles keep `caption`. A state never colours a caption.
- **The floor is a contrast of 4.5 to 1** (WCAG's floor for small text) against `bg` and against every stop of `ground`. A node's colour under the floor is not used: that caption keeps `caption`.
- **Write `bg`, the ground's stops and the class and provider colours as `#rgb`, `#rrggbb` or `rgb(r, g, b)`.** The engine works the contrast out from the text; a colour written another way keeps `caption`, and the test asks for these forms.
- **The test fails** when a look asks for it and none of its colours reaches the floor: leave the key out then.

## The meshes

`mesh(key)` returns `{ vertices: [[x, y, z], ...], lines: [[i, j], ...] }` for each of eight keys: `agent`, `subagent`, `tool`, `mcp`, `resource.file`, `resource.url`, `resource.context`, `stack` (a pile of folded things). It is given the key and nothing else.

The `tool` mesh is drawn only for a tool whose kind of call is not one of the engine's own (`E.TOOL_KINDS`: read, edit, search, execute, fetch, agent, ask, mcp). Those eight have one shape and one colour each, the same in every look, and a look is never asked for them.

NEXUS and Board set `providerShapes: true`. Their live agents, provider swatches and inspector icons use the engine's faceted solids. Other looks keep their own agent mesh. The engine draws the model name at a minimum of 17 CSS pixels, with effort and task on separate lines. It measures those lines before placing them beside, above or below the node.

- **Build with `E.shapes`:** `box(w, h, d, y)`, `prism(sides, radius, h, y, turn)`, `pyramid(sides, radius, h, y, turn)`, `octahedron(radius, y)`, `icosahedron(radius, y)`, `dodecahedron(radius, y)`, `ring(radius, count, plane, y)` with plane `'xz'`, `'xy'` or `'zy'`, `path(vertices, closed)`, `polygon(vertices)`, `merge(...meshes)`.
- **A mesh stays in its own slot:** it stands on y = 0, is centred on x = 0 and z = 0, reaches at most 31 from the centre (a resource 17, because it grows with use), and is at most 80 tall.
- **Its icon shows it whole.** The legend and the inspector draw each mesh as a small icon. A mesh the usual view holds is drawn in it; a taller one is seen from farther back until all of it fits. So give a mesh the height its original has, up to 80. One exception: a mesh about 42 to 45 tall keeps the usual view and loses its tip, at most 6 % of the icon's size, because that is how the NEXUS mock-up's agent (a look until 0.5.0) was always drawn.
- **A mesh is small:** at most 120 corners and 120 lines. The frame budget is measured with meshes of this size.
- **Filled as drawn (optional `faces`):** a mesh is filled by the hull of its outline. Give it `faces: [[i, j, k, ...], ...]` and those polygons are filled instead, so a flat mark may be a cross or a star. `faces: []` fills nothing (two heavy strokes). `S.polygon(corners)` makes a flat filled shape. A merge that holds any `faces` is filled by the faces alone.

## What else a look may carry (all optional)

| Knob | What it does |
|---|---|
| `captionSize` | The size of a caption in px, 10 (the default) to 20. Every line of a caption and the floors' titles grow with it. |
| `page: { ... }` | The page's lettering and panel style: the keys in the next table. A key that is not there is ignored. |
| `fromPage(read)` | Works out colours from the page. See below. |
| `samples: { name: { '--vscode-…': 'value' } }` | For a look with `fromPage`: sets of the editor's variables to be drawn under. |
| `backdrop(scene)` | A still backdrop behind the floors, or behind a space's scenery. See below. |
| `space` | Where each thing stands, in place of the floors. See "Spaces". |

**`page` keys.** Each is a plain CSS value. Unset, the page is as NEXUS has it.

| Key | Sets | Key | Sets |
|---|---|---|---|
| `ui` | the page's font family | `headFont` | the panels' headings' font family |
| `titleFont` | the font family of "Monitor 3D" | `labelSpacing` | the small headings' letter spacing |
| `titleStyle` | `italic` or `normal` | `labelCase` | the small headings: `uppercase` or `none` |
| `titleWeight` | 100 to 900 | `radius` | corners of buttons and boxes (`999px` is a pill) |
| `titleSize` | 10px to 20px | `panelInk` | strong text on a panel |
| `titleSpacing` | its letter spacing | `panelText` | ordinary text on a panel |
| `titleCase` | `uppercase`, `none`, `lowercase` | `panelMuted` | quiet text on a panel |
| `titleColor` | its colour | `panelLine` | borders on a panel |
| `titleShadow` | a text shadow, for a glow | `panelAccent` | pressed and focused on a panel |
| `labelFont` | the small spaced headings' font family; absent, they have `headFont`'s | | |

- **Fonts are the system's.** Name a family list that ends in a generic one. No font file can load: the page's policy allows no network and no font source.
- **Two fonts in the panels.** `headFont` sets the headings ("List", "Inspector", "Legend", the selected node's name). `labelFont` sets the small spaced headings under them ("CLASSES", "STATES", "CALLS"), so a look may have serif headings over small monospace labels. `labelSpacing` and `labelCase` belong to the same small headings.
- **The panel colours are for a look whose panels and stage differ** (dark panels beside a light stage). Without them a panel uses `ink`, `caption`, `muted`, `line` and `accent`. With them, the legend's and the inspector's swatches stand on the stage's colour, so your class and state colours need only work on `bg`.

**The scene keeps its size.** Use the fonts your original used; the rule below is all a font has to keep.

- **The scene has exactly the same size in every look, at every size.** Since 0.6.1 there is no status line under it.
- **The top bar and the workspace chips keep their height at every size.** A title above about 20px runs into the line under it.
- **When the test fails on size, its message names the look and the row:** the top bar or the workspace chips.

**`fromPage(read)`.** Called each time the look is applied, and again when the editor's theme changes, also after the owner chose the look. `read(name, fallback)` gives a CSS variable of the page, or the fall-back when it is absent. Write into `this.palette` (and `this.page`, `this.theme`):

```js
fromPage(read) { this.palette.bg = read('--vscode-editor-background', '#1e1e1e'); }
```

- The palette in the file must be complete without it: those are the fixed fall-backs, used in the tests and wherever the editor's variables are absent.
- Read only variables the page does not set itself (`--vscode-…`).

**`backdrop(scene)`.** Returns a list of items in the scene's own coordinates (x to the right, y up, z away). It is asked once for a set of floors and kept; a frame only projects it. Each item is drawn as one path:

| Item | Draws |
|---|---|
| `{ lines: [[[x, y, z], [x, y, z], ...], ...], color, alpha, width, dash }` | polylines; a segment is a line of two points |
| `{ dots: [[x, y, z], ...], color, alpha, size }` | discs of `size` px (0.4 to 6) |
| `{ text: 'short', at: [x, y, z], color, alpha, size, align }` | one line in the look's font, 6 to 48 px |

- **`scene` holds only where the floors are:** `bounds: { min, max }`, the box round every floor; `floors: { agent, mcp, tool, resource }`, each floor's height; `columns: [{ dock, col, x, z, half, tiles: { floor: [4 corners] } }]`, one for each column shown (`col` is the column's index, -1 for the dock) (lift shafts stand there); `cell`, `pitch`, `rowPitch`.
- **Helpers:** `E.strokes.ring(center, radius, segments, tiltX, tiltZ)` gives one closed polyline; `E.strokes.grid(x0, z0, x1, z1, y, step)` gives a list of them; `E.seeded(seed)` gives a fixed sequence from 0 to 1, for stars.
- **Limits, for all items together:** 1,500 segments, 500 dots, 40 texts, 12 paths (items of lines or dots). What is over a limit is not drawn, and the test fails.
- **Still:** no clock, no `Math.random` (the test makes both throw), nothing that depends on a node or a state. Asked twice, it must give the same items.
- **In a look with a space,** `scene` is `{ bounds, anchors }`: the space's box and the points it names. The test still hands every backdrop the floors' scene, so such a backdrop reads `scene.bounds`, treats `scene.anchors` as optional (fall back on the middle of `bounds`), reads nothing else, and stays inside the limits on both scenes. Strands that run to nodes are not a backdrop: they are the space's scenery.

## Spaces

**What a space is:** `look.space`, in the look's own file. It says where each node stands and which way up, what is drawn under and between the nodes, the box to frame, how a call's line runs, what selecting lights, and what Isolate and Separate show. A look without one is drawn on the floors, exactly as before.
**What you change:** your look file and its picture, as for any look. `media/look-synapse.js` is a complete example.
**What it may not do:** read a clock, use `Math.random`, keep anything between two asks, or write to the model.

```js
look.space = {
  id: 'nerve',                 // required: lower case, digits and hyphens, at most 32 characters, never 'floors'
  layout(input) { return { places, /* and the optional members below */ }; },   // required
  words: { isolate: { label, title }, separate: { label, title }, help },      // optional: the page's words
  camera: { start: { yaw, pitch } /* and the camera's words */ },              // optional: plain data
  walk: 'swap'                 // optional: exchange the two pairs of arrow keys
};
```

Two looks whose spaces have the same `id` share a space: switching between them moves nothing.

### When it is asked

`layout(input)` is asked only when one of these changes: the model (its object or its `rev`), the look, the selection, Isolate, Separate. Turning, zooming, panning, pointing, resizing and a frame on the same data ask nothing: the engine keeps the answer as world points and each frame only projects them. Aim at 2 ms for an ask at 333 standing nodes; `view.spaceInfo.ms` records the last one.

### What `layout` is handed

`input` is frozen and new for every ask.

| Member | What it is |
|---|---|
| `model` | The live model, read only. See "What a space may read". |
| `selected` | `''` or the selected node's id. |
| `isolated` | The isolated session's column index, or `null`. |
| `separated` | `true` while Separate is on. |
| `palette` | The look's palette. |
| `heightOf(id)` | How tall that node's mesh stands: the mesh's height times its size (a resource grows to 1.8 times with use). 0 for an unknown id. |

### What `layout` returns

| Member | What it says | When absent |
|---|---|---|
| `places` (required) | A `Map` from node id to a place: where each standing node is. | The layout is refused. |
| `box` | `{ min: [x, y, z], max: [x, y, z] }`: what the starting view, R, F, Frame all, Separate and Isolate frame. Under Isolate it is the box of what Isolate frames. It may be smaller than what is shown. | The box round every placed node's corners. With nothing placed, `E.EMPTY_BOX`. |
| `fit` | 1 to 512 points that are fitted into the canvas in place of the box's eight corners. For a round or tilted arrangement, whose box has corners in empty air. `box` stays what the view aims at and what the backdrop is told. | The box's corners. |
| `scenery` | A list of items drawn under and between the nodes, after the backdrop and before the calls, in the order given. See "Scenery". | Nothing. |
| `anchors` | Up to 16 named points, `{ name: [x, y, z] }`, handed to `backdrop(scene)` as `scene.anchors`. | `{}` |
| `route(item, a, b)` | How one call's line or one clash's arc runs. See "Routes". | Every line is drawn as on the floors. |
| `lit` | Ids of nodes drawn lit: twice the fill, edges half as wide again. What selecting lights. At most 200. A brightness, never a colour or a shape, so it never says a state. | None. |
| `near` | Ids whose resting captions are read first. | The placed nodes of the selected node's column, unless that is the dock. |
| `center` | The point the view turns round under `select: 'pivot'` with nothing selected, looks at under `'face'` and `'behind'`, and leans from under wheel `'lean'`. | The box's middle. |
| `axis` | `{ origin, dir, min, max, step, stops, distance }`: the line the view moves along. See "The camera's words". | None: `fly` and `step` zoom, `slide` does nothing. |
| `view` | `{ target, distance, yaw, pitch }`, each optional: a set pose that the starting view, R, F, Frame all, Separate and Isolate take before they fit. A `distance` is set and not searched. | The space's `camera.start`, the box's middle, a fitted distance. |
| `focus` | `{ target, distance, yaw, pitch }`, each optional: the pose the owner's own selection takes the view to under `select: 'focus'`. Work it out from `input.selected`. | Selecting moves nothing. |
| `lean` | A reach in world units, 0 or more: how far the target goes toward the viewer under wheel `'lean'`. | 0. |

**A place** is `{ at, up, forward, face, side }`:

| Member | What it says |
|---|---|
| `at` (required) | `[x, y, z]`, each within 100,000: where the mesh's foot (its y = 0) stands. For `face: true`, where the mark's middle is. |
| `up` | Which way the mesh's +y runs: on a wall toward the viewer, on a tunnel's wall toward its axis, inside a dome toward its centre. Not zero. |
| `forward` | Which way the mesh's +z runs. It is made square to `up`. Absent: world +Z. The mesh's +x is `cross(up, forward)`: always a turn, never a mirror. |
| `face` | `true`: a flat mark drawn in x and y faces the viewer in every frame. `'lie'`: a mesh drawn flat in x and z (a sheet on a floor) faces the viewer, its foot at `at`. It excludes `up` and `forward`. |
| `side` | Where the caption tries first: -1 left, 0 below, 1 right. Absent: an agent below, any other node by its slot. |

With no `up`, `forward` or `face`, a node stands upright by the floors' own arithmetic. World Y is up and +Z is away from the floors' starting camera.

**Which nodes need a place.** With `isolated === null`: every standing node (`folded` false). With `isolated` set: at least every standing node of that column and of the dock (`col === -1`), because Isolate is one session with the shared MCP servers. It may place more. A standing node with no place is not drawn, picked or captioned. Walk `model.nodes`, not `model.sessions`: a column whose session has gone can still hold a pile.

### Scenery

Each item is drawn as one path. All five kinds:

| Item | Draws |
|---|---|
| `{ lines: [[p, p, ...], ...], color, alpha, width, dash }` | Polylines, one stroke. `width` 0.25 to 6, `alpha` 0 to 1 (default 0.5), `dash` up to 6 numbers. |
| `{ fill: [[p, p, p, ...], ...], color, alpha }` | Closed polygons of 3 to 24 corners, one fill. `alpha` at most 0.35 (default 0.08). A polygon with a corner behind the camera is left out. |
| `{ dots: [p, ...], color, alpha, size }` | Discs of `size` px (0.4 to 6). |
| `{ text: 'short', at: p, color, alpha, size, align }` | One line of at most 48 characters, drawn where it falls. |
| `{ label: 'name', at: p, end: p, kind, color }` | Placed as the floors' titles are: left-aligned under `at`, and left out where it meets a page overlay or an earlier label. Captions keep clear of it. `kind: 'name'` (default) passes through the look's `caption` and has the captions' colour; `'title'` is drawn as written, 9 px, in `color`. With `end`, it is cut to the room between the two points. |

- **Limits, for all of a layout's scenery:** `E.SCENERY`: 3,000 segments, 1,600 corners, 600 dots, 40 texts, 48 labels, and 40 paths (items of lines, fill or dots). What is over a limit is not drawn and is counted in `view.spaceInfo.over`, as is a point that is not three finite numbers. The test refuses both.
- **Words wait for the zoom.** A `text` or a `label` is drawn only where the scale at its point reaches `E.ZOOMED.title` (0.8 px a unit), as an agent's title is: zoomed out, the scene says only each session's model and effort. Node captions follow `E.ZOOMED` too (`media/engine.js` says which line comes at which scale, at `ZOOMED`).
- **It follows the data.** Scenery is rebuilt with every ask, so a strand may run to a real node, and a row may be lit by the selection.
- **Never the background:** no full-width rectangle and no gradient. The test allows one fill of the whole scene, the look's ground.
- **A colour comes from the palette handed in** (`input.palette`): one of its roles, or `E.decor(input.palette, i)`. Absent, `palette.line`. Never a colour written in the file, which no theme could change, and never a state's colour for scenery, which in another theme would say a state. A backdrop does the same with `this.palette`, so it is a method, not an arrow function.

### Routes

`route(item, a, b)` returns the world points of one line, or `null` for the default (the floors' straight line, the arch of an MCP call, the arc of a clash).

- **`item`** is a model link (`{ id, kind: 'tool' | 'mcp' | 'touch', from, to, op, port, ... }`) or a clash (`{ id, kind: 'clash', a, b }`).
- **`a` and `b`** are the two ends as they stand: `{ id, node, at, up, middle, top, port }`. `id` is the visible id, so a folded end is its pile: look places up by `a.id` and `b.id`, never by `item.from`. `port` is the outer tip of the server's port for an MCP call, else `null`.
- **It returns** 2 to 64 points, or `{ points, weight }` with `weight` 1 to 3 for a heavier line. The engine keeps the line's colour, dash and width, the arrowhead of a write, the failed and unclear marks at its middle, and the pulse along it.
- **It is asked once for each line** of a kept layout, when the line is first drawn. It is a closure: it may read what `layout` worked out, and nothing else.
- **A route that throws or returns nonsense** draws the default line and is counted in `view.spaceInfo.routeErrors`, which the test refuses.

### Words

Plain data. Reading them asks nothing.

- **`words.isolate` and `words.separate`** are `{ label, title }`: the button's name (1 to 18 characters) and its title (up to 90). **`words.help`** is the scene's help text, up to 600. What the two buttons do is said by `layout`, through `input.isolated` and `input.separated`. Isolate stays one session by its column, and Separate stays a two-state switch.
- **Where they go:** the page writes them on the Isolate and Separate buttons (their text is their accessible name) and into the scene's help, when the look is applied. A look without a space, a space without words, and a space that was refused have the floors' words: "Isolate", "Separate floors" and the page's own help.
- **Write the help for your space:** which keys walk where and what F and R do. The page adds the shared mouse controls to this screen-reader help.
- **`walk: 'swap'`** (a member of the space, beside `words`): for a space whose sessions lie one above another. Up and Down then walk across the sessions, and Left and Right through one session's classes. The keys still walk by address; say in `help` which keys do what.

### The camera's words

Left-drag rotates, the mouse wheel zooms toward the pointer, and right-drag or Shift-drag pans in the screen plane in every look.

`space.camera` defines the starting view, keyboard and touch navigation, and selection behavior. A space that gives none uses the floors' camera defaults. `E.wordsOf(space)` gives every word over its default.

| Word | What it says | Default |
|---|---|---|
| `start: { yaw, pitch }` | The starting view's turn and tilt, the pitch from -PI/2 to PI/2. Taken at start, on R, and when the look is switched to. `layout.view` may replace either. | The floors': -0.42, 0.36 |
| `turn` | How far the view turns: `'free'`, `'locked'`, `'quarter'` (quarter turns only), or a range `[from, to]` in radians. | `'free'` |
| `tilt` | How far it tilts: a range `[from, to]`, `'locked'`, or `'free'` (no "up": over the top, and a sideways turn then goes the other way so the picture follows the hand). | `[-0.1, 1.5]` |
| `drag` | What a touch or pen drag does. | `'turn'` |
| `altDrag` | What a touch or pen drag with Shift held does. | `'pan'` |
| `wheel` | The camera action for +, = and -. The mouse wheel and trackpad pinch zoom regardless of this setting. | `'zoom'` |
| `zoom: [near, far]` | The distance range for keyboard and touch zoom, focusing, and fitting. `[0, 0]` places the eye inside the scene. | `[260, 14000]` |
| `lens: [narrow, wide]` | With `'widen'`, this range limits the lens used to zoom from inside the scene. | `[0.25, 4]` |
| `flat: true` | No perspective: far things are not smaller, and nothing is cut for being near. Needs `zoom[0]` of 1 or more. | `false` |
| `select` | What the owner's own selection does to the view: one of the select words below. | `'none'` |

**Drag words.** (dx, dy) is the drag in pixels.

| Word | A drag |
|---|---|
| `'turn'` | turns and tilts round what the view looks at: yaw + dx x 0.006, pitch + dy x 0.005, inside `turn` and `tilt`. |
| `'roll'` | turns only, by the sideways part. A space that rolls stands its axis on world Y and looks down it (`start.pitch: Math.PI / 2`, `tilt: 'locked'`). |
| `'look'` | looks round: the eye stays, the direction of view turns, and what is under the pointer stays under it at every lens. |
| `'pan'` | moves the view across the screen, as the floors' Shift-drag does. |
| `'ground'` | moves the view over the ground: the land follows the hand and the target keeps its height. For a view from above. |
| `'slide'` | slides the target along `layout.axis`, inside its ends, by the part of the drag that runs along the axis on screen. Where the axis lies across the screen, the up-and-down part tilts inside `tilt`. |
| `'none'` | does nothing, and draws no frame. |

**Zoom key actions.** + and = move one step in, and - moves one step out.

| Word | The zoom keys |
|---|---|
| `'zoom'` | changes the distance, inside `zoom`. |
| `'fly'` | moves the target one `axis.step` along `layout.axis`, inside its ends. The eye goes with it at the same distance. |
| `'scroll'` | moves the view 60 px up or down the screen, or over the ground when `drag` is `'ground'`. |
| `'step'` | moves the target to the next or the previous of `axis.stops` (one storey at a time), or by `axis.step` when there are no stops. With `axis.distance`, landing on a stop sets that distance, and a step past the highest stop frames the whole space as F does. |
| `'lean'` | zooms, and carries the target toward the viewer as it comes nearer: by `layout.lean` when the distance reaches `zoom[0]`, and not at all at the fitted distance. |
| `'widen'` | adjusts the field of view through the camera's `lens` at a fixed distance. Fitting, the mouse wheel and pinch zoom use the lens too. |

**Select words.** They act only on a selection the owner makes: in the scene, by keys, or in the list. A selection that comes from data never moves the view. Each move is one frame.

| Word | When the owner selects a node |
|---|---|
| `'none'` | nothing moves. |
| `'pivot'` | the view looks at it, and so turns round it; turn, tilt and distance are kept. With nothing selected, at `layout.center`. |
| `'face'` | the scene turns so that the node is on the viewer's side of `layout.center`. |
| `'behind'` | for an agent: the eye stands behind it, looking past it at `layout.center`. |
| `'aim'` | the eye stays where it is and the view re-aims at the node, which it then turns round. With nothing selected, at `layout.center`. |
| `'focus'` | the view takes `layout.focus`: the fields it gives, inside `turn`, `tilt` and `zoom`; the others stay. |

**The axis.** `layout.axis` is `{ origin, dir, min, max, step, stops, distance }`. The target's distance along `dir` from `origin` is kept from `min` to `max`. `step` is above 0. `stops` (optional) are distances inside the ends; `distance` (optional) is what a stop sets. It comes from `layout`, so it may change with Separate and Isolate.

**The keys follow the same words.**

- **Shift+Left and Shift+Right:** a quarter turn under `turn: 'quarter'`. Else by `drag`: `'turn'` and `'roll'` turn by 0.1; `'look'` turns the head 60 px; `'pan'`, `'ground'` and `'slide'` move the view the way the arrow points, by one `axis.step` where the layout gives an axis that lies across the screen, else by 40 px.
- **Shift+Up and Shift+Down:** `'turn'` and `'slide'` tilt by 0.08; `'look'` looks up or down 40 px; `'pan'` and `'ground'` move the view 40 px (one `axis.step` where the axis stands upright on screen); `'roll'` and `'none'` do nothing.
- **F** frames the space's box (`layout.fit` when given) and takes `layout.view`. **R** goes to the starting view. Isolate saves the whole camera and Escape gives it back.

**Rules a camera keeps.**

- **Data never moves it.** New data may be framed in only while the view still stands exactly where the page last framed it.
- **No frame at rest.** Every move is one frame, counted in the input's own distance (a quarter turn, a stop), never in time.
- **Moving it asks nothing.** The words and the last answer of `layout` are read; `layout` is asked again only for a selection, Isolate, Separate or new data.
- **Every node on screen at the start.** The test draws the starting view at 1280 x 720 and refuses a node that is off screen or behind the eye.

### On a change of space

When a look is chosen whose space differs from the one shown (by the owner or by the host), Isolate is released, Separate is switched off, and the camera goes to the new space's starting view. Not at start, not on a theme refresh, and not between two looks of one space.

### What a space may read

- **From the model:** `model.nodes`, `model.sessions` (and a session's `calls`), `model.columns`, `model.cells` (a cell's `slots` and `folded`), `model.links`, `model.arcs`, `model.rev`, `model.visibleId(id)`. `model.now` may be read, and can go backwards.
- **Of a node:** `id`, `cls`, `col`, `floor`, `slot`, `folded`, `kind`, `status`, `first`, `last`, `calls`, `touches`, `open` (how many calls are open on it now; for a pile, on what is folded into it); of an agent `space`, `ws` and `wait.since`; of a server `usedBy`.
- **Never:** `model.cell()` or `model.foldedIn()`, which create a cell; `takeChanges()` or `takeClosed()`; a write to anything.
- **A node's address (`col`, `floor`, `slot`) is its identity.** A space turns an address into a place; it never changes one.

### Helpers

- `E.groups(model)` gives `{ sessions: [{ col, key, kind, ws, space, agent, subagents, tools, resources, stacks, all }], servers }`: the standing nodes by session in column order, and the dock's.
- `E.spaceKit.box(points, pad)`, `.circle(center, radius, segments, up)`, `.archAlong(a, b, lift, up, steps)`, `.elbow(a, b, order)`: the box round points, a closed ring, an arch lifted along any direction, a right-angled route.
- `E.basis(up, forward)` gives a place's three directions. `E.strokes` and `E.seeded` work here as in a backdrop.
- `E.askSpace(look, model, { selected, isolated, separated })` asks a space outside a page and returns `{ S, error }`. `E.spaceId(look)` is its space's id, or `'floors'`.
- `E.wordsOf(space)` gives the camera's words over their defaults. `E.projectSpace(point, camera, width, height, flat)` is where a point falls on the canvas in a space's view (its lens, and no perspective when `flat`).
- `media/look-event-horizon.js` shows how a look sets its starting view and selection behavior for a tunnel.

### The rules of a space

- **A place is pure.** It comes from the model and from the owner's own input (the selection, Isolate, Separate). Asked twice, a space gives the same answer; the test makes the clock and `Math.random` throw.
- **Nothing at rest.** No frame, no timer. A node that changes place on an event does so in one frame.
- **An arrival moves no one.** Place a session by its column into 12 fixed sites, and the servers into their own, so that a session that starts or leaves moves nothing else.
- **No two nodes on one spot.** A mesh reaches 31 from its centre, and a grown resource 17 x 1.8. Keep two places 64 apart where their meshes could face each other. Up to 333 nodes can stand (12 sessions of 27, and 9 in the dock).
- **Everything shown is seen.** In the starting view at 1280 x 720 every standing node is in front of the camera and on screen. A node with one corner behind the camera is not drawn at all.
- **It shows what NEXUS shows:** every standing node, every open call, every clash.

### A space that fails

A space is refused as a whole, never node by node, when: `layout` throws or returns no object; `places` is not a `Map`; a node that needs a place has none; a place's `at`, `up`, `forward`, `face` or `side` is wrong; `box`, `fit`, `center`, `axis`, `view`, `near`, `lit`, `anchors` or `route` is not as the tables say. The look is then drawn on the floors, and `view.spaceInfo.error` says `'<space id>: <reason>'`; `view.spaceInfo.id` is then `'floors'`. It is not asked again until something changes, so a broken space costs nothing in a frame.

## Themes

A theme is a set of colours that any look can wear: `media/themes.js`. The page has two switchers, Look and Theme.

- **Where themes come from.** Each look's palette is one, named by `look.themeName`. `OWN` in themes.js holds the shipped theme no look wears first (Glasshouse). The owner's setting `wyardenMonitor.themes` changes a shipped theme or adds one (`withOwn`).
- **What a theme sets:** the palette's colour keys (`COLOURS`: `bg` to `decor`, with `provider`, `ground`, `outline` and `captionNode`), light or dark, and the page's colour variables (`PAGE_COLOURS`: `titleColor`, `titleShadow`, the five `panel…`). Everything else stays the look's: its shapes, space, fonts, line width, `fill`, `solid` and the other numbers. A look's glow shows on a dark theme only.
- **A look's three.** `look.themes` names two themes beside the look's own; the theme list shows the three first, under "For <look>". Until the owner picks a theme for a look, it wears the first of its three that matches the editor's light or dark (a theme that reads the editor's colours matches both), else the first. The owner's pick is kept for that look alone.
- **The owner's own colours.** "Edit colours" under the gear (and "Edit colours…" in the theme list, which opens the same) shows a picker for each main colour of the current theme: the page's seven, and each class's, provider's and state's. A colour is drawn while it is being chosen, on the page only; once chosen, the host lays it over the owner's entry for that theme in the user setting, and "Reset colours…" takes that entry away after asking. "Open settings file…" asks the host to copy the current theme's colours into the user setting (only when it has none for that theme yet) and opens settings.json there. A shipped theme's id changes that theme (marked "edited"); a new id makes a theme from `base`. Anything that is not a valid colour of a known key is left out and named under the list. The manifest declares the setting with `scope: "application"`, so a workspace's settings cannot set it.
- **A new shipped theme:** a look's palette is one already. For one that no look wears first, add it to `OWN` and to `ORDER`, and keep its colours `#rgb`, `#rrggbb` or `#rrggbbaa` (the settings file offers a colour picker for those).
- **A theme that dresses the page.** A theme may name `chrome`; Elbow Room does (`chrome: 'elbows'`). A look names its own theme's dress in `look.chrome`, as the Elbow Room look does; a theme in `OWN` names it there. The page then sets `data-chrome` on `<html>`, and `media/chrome-<name>.css` restyles the bar, the chips row and the side panel. The scene stays the look's. `CHROMES` in themes.js lists the names, and an owner's theme made from such a theme keeps its dress. Such a stylesheet keeps three rules:
  - The rows keep their heights at every width, so the scene keeps its size.
  - Every selector starts with `:where([data-chrome="<name>"])`, so a rule weighs what the same rule in style.css weighs.
  - It moves by itself only while Motion is on (`data-motion="on"` on `<html>`), apart from one short power-up when it is put on. Nothing moves when the system asks for reduced motion.

  The theme's `decor` colours reach the stylesheet as `--decor-0` to `--decor-7`, so the owner's colours change the frame too.
- **The test holds every look in every theme to the look rules** (it is complete, and keeps what it claims), and fails a colour drawn that the theme does not hold. In its own theme a look must draw exactly what it drew before.

## What a look claims

`claims` tells the test which of the monitor's two rules your look keeps. A faithful original may keep neither.

- `claims: { classes: true }`: five silhouettes and five colours, one for each class (agent, subagent, tool, MCP server, resource).
- `claims: { providers: true }`: one hue for each provider. Set it exactly when the palette has `provider`.

## The rules, for every look

- **A state is a mark beside the shape and a word in the caption, never a colour or a shape.** One exception: a failed tool or MCP server has its cross in its middle, not beside it. A look is never told a state: `mesh` gets a key, `backdrop` gets the floors or the space's box, and the engine picks the colour from the class. A space can read a node's state in the model; it may use it for a place (a lane, a queue), never for a colour or a shape.
- **A look says where things stand only through its space** ("Spaces"). A look without one stands on the floors. A place comes from a node's address and the owner's own input, never from a clock or from chance.
- **Nothing moves by itself.** No timer, no animation, no frame asked for. The test waits 3 seconds after your look is shown and requires 0 frames.
- **No control.** The switcher is the only control that knows about looks. A space carries the names of Isolate and Separate and the camera's words as plain data; it adds no button, and nothing of it runs by itself.
- **No package, no font file, no image, no network.**
- **Where an original colours things by state** (Skyline, Control Room), give those colours to the classes.

## Check it

Run it from the repository's top folder. It needs Edge or Chrome; the browser is headless with a temporary profile.

```
node --test ui-concepts/monitor-3d-live/test/looks.test.js
```

- **The test** checks every built look: it is complete; in every theme it is complete and draws only that theme's colours, and in its own it draws what it always drew; it keeps what it claims; it shows every node, open call and clash that NEXUS shows; its space is pure, inside its limits and really the one it was drawn in; in its starting view every node is on screen, also just after it was switched to; no two nodes stand on one spot, and Isolate shows its session and the servers; its backdrop is still and inside the limits; its background is one fill and its ground can be drawn; a caption has its node's colour only where it reaches the floor; a real click on its button shows it with 0 frames at rest and no script error; its picture differs from every other look's; it keeps to the size rule; a frame at about 200 nodes is inside the budget. It leaves a picture of the page in `ui-concepts/monitor-3d-live/.scratch/looks/<id>.png`, which git ignores.
- **The whole suite** is `node --test "ui-concepts/monitor-3d-live/test/*.test.js"`.
- **To see it yourself,** run the test and open your look's picture in `.scratch/looks/`.
