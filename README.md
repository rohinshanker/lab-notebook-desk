# Lab Notebook Desk

An agent-ready, local-first desk for your lab notebook. Browse your files, read Benchling notes and protocols in tabs, use saved tables as calculators, and draw thermal cycler programs for export as PNG. The desktop runs on your computer with Python 3.9 or newer.

## Start with an agent

1. Choose **Use this template → Create a new repository** on GitHub. Choose who can see your copy, clone it to your computer, and open that folder in Paseo, Codex, Claude Code or another local coding agent.
2. Give the agent this prompt. Supply a project and a few records you can access, or start with ordinary local files.

   > Set up Notebook Desk for my project. Read AGENTS.md. Ask me for the project link and which files or records to include. Walk me through my own Benchling sign-in if needed. Import the items I select, then open Explorer and give me a link to one document.

3. Complete any sign-in and MFA yourself in the browser window the agent opens. Imported documents, the workspace identity, and the local file shelf are ignored by Git. The agent uses a separate browser profile on your computer.

The agent needs a **local checkout, terminal and browser** for the interactive sign-in. Connecting a hosted agent only to GitHub gives it access to repository code. For offline use, the local file shelf works immediately. Importing saved Benchling JSON also requires the original project’s lib_ ID in the workspace configuration.

## Start from a terminal

```sh
python3 desk.py setup --project "My notebook"
python3 desk.py serve
```

