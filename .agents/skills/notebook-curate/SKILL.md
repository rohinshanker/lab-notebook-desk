---
name: notebook-curate
description: Turn a member's selected project files, notes and dated evidence into source-linked notebook drafts, and apply a specifically requested Benchling edit through their signed-in editor.
---

# Fill in the notebook from a member's work

Agree on the project, source folders or records, date range and destination. A member may want a local draft, a local index, or an update to a particular cloud entry. Use the notebook-import skill to configure the desk first.

1. Read the selected material. Capture dates, relative file paths or stable record links, and which person actually performed or reported each action. Keep planned tasks, observations and interpretations distinguishable. Ask about a missing result when it affects the entry. Leave unsupported details open.
2. Write a concise Markdown draft in the ignored local file shelf, for example `files/Notebook drafts/2026-01-15-inventory.md`. Use a short title, the observation or outcome, remaining questions, and the source for each substantive statement. Reference large data files by their path or record link. Offer a local index for a multi-entry job.
3. Re-read the draft against its sources and check that Explorer shows it in the intended workspace. Match an existing draft by its path and sources before updating it on a second run.
4. If the member requested a specific cloud write, identify the target project, entry and section in their signed-in Benchling editor. Follow the sign-in skill. Check the existing text and editability before entering the agreed changes. Preserve existing tables, formatting, links and colleague attribution. If the entry changed during editing or the destination is ambiguous, pause and reconcile with the member.
5. Wait for Benchling to save. Reopen the target and verify the new text and original surrounding content. For an entry or protocol, use `python3 desk.py pull "RECORD_URL" --replace` to refresh its local copy. If the result of an edit is uncertain, read the saved state before retrying. Report local drafts, verified cloud edits and remaining questions separately.

An example suitable for a first run is “Read my selected meeting notes and inventory spreadsheet, draft this week's notebook entry with source links, and show me the draft in Explorer.” Approval to read those files by itself covers the local draft and gives no new publishing or sharing permission.
