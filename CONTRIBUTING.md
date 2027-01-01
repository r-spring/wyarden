# Contributing to Wyarden

For a change to the live monitor, work under `ui-concepts/monitor-3d-live/`. Its editor host is in `extension.js`, its local session and collector code is in `lib/`, and its webview code is in `media/`. For the complete architecture map, developer workflows, security checklist, and incident playbook, see [RUNBOOK.md](RUNBOOK.md) (and [docs/MILESTONES.md](docs/MILESTONES.md) for engineering milestones).

Build and check the live monitor from the repository root with a current Node.js LTS. The packer has no npm dependencies. For a single-command CI-parity gate (preflight, pinned `tsc`, essential Windows/Linux unit/integration tests with private temp dir on Windows, and VSIX + SHA-256), run `node ui-concepts/monitor-3d-live/tools/check-all.js` (or add `--e2e` to include headless-browser end-to-end suites).

```sh
node --test "ui-concepts/monitor-3d-live/test/*.test.js"
node ui-concepts/monitor-3d-live/tools/bench.js
node --expose-gc ui-concepts/monitor-3d-live/tools/bench-live.js
node ui-concepts/monitor-3d-live/tools/pack.js
```

For a live-update comparison, run the same `bench-live.js` script in a fresh process on each revision with the same Node version. Compare the state hashes and event counts first. The page timings cover loading a 500-node scene and applying a 36-record message through the feed and folder layout. They exclude browser painting and editor transport. The hub processes 32,988 events and keeps 12 sessions active after 288 have expired.

To profile the rendered webview, set `WYARDEN_BROWSER` to the Chrome executable and run `node ui-concepts/monitor-3d-live/tools/bench-webview.js`. An optional first argument points to a trusted earlier release’s `media` directory for comparison. Each page handles 210 events across eight synthetic sessions and ten transcript updates. Chrome reports renderer task time and sampled JavaScript allocations during the updates. The sample includes objects collected during the run. It excludes retained heap measurements, GPU memory and the VS Code host.

Memory figures are in bytes. The hub's `retained` measures additional JavaScript heap after garbage collection. On the page, `allocated` counts cumulative allocations when V8 exposes that counter. The `heapDelta` reading is taken immediately on return and varies with garbage collection. Neither page measurement gives the memory left after collection or total VS Code memory.

The files that `ui-concepts/monitor-3d-live/jsconfig.json` lists — `49` `.js` files across `extension.js`, `lib/`, `tools/`, and core `media/` modules (plus dev-only typedefs in `types/`) — are also type checked, with no build step; each starts with `// @ts-check`. TypeScript is not a dependency: fetch it and Node's types, at the versions the Tests workflow pins, into a folder outside the repository. In PowerShell, set `$types = "$env:TEMP\wyarden-types"` instead of the first line.

```sh
types="${TMPDIR:-/tmp}/wyarden-types"
npm install --no-save --ignore-scripts --prefix "$types" @types/node@22.20.7
npx --yes -p typescript@5.9.3 tsc -p ui-concepts/monitor-3d-live/jsconfig.json --typeRoots "$types/node_modules/@types"
```

The **Tests** workflow runs essential Windows and Linux checks (plus pinned `tsc`) on pushes to `main` and pull requests (~15 s), with headless-browser end-to-end suites available on demand via `workflow_dispatch` (`e2e: true`). [Tests workflow](https://github.com/r-spring/wyarden/actions/workflows/test.yml)

Use synthetic session events in tests and examples. If you test manually, install the built VSIX in a separate editor profile and use a disposable local workspace. Describe the host, provider, and exact steps in the pull request.

Keep the per-session data filters and loopback-only hub intact. Preserve attribution in adapted files. Discuss bigger runtime or privacy changes in an issue before implementing them. To add a new coding-agent provider, follow [`ui-concepts/monitor-3d-live/PROVIDERS.md`](ui-concepts/monitor-3d-live/PROVIDERS.md). Planned milestones and the `1.0` release gates are tracked in [`ROADMAP.md`](ROADMAP.md). [Issues](https://github.com/r-spring/wyarden/issues) · [Code of conduct](https://github.com/r-spring/wyarden/blob/main/CODE_OF_CONDUCT.md) · [Private security reporting](https://github.com/r-spring/wyarden/security/advisories/new)

## Looks and themes

The 17 looks and 21 themes are frozen: add no look or theme until the owner lifts the freeze (decided December 2026; the owner's `1.0` roster decision retired `glasshouse-original`, `battle-neon`, and `abacus` as looks while keeping all 21 colour themes). Every new kind of node, state or mark has to be drawn by every look, and `test/looks.test.js` checks each one, so the looks are the costliest part of a change to the scene. Run `node ui-concepts/monitor-3d-live/tools/audit-looks.js` (or with `--json`) for a read-only report of each look's size, feature hooks, mesh complexity and theme pairings; the freeze remains in place.

## Release a build

1. Prepare the version in `ui-concepts/monitor-3d-live/package.json`, the source-build instructions, and `CHANGELOG.md` (a `## <version>` section). Run the relevant tests. Install the new VSIX, reload, and run `node ui-concepts/monitor-3d-live/tools/live-check.js --run`: it runs one short task in Claude Code, Codex, Grok Build and Gemini CLI, and each provider with a collector must show **PASS**. Gemini CLI runs hooks only in folders it trusts, so pass an existing trusted folder with `node ui-concepts/monitor-3d-live/tools/live-check.js --run --dir <trusted-folder>` (or `node ui-concepts/monitor-3d-live/tools/live-check.js --run --dir <trusted-folder> gemini`). Start an Antigravity session by hand first.
2. Push the version to `main`. The **Release** workflow runs the tests on Linux and Windows, builds the VSIX and generates a signed GitHub build attestation. It verifies the checksum, repository, workflow, branch and source commit before creating the release. Each store job checks the tag's commit and the downloaded VSIX digest before publishing. See [https://github.com/r-spring/wyarden/actions/workflows/release.yml](https://github.com/r-spring/wyarden/actions/workflows/release.yml).
3. To retry a store upload, run **Release** on `main` with the original tag. The workflow requires the original attestation and skips versions already present in a store. If an older release lacks an attestation, release a new patch version from reviewed source. Edit release notes separately without replacing the assets.
4. The checksum file holds the SHA-256, two spaces and the VSIX filename on one line (`sha256sum wyarden-monitor-3d-<version>.vsix > SHA256SUMS` on Linux, `Get-FileHash` on Windows).
5. Trusted publishing needs, once per store, a trusted publisher for this repository with workflow file `release.yml`: on open-vsx.org under Settings > Trusted Publishers (the account must own the `r-spring` namespace), and on the Marketplace publisher page under Trusted Publishing. [Marketplace publisher dashboard](https://marketplace.visualstudio.com/manage) · [Open VSX trusted publishers](https://open-vsx.org/user-settings/trusted-publishers)
6. Check the public version on both store listings. Download the available public assets and compare their version and SHA-256 with the intended release. [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=r-spring.wyarden-monitor-3d) · [Open VSX](https://open-vsx.org/extension/r-spring/wyarden-monitor-3d)
7. Validate and export the static website copy of the monitor from the released `media/` folder — `node ui-concepts/monitor-3d-live/tools/export-demo.js --check` checks `media/` without writing, and `node ui-concepts/monitor-3d-live/tools/export-demo.js --out <dir>` writes the self-contained static bundle (default `ui-concepts/monitor-3d-live/dist/demo`) — then deploy it so the demo on wyarden.com matches the release. The site's own deploy scripts are kept outside this repository.
