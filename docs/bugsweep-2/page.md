# Bug sweep 2b: the page, engine, navigation, model and themes (version 0.6.2)

Run 14314f, card 38fb0a. Base: `origin/main` at b997b12. Fixes in commit ecd5ff7.

## Findings

| # | Where | Input or state, then the wrong result | Severity | Status |
|---|---|---|---|---|
| A | `ui-concepts/monitor-3d-live/media/page.js:440` (markTwin) | Two agents need you. In the list, click the first "Needs you" row: the agent's row in its column is marked instead, so ArrowDown goes on from that column row and skips the second "Needs you" row. | medium | fixed in ecd5ff7 (the list keeps the key of the row chosen; markTwin marks it while it names the selected node) |
| B | `page.js:841` (Tidy button) | Isolate column 3, after an ended session left column 1. Press Tidy: the model renumbers the columns, but `view.isolated` keeps 3, so the view shows another session or an empty column. | medium | fixed in ecd5ff7 (keepIsolated: Isolate follows its session key, and the camera frames the renumbered column) |
| C | `page.js:216` (F and R keys) | F or R framed the scene without telling the page, so new sessions were no longer framed in. | - | gone: page.js onKey now handles F and R through frameAll, which records the framing (test 16b covers it) |
| D | `page.js:91` (events and drops) | Isolate a session, then the hub drops it (or another session takes its freed column through placeLeftOut). Isolate stays pressed on an empty column, or shows the other session. A snapshot handled it; events and drops did not. | medium | fixed in ecd5ff7 (keepIsolated after each event, drop and snapshot) |
| E | `page.js:206` (arrow keys) | While a column is isolated, ArrowRight on the agent floor, or Up from a dock node with a remembered hidden column, selects a node in a hidden column, which is not drawn. | medium | fixed in ecd5ff7 (N.move is given the model with only the isolated column in use) |
| F | `page.js:864` (save) | Reload the page; before the first snapshot the first frame (reason "size") saves `selected: ''`, `isolated: null`, `savedCamera: null`, `follow: false`. A second reload before the hub answers loses the selection, the isolated column and the follow flag. | low | fixed in ecd5ff7 (until the first snapshot, save keeps what was saved for those four fields) |
| G | `page.js:821` (keepClear) | The caption-free area was measured from the overlays only on resize. | - | gone: keepClear now also runs after every change of the view buttons' words (applyWords) and on a resize of the chips row. See Unconfirmed for a late-loading font. |
| H | `page.js:75` (onSnapshot) | Every snapshot set `state.attention = ''`, so a reconnect (a snapshot of the same scope) announced every agent that was already waiting, in #live. | medium | fixed in ecd5ff7 (the memory is kept across snapshots; a fresh page still announces on its first snapshot) |
| I | `page.js:747` (applyLook) | `press('[data-look]')` also matched `<html data-look>`, so `<html>` got `aria-pressed="true"`. | low | fixed in ecd5ff7 (`button[data-look]`) |
| J | `ui-concepts/monitor-3d-live/media/look-circuit-city.js:132` | Circuit City's "DISTRICT NN" counts the columns drawn, not the column's index: with a gap, or while isolated, column 5 is labelled "DISTRICT 01". | low | not fixed: the file is outside this card's list. Fix there: number by the column (engine's backdropScene would need to pass its index). |
| K | `ui-concepts/monitor-3d-live/test/page.test.js:468` and `:518` | Tests 14 and 15 read `document.querySelector("[data-theme=glasshouse]")`, which matches `<html data-theme=glasshouse>` first. They passed only because of bug I (`<html>` carried `aria-pressed="true"`), so they could not fail on the theme button. After the fix for I they failed. | low | fixed in ecd5ff7 (they read `button[data-theme=glasshouse]`) |

A new page test, 16c in `page.test.js`, covers A, D, B, E, H and I in one run.

## Unconfirmed

- G, residual: the view buttons can change size without a resize or a look change if a look's `--ui` font loads after keepClear measured them. Would confirm: a look whose `page.ui` names a web font, captions drawn under the view buttons until the next resize.
- Isolate across a reload after Tidy: the saved state keeps the isolated column's number, and the hub's snapshot numbers columns as the hub does (Tidy is the page's own). After Tidy then reload, the restored Isolate could name another session's column. Would confirm: isolate, Tidy with a gap before it, reload, compare `Monitor3D.view.isolated` with that session's column.
- engine.js askSpace (`media/engine.js:537`): for nodes past slot 8 or column 11, `base.nodes` drops them but `base.cells` still lists their slot ids. A look's layout that reads `cells.slots` and dereferences an id without a check would throw, and the look would be refused to the floors. No shipped look reads `slots` that way today (the two that read `model.cells` read `folded`). Would confirm: a session with more than 8 tools in each shipped spaced look, `view.spaceInfo.error` empty.

## Checks

`node --test ui-concepts/monitor-3d-live/test/page.test.js` (headless Edge, temporary profile), run three times: the first run's summary was lost to an output filter; the second gave 28 pass, 2 fail (tests 14 and 15, finding K); after the test fix, the third gave 30 pass, 0 fail, 0 skip. Not run: model-snapshot, scene and thinking-page tests (model.js, engine.js and the thinking code were not changed). Test 16c was not run against the old code to show it fails there.

## Files read in full

`ui-concepts/monitor-3d-live/media/engine.js`, `page.js`, `page.html`, `style.css`, `nav.js`, `model.js`, `host-feed.js`, `layout.js`, `looks.js`, `themes.js`.
