# Add a figure creator

Figure Creator is the second pinned desk tab. Its home is `/#figures`. Each editor has a stable address such as `/#figures/pcr-cycle`. Switching tabs keeps the active editor open.

1. Put the editor page and its local script in `public/`. Load `theme.css` for the shared controls and `embed.js` in the page head for desk navigation.
2. Add one entry to [the figure tool list](../public/figure-tools.js). Give it a unique lowercase hyphenated `id`, a `title`, a local HTML filename in `page`, an existing icon path in `icon` and a short `description`. The same list supplies the home screen and the desk routes.
3. Link the editor back to `figures.html` with the label **All figure tools**. This works in both the pinned tab and the standalone editor.
4. To download a generated file, pass the page's `document`, a `Blob` and a filename to [downloadBlob](../public/downloads.js). To persist editable drafts, namespace storage with [workspaceStorageKey](../public/workspace-storage.js).

Run `node --test tests/figure-tools.test.mjs` to check the registry. Run `python3 tests/browser_smoke.py` to exercise navigation and the PCR editor's PNG download in the real desk.
