# Bug sweep 2b: the page, engine, navigation, model and themes (version 0.6.2)

Run 14314f, card 38fb0a. Base: `origin/main` at b997b12. Fixes in commits ecd5ff7 and 3be1438.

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
| J | `ui-concepts/monitor-3d-live/media/look-circuit-city.js:132` | Circuit City's "DISTRICT NN" counts the columns drawn, not the column's index: with a gap, or while isolated, column 5 is labelled "DISTRICT 01". | low | fixed in 3be1438, at the owner's word (the file is outside the card's list): engine.js backdropScene passes each column's index (`col`), the look numbers by it, LOOKS.md names the field |
| K | `ui-concepts/monitor-3d-live/test/page.test.js:468` and `:518` | Tests 14 and 15 read `document.querySelector("[data-theme=glasshouse]")`, which matches `<html data-theme=glasshouse>` first. They passed only because of bug I (`<html>` carried `aria-pressed="true"`), so they could not fail on the theme button. After the fix for I they failed. | low | fixed in ecd5ff7 (they read `button[data-theme=glasshouse]`) |
| L | `page.js` restoreView and save | Isolate a session, press Tidy (its column number changes on this page only), reload: the saved column number is read against the hub's numbering, so another session's column (or none) is isolated. | low | fixed in 3be1438 (the saved state keeps the isolated session's key, and restoreView finds its column by it) |
| M | `page.js` keepClear | The view buttons can change width with no resize and no look change (a look's font that loads late); captions could then be drawn under them until the next resize. | low | fixed in 3be1438 (a ResizeObserver on the view buttons) |
| N | `ui-concepts/monitor-3d-live/media/engine.js:537` (askSpace) | For nodes past slot 8 or column 11, the model a space is given drops them from `nodes` but its `cells` still name them, and `model.cell()` there could add a cell to the real model. A layout that reads `cells.slots` and looks an id up without a check throws, and the look falls back to the floors. No shipped look does today. | low | fixed in 3be1438 (the trimmed model gets its own cells, naming only the nodes it keeps) |
| O | `page.js` onKey, `engine.js` keydown | With Caps Lock on, F and R (frame, reset) and W A S D Q E (fly) do nothing: the key is upper case. | low | fixed in 3be1438 (the keys are compared in lower case) |

A new page test, 16c in `page.test.js`, covers A, D, B, E, H and I in one run.

## Unconfirmed

None left: the three doubtful items of the first pass were fixed in round two (L, M, N).

## Checks

`node --test ui-concepts/monitor-3d-live/test/page.test.js` (headless Edge, temporary profile), run three times: the first run's summary was lost to an output filter; the second gave 28 pass, 2 fail (tests 14 and 15, finding K); after the test fix, the third gave 30 pass, 0 fail, 0 skip. Not run: model-snapshot, scene and thinking-page tests (model.js, engine.js and the thinking code were not changed). Test 16c was not run against the old code to show it fails there. Round two (3be1438): page.test.js 30 pass, 0 fail, 0 skip; scene.test.js 13 pass, 0 fail, 0 skip; looks.test.js 243 pass, 0 fail, 0 skip, one run each. Not run for round two: model-snapshot and thinking-page tests. No test covers L, M, N or O directly.

## Files read in full

`ui-concepts/monitor-3d-live/media/engine.js`, `page.js`, `page.html`, `style.css`, `nav.js`, `model.js`, `host-feed.js`, `layout.js`, `looks.js`, `themes.js`.
