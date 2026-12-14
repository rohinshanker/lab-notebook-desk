# Workspace commands

From a fresh clone, run `python3 desk.py setup --project "My notebook"`. For Benchling, also supply `--project-id lib_YOUR_ID`. Setup creates a unique workspace identity, `desk.json`, and empty `files/` and `snapshots/` directories. If the checkout is already configured, setup exits with status 1 and preserves the existing configuration.

| Command | Result |
| --- | --- |
| `python3 desk.py serve` | Serve the desk on loopback port 8874 |
| `python3 desk.py --port 8875 serve` | Run a second desk on the same machine |
| `python3 desk.py find "meeting"` | Find a saved document by title or ID |
| `python3 desk.py read etr_ID` | Print that saved record in the local terminal |
| `python3 desk.py search words --limit 10 --lines 5` | Search all saved record text with bounded matching lines |
| `python3 desk.py mirror` | Build the configured private plain-text mirror; use `--out DIR` to override |
| `python3 desk.py import .private/record.json` | Validate and import one native Benchling record |
| `python3 desk.py pull "RECORD_URL"` | Read one record through the member's authenticated Playwright session |
| `python3 desk.py init ../my-other-desk --project "Second desk"` | Create a separate, empty workspace with its own identity |

`init` also accepts `--project-id`. Keep personal output in the configured data folders. Browser sign-in is optional and requires a local interactive browser. Instructions, dependency setup and session commands are in the [sign-in skill](.agents/skills/benchling-sign-in/SKILL.md).

## Local config

`project` is your display name. `project_id` identifies the Benchling project root. The record's saved folder chain must reach this ID. A local-only setup starts with a generated local ID. Set the Benchling project ID when you choose one. `featured` holds record IDs to put in the reader library. `calculator_protocols` enables formula editing on the selected protocols. Restart the desk after changing these values. The workspace ID keeps browser progress and tabs separate.

Use the local shelf for regular files. Hidden files and links are excluded. Keep it on a normal directory. The live server binds to the local computer. For a phone, use a private route you already control or open a downloaded standalone reader in a JavaScript-capable browser.

## Refresh

Each pull addresses one chosen record and checks its saved project ancestry. If a local copy changed, add `--replace` to refresh it. New versions are written atomically. If an import process was killed and reports a leftover lock, confirm no importer for that ID is running, inspect the existing snapshot, then remove only the named empty lock directory. Local files and downloaded readers continue working without a network connection.
