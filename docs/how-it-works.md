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
   - **reset**: the branch goes back to the commit before the push if that commit is clean. PolinRider amends and force-pushes, so "before" is usually your exact original commit. If "before" is infected too, the infection is older than this push: the guard opens a cleaning pull request instead (see "Repair" below), so no work is lost. With `repair: "off"`, a side branch is deleted and the default branch is only reported.
   - **hold**: the new commits get their own branch `guard/held/<branch>-<id>`, then the protected branch goes back to "before".
6. A report is opened as an issue (see `reportRepo`).

The guard ignores pushes made by itself and by `github-actions[bot]`, so it never loops.

## The sweep

The sweep runs on a schedule and looks at the tip of every branch of every repository owned by the accounts in `GUARD_OWNERS`. It remembers, per branch, the last tip it saw and the last clean tip, in `state.json` in the private state repository. A branch whose tip has not changed is skipped, and file contents already known clean are cached by blob id, so a run over hundreds of branches stays well within API limits.

When a tip is infected, the sweep resets the branch to the last clean tip it saw; when it never saw one (first run, older infection) it opens a cleaning pull request instead. The sweep handles malware only: rules about who may push to protected branches need the push data, so they are enforced in push mode. The sweep finds the pushing account from the repository's activity log when GitHub provides it.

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

## Repair: cleaning pull requests

Going back is only safe for the push that brought the malware: the commit before it is exactly what the developer had. When that commit is infected too, the infection is older and going further back would throw away real work. Then the guard builds one commit on top of the infected tip, through the API, that:

- deletes planted files (`init`, the `.bat` push scripts, `branch_structure.json`, fake fonts);
- cuts code hidden after long runs of spaces and removes lines with known markers or command servers from code and config files;
- removes `node <file> &&` loaders from package scripts and known malicious packages from `package.json` (regenerate the lockfile afterwards);
- removes VS Code tasks that run on folder open, and `.gitignore` lines that hide the push script.

Every changed file is scanned again. What could not be cleaned (and workflow files, which are never changed automatically) is listed under "Still to do by hand". The commit goes on `guard/repair/<branch>-<sha7>` and a pull request is opened into the branch. Running again for the same tip reuses the open pull request. Branches under `guard/` are scanned but never reset, deleted or repaired.

Cleaning pull requests go to the default branch and the protected branches only (`repairBranches`). Infected side branches, such as old feature branches or Dependabot branches, are listed in the report: delete them, or merge the cleaned default branch into them.

### Reading every file

A push is checked by reading the targeted files and the files it changed. That is not enough the first time a branch is seen: an old payload can sit in any file. So the first scan of a branch (a new branch in push mode, every branch in the full scan, every branch the sweep has not seen before, and every branch the sweep knows is infected) downloads the commit as one archive and checks every file in memory. Nothing is written to disk or run. Files the archive leaves out (`export-ignore` in `.gitattributes`) are read one by one, so they cannot be used to hide.

The **full scan** (`mode: scan`, or `mode: push` on a `workflow_dispatch` event) does this for every branch of the repository at once and opens one summary issue. It never moves or deletes a branch, so it is the safe first step when installing on a repository that may already be infected.

## Known strings: strict for everyone

A known PolinRider string in any file that is not documentation (`.md`, `.txt`) is high confidence, wherever it sits. The guard does not guess whether a file "looks like" a security tool, because a variant could look like one too. Owners of security tools, rule collections or malware samples skip those folders with `ignorePaths` in their own settings; the report says so next to each finding. Cleaning pull requests only edit files with high-confidence findings.
