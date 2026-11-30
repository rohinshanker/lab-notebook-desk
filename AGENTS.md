# Working with this notebook

Start in the member's local checkout. Read the applicable skill before performing a notebook task.

| What the member wants | Instructions |
| --- | --- |
| Create a workspace, add files, import or refresh Benchling records, find a reader link | [.agents/skills/notebook-import/SKILL.md](.agents/skills/notebook-import/SKILL.md) |
| Open a dedicated browser, hand over sign-in or MFA, resume the browser, check access | [.agents/skills/benchling-sign-in/SKILL.md](.agents/skills/benchling-sign-in/SKILL.md) |
| Turn selected evidence into source-linked notebook drafts or apply a specific requested cloud edit | [.agents/skills/notebook-curate/SKILL.md](.agents/skills/notebook-curate/SKILL.md) |

Use the member's chosen project and records. Ask for a project URL or a record selection when missing. A GitHub clone provides the program; Benchling access comes from that member's own session. The member enters credentials in the browser. Use separate workspaces for separate projects.

Preserve source dates, hierarchy, formulas and file names. Verify imports by ID in the local reader. Describe the difference between a checked local snapshot and a confirmed cloud edit when reporting. A request to import gives permission to read the selected material and update the local desk. Ask for the intended remote change before editing a cloud record.

Keep desk.json, files/, snapshots/, browser state and any downloaded private material out of commits, issues, CI output and public logs. Use .private/ for working files inside this checkout. Never stage private material with git add -f. Member requests to share specific material require an explicit destination and audience.

For code changes run the checks listed in README.md. Browse the live interface with an isolated browser when changing UI.
