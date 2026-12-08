# Draft issue for microsoft/vscode

Not filed yet. Paste the title and the body below into https://github.com/microsoft/vscode/issues/new.

---

**Title:** Restored floating editor window never paints after relaunch: blank frame, GPU surface stuck at a stale size (Windows, multi-monitor)

**Body:**

**Does this issue occur when all extensions are disabled?:** Not tested. The floating window held one extension webview editor (2D canvas only, no WebGL).

- VS Code version: 1.149.1, commit b26542a094470aaf60ce086474e7ff20588b3d0f, x64 (date 2026-12-04)
- OS version: Windows 11 Pro 10.0.26300
- GPUs: NVIDIA GeForce RTX 4080 SUPER (driver 32.0.16.1088) and AMD Radeon integrated graphics (driver 32.0.21030.2001)
- Displays: three, all at 100 % scaling (96 DPI)
  - primary: 2560×1440 at (0, 0)
  - secondary: 2560×1080 at (-2560, 374), to the left of the primary
  - third: 1920×1080 at (314, 1440)

### What happened

A floating editor window, opened with `workbench.action.moveEditorToNewWindow`, was snapped to the left half of the secondary monitor. It held a single webview editor.

VS Code installed an update and relaunched. The main workspace window restored and painted normally. The floating window was restored at its saved bounds but never painted. It showed only the theme's background colour: no title bar, no tabs, no window controls. It was not hung (`IsHungAppWindow` returned false).

### Findings

- **The renderer was working.** The UI Automation tree of the blank window held the full workbench: title bar actions, the editor tab, and the webview document with live, updating content. The Minimize, Maximize and Close caption buttons were in the tree but not drawn on screen.
- **The GPU surface was stuck at the wrong size.** The window's `Intermediate D3D Window` child was 2560×1032, the secondary monitor's whole work area, as if the window were maximized there. The window's client area was 1278×1031. In the main window, the same child matches the client area.
- **No size change woke it up.** The child kept its 2560×1032 size, and the window stayed blank, after each of these:
  - a 1 px resize with `SetWindowPos` and back
  - minimize, then restore
  - maximize, then restore
- `main.log` and the window's `renderer.log` hold nothing about it.
- **A fresh floating window works.** After closing the blank one and opening a new floating window on the same monitor, the new window paints correctly.

Saved state of the floating window, from workspace storage (`memento/workbench.editorParts`):

```json
"bounds": { "x": -2567, "y": 374, "width": 1294, "height": 1039 },
"zoomLevel": 0, "compact": false, "mode": 1, "alwaysOnTop": false
```

### Steps to reproduce

Seen once; not yet reproduced on purpose. These are the likely steps:

1. Open an editor in a floating window. Snap the window to the left half of a secondary monitor that sits to the left of the primary (negative x).
2. Let VS Code install an update and relaunch. It is not yet known whether a plain restart is enough.
3. The floating window comes back blank.

### Workaround

Close the blank window: focus it and press Alt+F4, or click where the invisible Close button would be, at its top right. Then open the editor in a new floating window.
