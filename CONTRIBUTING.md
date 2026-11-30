# Contributing to Wyarden

For a change to the live monitor, work under `ui-concepts/monitor-3d-live/`. Its editor host is in `extension.js`, its local session and collector code is in `lib/`, and its webview code is in `media/`.

Build and check the live monitor from the repository root with a current Node.js LTS:

```sh
node --test "ui-concepts/monitor-3d-live/test/*.test.js"
node ui-concepts/monitor-3d-live/tools/pack.js
```

Use synthetic session events in tests and examples. If you test manually, install the built VSIX in a separate editor profile and use a disposable local workspace. Describe the host, provider, and exact steps in the pull request.

Keep the per-session data filters and loopback-only hub intact. Preserve attribution in adapted files. Discuss bigger runtime or privacy changes in an issue before implementing them. [Issues](https://github.com/r-spring/wyarden/issues) · [Code of conduct](https://github.com/r-spring/wyarden/blob/main/CODE_OF_CONDUCT.md) · [Private security reporting](https://github.com/r-spring/wyarden/security/advisories/new)

## Release a build

1. Give the build a new version: `version` in `ui-concepts/monitor-3d-live/package.json`, each place that names the current build (`git grep -n "<old version>"`), and an entry in `CHANGELOG.md`. Commit.
2. Run the tests, then `node ui-concepts/monitor-3d-live/tools/pack.js`. Write `SHA256SUMS` beside the VSIX with `sha256sum wyarden-monitor-3d-<version>.vsix > SHA256SUMS`.
3. GitHub: `gh release create v<version> wyarden-monitor-3d-<version>.vsix SHA256SUMS --repo r-spring/wyarden`.
4. Open VSX: `npx ovsx publish wyarden-monitor-3d-<version>.vsix`, with the access token in `OVSX_PAT`.
5. VS Code Marketplace: upload the same VSIX on the publisher's page, [marketplace.visualstudio.com/manage](https://marketplace.visualstudio.com/manage). Microsoft's [publishing guide](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) lists the automated ways.

The same VSIX goes to all three, so a release has one checksum. Keep tokens out of the repository and out of shell history.
