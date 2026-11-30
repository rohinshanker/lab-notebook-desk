---
name: benchling-sign-in
description: Open a dedicated Playwright session for the member's own Benchling sign-in, MFA and protected access checks.
---

# Benchling sign-in

Use when a task needs Benchling access: the member signs in once in a visible
window, then agents reuse the session headlessly. Everything goes through
`python3 tools/benchling_session.py` from the repository root. It needs
`playwright-cli` on PATH (`npm install -g @playwright/cli@latest`) and macOS
or Linux. Check `playwright-cli --version` first. If the CLI reports a missing browser, install the browser it names with `playwright-cli install-browser BROWSER`.

## Rules

- Only `https://benchling.com/...` or `https://<name>.benchling.com/...` URLs
  (default port only). Use a URL the member gave you; the helper rejects
  anything else.
- Never type, read or store credentials, MFA codes, cookies or tokens. Never
  run `state-save`, `cookie-*`, `localstorage-*` or similar on this session.
- Use `--headed` only so the member can sign in or complete MFA themselves.
  Say why before opening it.
- Do not paste URLs, query strings or CLI error output into notes or chat; the
  helper prints none, so do not add them.
- Each workspace gets its own session name and profile; never use another
  workspace's. The profile is private (mode 0700) under
  `$BENCHLING_PROFILE_ROOT`, default `~/.playwright-profiles`, and must stay
  outside git; the helper refuses a profile inside the repository.

## Commands

All take `--workspace DIR` (default: current directory); Playwright runs
inside that directory.

| Command | Purpose |
| --- | --- |
| `info` | Print `{workspace, session, profile}` as JSON; creates nothing. |
| `open URL [--headed]` | Start the session; headless unless `--headed`. |
| `check URL` | Confirm access (see below). |
| `close [--settle SECONDS]` | Close the session; succeeds if it was not open. |

`check` exit codes: `0` access confirmed for that exact record, `3` no access
(redirected, sign-in page, HTTP error, wrong record or ID), `5` unverified,
`4` playwright-cli failed or the session is not open, `2` bad input,
`127` playwright-cli missing.

## Workflow

1. Ask the member for a Benchling **record** link (entry `etr_`, protocol
   `prt_` or sequence `seq_`). Project and folder links load but only reach `5`.
2. Try `python3 tools/benchling_session.py open URL` headlessly, then `check URL`. If a retained session confirms the record, use it. For a first or expired sign-in, close the headless session, then run `python3 tools/benchling_session.py open URL --headed`.
   Tell the member to sign in and finish MFA in that window, then to say when
   done.
3. Run `python3 tools/benchling_session.py close`. If the browser has previously lost a fresh sign-in when closed immediately, use `close --settle 45` to allow time for persistence.
4. Reopen headless: `open URL`, then `check URL`. `0` means proceed. `3` means check the reported reason. Sign in again only for a login redirect or expired session. For a denied, wrong or missing record, verify the exact URL and the member’s access. `5` means access is unverified; check the supplied record link or use a saved copy. `4` after a
   successful `open` means the session died; reopen.
5. When finished, `close`. The profile keeps the login for later runs; delete
   it only if the member asks, by its exact path from `info`.

Headless sessions idle out after an hour; reopen with `open URL` when `check`
reports exit `4`. A profile can be held by one browser at a time, so `close`
before switching between headed and headless.

Capturing page content (snapshots, downloads) is a separate skill and reuses
this session.