Open [Notebook Desk on this computer](http://127.0.0.1:8874/). **Explorer** and **Figure Creator** are always the first two tabs. Use **+** to open documents. Drag a document tab sideways, or press Shift+← or Shift+→ on it, to rearrange them. When tabs don't fit, ▼ lists the rest. The **+** dialog filters records by type and folder. Open **Workspace files** to browse files you copy into `files/`. To start with Benchling, pass `--project-id lib_YOUR_ID` to **setup**. A local-only workspace can be connected later by setting `project_id` in its ignored `desk.json`.

In Explorer, Workspace files preview in place: CSV and TSV as tables, Jupyter notebooks as plain text, and PNG, JPEG, GIF and WebP images; other files offer a download. **Copy link** copies a link that opens Explorer at the folder shown or selected.

The repository includes skills for **Benchling sign-in**, **notebook import** and **drafting entries from your work**. Agents that read Markdown directly can follow the same instructions. The sign-in helper uses Microsoft's Playwright CLI on macOS or Linux. The reader and file shelf run without Node or a Benchling login. [Sign-in skill](.agents/skills/benchling-sign-in/SKILL.md) · [Import skill](.agents/skills/notebook-import/SKILL.md) · [Curation skill](.agents/skills/notebook-curate/SKILL.md) · [Playwright CLI](https://github.com/microsoft/playwright-cli)

## At the bench

- **Read** preserves section hierarchy, linked records and horizontally scrollable tables. A formula cell shows the result Benchling saved, or `#VALUE!` on a light red cell when Benchling could not compute it; hover the cell to read its formula. An open document lists **Linked Entries** in the sidebar: the records it links to and the saved records that link to it, which `/api/document` reports as `linkedFrom` (the data contract is at the top of [reader.js](public/reader.js)). A link to another record opens in the same tab, and the reader's **Back** returns the tab to the record it showed before, at the place it was left. Below Linked Entries, **Outline** lists the open record's days, sections and headings in order, marks the one being read, and jumps to a section on a click or tap; it collapses like Linked Entries and shows for a record with two or more sections. The search box matches every title and the text of opened records as you type; after a short pause it also asks `/api/search` for every saved record that holds each word and shows each hit's matching lines, and a hit opens at its first match. A server without that route, a refused query or a failed request keeps the quick search; a server error says the search failed. **Save** downloads a standalone HTML reader. For live phone access, use your existing private route to the computer; phone localhost refers to the phone.
- **Calculate** enables temporary inputs on supported formula tables for the protocols you choose in `desk.json`. An offline export includes the calculator.
- **Calculator**, or any highlighted quantity, opens the Unit Calculator. **Convert units** takes a unit family, then a scale on each side, and shows the arithmetic under the result; a pasted `1,000` or `1e-3` reads as a number, and a comma that cannot group thousands is a decimal point, as in `1,5`. A lone group such as `1,234` reads as 1234 when the browser's language writes decimals with a point and as 1.234 when it writes them with a comma; a field with a comma shows how it was read, every formula line shows the inputs as read, and `1.234,5` is refused. Focusing a number field selects its entry, so typing replaces it. Every entry and answer is 0 or has a size from 10⁻¹⁵ to 10¹⁵, and an entry has at most 40 characters; anything else gets a message in words. The arithmetic is exact in decimals, and each shown number is rounded once to 12 significant digits, halves away from zero. **Stock dilution** gives the volume of an N× stock, and of diluent, that makes a total volume at a final strength. **Make solution** gives the final volume for a dry solute, or the volume of solvent or of a second solution to add to an existing sample; it asks for the molecular weight when converting between mass and amount of substance. **Save** files carry all three tabs.
- **Figure Creator → PCR cycle** starts with a blank program. On a phone, enter hold times in whole seconds. Typing `90` displays `1:30`. You can also enter `m:ss` or `h:mm:ss`. Use **Add GOTO** for repeats. A GOTO with 19 extra repeats runs the repeated block 20 times. **Download PNG** saves the complete diagram for insertion into Benchling.
- **Source** opens the original record. The included import workflow reads cloud records and writes local snapshots. The curation skill guides the agent through a specifically requested cloud edit and a saved-state check in the original Benchling editor.

[Add a figure tool](docs/figure-creators.md) · [Workspace commands](WORKSPACE.md) · [File icons and authoring tools](docs/file-icons.md) · [Artwork credits](public/assets/ATTRIBUTION.md)

## Thermal cycler programs

Cycler programs support Move up/down and per-page Undo/Redo (50 edits). Swapping two steps inside a loop keeps the same steps in that loop; across a loop boundary the GOTO's target follows the step it pointed at, and the status line reports every loop whose range changed. Moves that introduce a new validation error are refused. Ctrl/Cmd+Z outside text fields undoes a program edit; Shift+Ctrl/Cmd+Z or Ctrl+Y redoes. Field edits enter history when committed.

The ramp rate accepts 0.1–20 °C/s with one decimal, defaults to 3 °C/s for old programs, and is kept with the draft and saved programs. The time estimate includes every hold-to-hold ramp and loop return, excludes initial heat-up, and stops at a final Forever hold. Nested and overlapping loops remain unsupported.

Export saved downloads all saved programs as versioned JSON. Import accepts up to 100 programs in a file no larger than 1 MiB; a structurally invalid program refuses the whole file. A single confirmation chooses replacement of colliding names or preservation of the saved programs. Import changes saved programs only and cannot be undone. Unfinished saved programs round-trip too; opening one shows its validation problems. Text fields are capped at 128 characters (names at 40). Export refuses, and says why, a collection over the import size or count limits or a saved program with an over-long field, so each downloaded JSON file can be imported.

## Checks

Run `python3 -m unittest discover -s tests` then `node --test tests/*.test.mjs` and `node tools/icons.mjs check` from the checkout. The Python workflow tests use synthetic records and temporary directories. `tests/calculator-reference.json` holds the Unit Calculator's expected text, worked out with Python's `decimal`; after a deliberate change to its wording or rules, regenerate it with `python3 tests/calculator_reference.py`.

Install Node.js, Playwright CLI (`npm install -g @playwright/cli`) and its bundled Chromium (`playwright-cli install-browser chromium`). With these installed, run `python3 tests/browser_smoke.py` for a real browser check of a simulated Benchling import and the reader at four viewport widths, plus desktop and phone-sized figure downloads and the reader's calculator and navigation checks on invented records. Its synthetic tenant is intercepted inside the test browser. The harness opens bundled Chromium by default; set `DESK_TEST_BROWSER=webkit` to select another installed Playwright browser. It does not open the installed Google Chrome.
