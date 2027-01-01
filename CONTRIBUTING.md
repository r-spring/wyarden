# Contributing to Wyarden

Wyarden is an Entomatica add-on. `addon.js` starts it, `lib/` holds the bus client, the adapter and the session store, `ui/page.html` is the page and `media/` its code. For the architecture map, developer workflows and checks, see [RUNBOOK.md](RUNBOOK.md) (and [docs/MILESTONES.md](docs/MILESTONES.md) for engineering milestones).

Build and check from the repository root with Node.js 22 or later. There are no npm dependencies. For every check in one command (preflight, pinned `tsc`, the tests, and the add-on archive with its SHA-256), run `node tools/check-all.js`, or add `--e2e` to include the headless-browser suites.

```sh
node --test test/*.test.js
node tools/bench.js
node --expose-gc tools/bench-live.js
node tools/pack-addon.js
```

For a live-update comparison, run the same `bench-live.js` script in a fresh process on each revision with the same Node version. Compare the state hashes and event counts first. The page timings cover loading a 500-node scene and applying a 36-record message through the feed and folder layout. They exclude browser painting and transport. The session store processes 32,988 events and keeps 12 sessions active after 288 have expired.

To profile the rendered page, set `WYARDEN_BROWSER` to the Chrome executable and run `node tools/bench-webview.js`, once in each checkout to compare. Each page handles 210 events across eight synthetic sessions and ten transcript updates. Chrome reports renderer task time and sampled JavaScript allocations during the updates; browser memory, retained memory and the GPU are not measured.

Memory figures are in bytes. The store's `retained` (under `hub`) measures additional JavaScript heap after garbage collection. On the page, `allocated` counts cumulative allocations when V8 exposes that counter. The `heapDelta` reading is taken immediately on return and varies with garbage collection. Neither page measurement gives the memory left after collection or total VS Code memory.

The files that `jsconfig.json` lists (`addon.js`, `lib/`, most of `tools/`, and the core `media/` modules, with dev-only typedefs in `types/`) are also type checked, with no build step; each starts with `// @ts-check`. TypeScript is not a dependency: fetch it and Node's types, at the versions the Tests workflow pins, into a folder outside the repository. In PowerShell, set `$types = "$env:TEMP\wyarden-types"` instead of the first line.

```sh
types="${TMPDIR:-/tmp}/wyarden-types"
npm install --no-save --ignore-scripts --prefix "$types" @types/node@22.20.7
npx --yes -p typescript@5.9.3 tsc -p jsconfig.json --typeRoots "$types/node_modules/@types"
```

The **Tests** workflow runs essential Windows and Linux checks (plus pinned `tsc`) on pushes to `main` and pull requests (~15 s), with headless-browser end-to-end suites available on demand via `workflow_dispatch` (`e2e: true`). [Tests workflow](https://github.com/r-spring/wyarden/actions/workflows/test.yml)

Use synthetic session events in tests and examples. If you test by hand, link this checkout into Entomatica (see [RUNBOOK.md](RUNBOOK.md)) and use a disposable local board. Describe the host, provider, and exact steps in the pull request.

Keep the per-session data filters intact and the browser view on the loopback address. Preserve attribution in adapted files. Discuss bigger runtime or privacy changes in an issue before implementing them. Entomatica observes the coding agents, so support for a new one belongs there. Planned milestones and the `1.0` release gates are tracked in [`ROADMAP.md`](ROADMAP.md). [Issues](https://github.com/r-spring/wyarden/issues) · [Code of conduct](https://github.com/r-spring/wyarden/blob/main/CODE_OF_CONDUCT.md) · [Private security reporting](https://github.com/r-spring/wyarden/security/advisories/new)

## Looks and themes

The 17 looks and 21 themes are frozen: add no look or theme until the owner lifts the freeze (decided December 2026; the owner's `1.0` roster decision retired `glasshouse-original`, `battle-neon`, and `abacus` as looks while keeping all 21 colour themes). Every new kind of node, state or mark has to be drawn by every look, and `test/looks.test.js` checks each one, so the looks are the costliest part of a change to the scene. Run `node tools/audit-looks.js` (or with `--json`) for a read-only report of each look's size, feature hooks, mesh complexity and theme pairings; the freeze remains in place.

## Release a build

1. Set the version in `manifest.json` and `package.json`, and give it a `## <version>` section in `CHANGELOG.md`. Run `node tools/check-all.js --e2e`, then link the checkout into Entomatica and look at a live board.
2. Push the version to `main`. The **Release** workflow runs the tests on Linux and Windows, builds `entomatica.wyarden-<version>.zip` with `SHA256SUMS`, signs a GitHub build attestation, verifies it, and creates the release. It stops when the version's tag is already on another commit: choose a new version then. [Release workflow](https://github.com/r-spring/wyarden/actions/workflows/release.yml)
3. If the first run failed before the release was made, run **Release** on `main` by hand.
4. Check the static website copy with `node tools/export-demo.js --check`, and write it with `node tools/export-demo.js --out <dir>` (default `dist/demo`). The site's own deploy scripts are kept outside this repository.
