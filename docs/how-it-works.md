# How it works

## One push, step by step (push mode)

1. GitHub starts the workflow with the push data: branch, the tip **before** the push, the new tip, and the account that pushed (`sender`). The commit author is not used: PolinRider keeps your name on its amended commits.
2. Settings are loaded at the commit before the push (see [settings.md](settings.md)).
3. The new tip is scanned **through the API**. Nothing is cloned, installed or run:
   - every file path (malware file names, fake font extensions);
   - the files PolinRider targets, even if unchanged: `package.json`, config files (`*.config.js|mjs|cjs|ts`, `app.js`, `index.js`), `.gitignore`, `.vscode/*`, fonts;
   - every file the push changed.
4. A pure function (`src/core/policy.js`) decides: `none`, `reset`, `hold` or `report`.
5. The action:
   - **reset**: the target is the commit before the push if it is clean, otherwise the nearest clean first parent (up to 3 back). PolinRider amends and force-pushes, so "before" is usually your exact original commit. With no clean target, a side branch is deleted; the default branch is left alone and reported.
   - **hold**: the new commits get their own branch `guard/held/<branch>-<id>`, then the protected branch goes back to "before".
6. A report is opened as an issue (see `reportRepo`).

The guard ignores pushes made by itself and by `github-actions[bot]`, so it never loops.

## The sweep

The sweep runs on a schedule and looks at the tip of every branch of every repository owned by the accounts in `GUARD_OWNERS`. It remembers, per branch, the last tip it saw and the last clean tip, in `state.json` in the private state repository. A branch whose tip has not changed is skipped, and file contents already known clean are cached by blob id, so a run over hundreds of branches stays well within API limits.

When a tip is infected, the sweep resets the branch to the last clean tip it saw (or the nearest clean parent). The sweep handles malware only: rules about who may push to protected branches need the push data, so they are enforced in push mode. The sweep finds the pushing account from the repository's activity log when GitHub provides it.

GitHub turns off scheduled workflows after 60 days without repository activity; the sweep pushes an empty `keepalive` commit to a `keepalive` branch of its own repository every 25 days to prevent that.

## Confidence levels

| Level | Examples | Default action |
| --- | --- | --- |
| high | known PolinRider markers and addresses, malware file names, `node init &&` script prefixes, fake fonts, autorun VS Code tasks, code hidden after long whitespace, known malicious packages | reset |
| medium | a config file with a line over 700 characters | report |
| info | Windows script files, `.gitignore` without `.env` | listed in reports only |

## Rule files

`rules/*.json` are loaded together. Fields:

- `signatures`: `{ id, b64 }`, a literal string (base64) that marks malicious code.
- `signatureRegexes`: `{ id, b64 }`, a regular expression (base64).
- `domains`: `{ id, b64 }`, command-server host names (base64).
- `fileNames`: `{ id, name }`, exact file names.
- `fakeFontExtensions`: extensions used for payloads disguised as fonts.
- `packages.npm`: malicious package names (base64) in hand-curated files, or `npm` (plain names) in the generated `packages.json`.

Matches in Markdown and text files are ignored, so incident write-ups do not trigger the guard.
