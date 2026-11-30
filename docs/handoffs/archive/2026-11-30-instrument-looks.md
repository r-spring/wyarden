# Handoff: four instrument looks in the extension

**Archived 30 November 2026 by Entomatical: card 75a519 (Ship four instrument looks to main build), started from this handoff, is Done.**

2026-11-30 00:16 MST · written by card 7e96d5 · branch `task/7e96d5` at `289366f` · status: partial

## Goal

Abacus, Apiary, Loom and Switchboard are in the monitor built from current main, and that build is installed, because Robert accepted these four looks on 30 November 2026.

## State

Done and verified:

- The four looks are on `task/7e96d5` at `289366f`: `look-abacus.js`, `look-apiary.js`, `look-loom.js`, `look-switchboard.js`. Commit `4de681f` added them and registered them. Commit `289366f` is the Loom layout only. Evidence: `git show --stat 4de681f` and `git show --stat 289366f`. Working tree clean.
- On 29 November 2026, `node --test ui-concepts/monitor-3d-live/test/looks.test.js` in this worktree reported 243 pass, 0 fail, including the headless browser. That run used the Loom file later committed as `289366f`. Headless shots: `/home/robert/Dev Stuff/wyarden/.entomatical/wt/7e96d5/ui-concepts/monitor-3d-live/.scratch/looks/abacus.png` and the `apiary`, `loom` and `switchboard` shots beside it. The Loom shot's status line showed 15 captions.

Done but unverified:

- The suite was not run again after `289366f` was committed. Re-run it before trusting the commit.

Not started:

- The looks are not on main. Main checkout `/home/robert/Dev Stuff/wyarden` was `56c227e`, extension version 0.5.4, 15 looks, and `git ls-tree` found none of the four files. This branch was 2 commits ahead of the merge base and 15 behind main. Its `package.json` is still 0.4.1.
- No version bump, pack, or install of these looks.

## Next steps

1. Re-check State. In the card worktree run `git rev-parse --short HEAD`, `git status --short`, and `git rev-list --left-right --count HEAD...main`. In `/home/robert/Dev Stuff/wyarden` run `git rev-parse --short HEAD` and `git show HEAD:ui-concepts/monitor-3d-live/package.json`. Done when those match State, or State names the difference.
2. Branch from current main. Copy the four `look-*.js` files from `289366f`. Register them as `4de681f` did, on main's files: `GROUPS` gains `Instruments`; `LIST` gains the four ids after `paper-dark`; `page.html` gains four script tags after `look-paper-dark.js`; `themes.js` `ORDER` puts `abacus`, `apiary` and `switchboard` with the dark themes and `loom` with the light themes; `test/looks.test.js` `IDS` gains the four in that order. Main's `test/page.test.js` expects 23 script tags for 15 looks: add 4 and rewrite the comment from the count you measure. Update the look counts in `docs/wyarden-guide.md` ("the other 14 looks"), `ui-concepts/monitor-3d-live/README.md` ("The 15 looks"), and `CHANGELOG.md` under the new version. Done when the looks test lists 19 ids in one order and none of the four is a stub.
3. Run `node --test ui-concepts/monitor-3d-live/test/looks.test.js` from the repo root, and the page script-tag test. Done when both pass, including the headless half, and each new look draws at least 6 captions.
4. Bump the version. Waits on Q1. Change `package.json` and every place the repo names the current build, in its own command, then commit. Done when the version is above 0.5.4 and those places agree.
5. Pack with `node ui-concepts/monitor-3d-live/tools/pack.js`, in a command separate from the version edit. Install that VSIX with `codium`, and with `code` where that editor is in use. Reload windows after their work is finished. Done when the installed version is the new one and Look lists the four. Publishing waits on Q2.

## Constraints

- Copy the four look files from `289366f` onto a branch from current main. Leave `task/7e96d5` unmerged.
- Take Loom from `289366f`. The Loom file in `4de681f` stacked every slot down one thread.
- Leave `/home/robert/Dev Stuff/wyarden/ui-concepts/three-approaches/` and `/home/robert/Dev Stuff/wyarden/wyarden.code-workspace` as they are.
- Robert, 30 November 2026: ship these four looks as they are.
- Robert, 29 November 2026: a feature bumps the minor version, a small change the patch. Edit the version and pack in separate commands.
- Use `105563502+r-spring@users.noreply.github.com` as author and committer. Check the git lane before a commit. Push only if Q2 says to publish.
- Keep each look's camera. Loom's theme is light, so a dark editor wears another of its themes. Leave that.

## Pointers

- Card worktree: `/home/robert/Dev Stuff/wyarden/.entomatical/wt/7e96d5`, branch `task/7e96d5` at `289366f`.
- Look files: `/home/robert/Dev Stuff/wyarden/.entomatical/wt/7e96d5/ui-concepts/monitor-3d-live/media/look-abacus.js` and `look-apiary.js`, `look-loom.js`, `look-switchboard.js`.
- Registration sample: `git show 4de681f -- ui-concepts/monitor-3d-live/media/looks.js ui-concepts/monitor-3d-live/media/page.html ui-concepts/monitor-3d-live/media/themes.js`.
- Contract: `/home/robert/Dev Stuff/wyarden/.entomatical/wt/7e96d5/ui-concepts/monitor-3d-live/LOOKS.md`. Read the copy on main before editing.
- Check: `node --test ui-concepts/monitor-3d-live/test/looks.test.js`.
- Shots: `/home/robert/Dev Stuff/wyarden/.entomatical/wt/7e96d5/ui-concepts/monitor-3d-live/.scratch/looks/`.

## Open questions

- Q1: Which version number? Suggested: `0.6.0`, a minor bump for a feature.
- Q2: Publish the release? Suggested: install locally and stop.

## History

- The first Loom layout failed the caption check at 1280×720. `289366f` places heddles on three class bands stepped back along the warp, and the suite then passed.
- The shapes are built in the look files. No model file was added.
