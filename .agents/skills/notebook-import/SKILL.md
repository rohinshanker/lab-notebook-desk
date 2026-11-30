---
name: notebook-import
description: Configure a member's Notebook Desk, add selected local files, import or refresh accessible Benchling records, and verify reader links.
---

# Populate the member's desk

Work from the checkout. Ask which local files, Benchling project and records the member wants. Use their project folder's stable `lib_` ID from the project link or saved folder ancestry. A record's immediate parent may be a subfolder. Confirm the project root before configuring it.

1. If `desk.json` is absent, run `python3 desk.py setup --project "Member's project"`. Append `--project-id lib_…` for Benchling. If the desk already has data, check its project identity before changing anything. Use a separate workspace for a different project.
2. For ordinary local files, copy the selected files into `files/`, retaining the requested subfolders. Use normal, visible files. If a destination differs, ask whether to keep both or replace it. Explorer lists this shelf on demand. PDF and other ordinary exports belong on the shelf.
3. Keep any newly downloaded JSON in the ignored `.private/` directory (create it if needed), or read an existing export from its original location. For example, run `python3 desk.py import .private/record.json`. Set the original Benchling project ID first, including for offline imports. The supported JSON is **one full web record** containing its stable ID, name, folder ancestry and native body (`entryDays` for a note, `steps` for a protocol). A metadata listing or arbitrary JSON export has a different shape.
4. For a live record, use the **benchling-sign-in** skill to open the member's chosen URL on the correct tenant. Then run `python3 desk.py pull "https://TENANT.benchling.com/.../etr_ID-title/edit"` from the same checkout. Use the actual URL from the user's selection. Loop over an explicit selection when handling several records. All reads use the session's normal access. If the web application's record format changes, report the affected IDs and use a compatible saved copy or a user-exported file. Avoid treating a failed read as an empty record.
5. The importer checks the record ID, archive status, project ancestry and reader layout. An identical import returns **unchanged**. When refreshing a previously saved record the member selected, use `--replace` to accept a changed copy. The status reports the ID and reader URL. Re-read the local result with `python3 desk.py read RECORD_ID`, or use `python3 desk.py find "title"`. Keep private contents in the member's local session.
6. Run `python3 desk.py serve` and open the returned link. Check the correct folder, document title and one representative section in the browser. Sequence records show metadata and link to the original. Save a useful shortcut by adding its ID to `featured` in `desk.json`. Add a selected protocol ID to `calculator_protocols` to enable editable formula tables. Restart the desk after changing config.

When the member says “my work” without further detail, start by identifying the project with them. Return a short inventory of what actually imported, any failed IDs and clickable local links. Raw web records can contain authors, attachments metadata and other private fields. Keep the originals in the ignored snapshots folder.
