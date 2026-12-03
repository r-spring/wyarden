# Contributing to Wyarden

For a change to the live monitor, work under `ui-concepts/monitor-3d-live/`. Its editor host is in `extension.js`, its local session and collector code is in `lib/`, and its webview code is in `media/`.

Build and check the live monitor from the repository root with a current Node.js LTS. The packer has no npm dependencies.

```sh
node --test "ui-concepts/monitor-3d-live/test/*.test.js"
node ui-concepts/monitor-3d-live/tools/pack.js
```

Use synthetic session events in tests and examples. If you test manually, install the built VSIX in a separate editor profile and use a disposable local workspace. Describe the host, provider, and exact steps in the pull request.

Keep the per-session data filters and loopback-only hub intact. Preserve attribution in adapted files. Discuss bigger runtime or privacy changes in an issue before implementing them. [Issues](https://github.com/r-spring/wyarden/issues) · [Code of conduct](https://github.com/r-spring/wyarden/blob/main/CODE_OF_CONDUCT.md) · [Private security reporting](https://github.com/r-spring/wyarden/security/advisories/new)

## Release a build

1. Prepare the version in `ui-concepts/monitor-3d-live/package.json`, the source-build instructions, and `CHANGELOG.md`. Tag the reviewed source commit with the matching `v<version>` tag.
2. Run the relevant tests and `node ui-concepts/monitor-3d-live/tools/pack.js`. Use the VSIX in `ui-concepts/monitor-3d-live/dist/`. In that directory, write `SHA256SUMS` with `sha256sum wyarden-monitor-3d-<version>.vsix > SHA256SUMS` on Linux. On Windows, use `Get-FileHash` and write the SHA-256 followed by two spaces and the VSIX filename on one line.
3. Attach the VSIX and `SHA256SUMS` to the GitHub release for that tag. Include install steps and the changes available in that version. [Wyarden releases](https://github.com/r-spring/wyarden/releases)
4. Run the **Publish to Open VSX** workflow with the release tag. It downloads the release asset, checks `SHA256SUMS` and uses Open VSX trusted publishing. [Open VSX workflow](https://github.com/r-spring/wyarden/actions/workflows/publish-openvsx.yml)
5. Upload the same VSIX through the VS Code Marketplace publisher page. [Marketplace publisher dashboard](https://marketplace.visualstudio.com/manage) · [Microsoft publishing guide](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)
6. Check the public version on both store listings. Download the available public assets and compare their version and SHA-256 with the intended release. [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=r-spring.wyarden-monitor-3d) · [Open VSX](https://open-vsx.org/extension/r-spring/wyarden-monitor-3d)
