# Changelog

## 0.5.0 (2026-11-30)
- **Hijacked guard branches are restored.** If a cleaning (`guard/repair/*`) or held branch that the guard saw clean is overwritten with malware, push mode and the sweep move it back to the guard's own clean commit and report who pushed. Found in real use: an attacker amended a correct cleaning commit, kept its author and date, and re-injected the payload. Guard branches are still never repaired or deleted.
- **EtherHiding loaders in any language** (new rule `H-CHAIN-LOADER`): a JavaScript, TypeScript, Python, shell or extension-less file that reads a blockchain transaction, decodes it from hex and runs it. Found in a Python variant that hides in a project's own monitoring script. Cleaning pull requests list such files for a person instead of editing them.
- New indicator `PR-C2-007`: the dead-drop wallet of that Python variant (any letter case).

## 0.4.1 (2026-11-29)
- Sweep errors are explained: the log prints plain-language warnings (for example, a fine-grained token an organisation has not approved yet sees only public repositories), naming only the state repository and HTTP statuses. Dry-run reports list the errors in full.

## 0.4.0 (2026-11-29)
- **Sweep mode in the Action** (`mode: sweep`, with `owners`, `state-repo` and `token`). An organisation now protects all its repositories with one workflow file in its own public repository, using its own token, and gets new rules automatically through `@v0`. No fork, and no token in anyone else's repository.

## 0.3.3 (2026-11-28)
- Ruleset files to import: `.github/rulesets/protect-main.json` (default branch: pull requests with passing tests only, no force push or deletion) and `.github/rulesets/protect-release-tags.json` (release tags cannot be moved or deleted). This repository uses both.
- The daily intel update opens a pull request instead of pushing to `main`.
- Workflow actions updated (checkout 7.0.1, setup-node 7.1.0), still pinned to commit ids.
- README: current status, Slack notifications, the full first read, strict detection with `ignorePaths`, and a note that GitHub's schedule is best-effort.

## 0.3.2 (2026-11-28)
- Detection is strict again for everyone: a known PolinRider string in any non-document file is high confidence. 0.3.1 lowered it to medium on short lines in ordinary files to quiet security tools, but that also let a short-line variant escape cleaning and reverting. Security tools, rule files and samples are skipped per owner with `ignorePaths`; every such finding says so.
- The sweep now reports suspicious-only (medium) branches in its summary and dry-run report, instead of silently marking them clean. They are never changed, and a note repeats only when the findings change.
- Cleaning pull requests still only edit files with high-confidence findings.

## 0.3.1 (2026-11-28)
- Fewer false alarms from security tools: a known PolinRider string on a normal-length line of an ordinary file (how scanners and rule files list indicators) is now medium confidence: reported, never cleaned or reverted. Inside packed code (a line over 300 characters) or in a loader file (config files, extension-less files, `.vscode/*`) it stays high. Found by the first full dry run over 66 repositories.
- Cleaning pull requests only edit files with high-confidence findings; suspicious-only files are listed for review and left untouched.

## 0.3.0 (2026-11-28)
- **Every file is read the first time a branch is seen** (and while it is known to be infected): one archive download per branch, checked in memory. Before, a first scan read only the targeted files and the last commit's files, so an old payload in an ordinary code file could be missed. Files left out of the archive by `export-ignore` are read one by one.
- A branch the sweep knows is infected is no longer marked clean by a later push that does not touch the payload.
- **Cleaning pull requests only for the default and protected branches** (new setting `repairBranches`, `"protected"` by default, `"all"` for every branch). Infected side branches are listed for you to delete.
- The sweep opens **one summary issue per run** for branches that were already infected, instead of one issue per branch. A new infection of a clean branch still gets its own report naming the pusher.

## 0.2.2 (2026-11-28)
- The sweep accepts one token per owner (secret `GUARD_TOKENS`, lines of `owner=token`), so each account and organisation can use its own fine-grained token. `GUARD_TOKEN` is still used for the state repository and for owners without their own line.

## 0.2.1 (2026-11-28)
- Sweep dry runs write `dry-run-report.md` (every infected branch and the planned action) to the private state repository, since public logs show counts only.
- The sweep can stay in dry-run mode on its schedule with the variable `GUARD_DRY_RUN` = `true`.
- Docs: protecting several owners needs a classic token (`repo`, `workflow`); fine-grained tokens cover one owner only.

## 0.2.0 (2026-11-28)
- **Cleaning pull requests.** When malware is found but the commit before the push is infected too (the guard was installed after the infection, or the infection is older), the guard no longer goes further back or deletes the branch. It opens a pull request that removes the malware and keeps all other work. Setting `repair` (`"pr"` by default, `"off"` for the old behaviour).
- **Full scan** for installing on a repository that may already be infected: `mode: scan`, or the "Run workflow" button with `mode: push`. Checks every branch, opens one cleaning pull request per infected branch and one summary issue, never moves or deletes a branch.
- Push mode only moves a branch back to the commit right before the push (it used to walk up to three commits back). The sweep only moves back to a tip it saw clean.
- Branches under `guard/` are never reset, deleted or repaired.
- The workflow needs `pull-requests: write`, and the repository setting "Allow GitHub Actions to create and approve pull requests". Without it the cleaning branch is still pushed and the report links to it.

## 0.1.2 (2026-11-28)
- Authorised pushers are compared case-insensitively, like GitHub usernames.
- AGENTS.md / CLAUDE.md for AI-assisted contributors; docs/install-with-ai.md, a prompt that makes an AI assistant install the guard in a repository.
- This repository protects itself: own guard settings (only the maintainer may push to main), CODEOWNERS, CodeQL scanning, Dependabot for workflow actions, actions pinned to commit ids.

## 0.1.1 (2026-11-28)
- Push mode no longer re-reads unchanged font files on every push (fewer API calls).
- Reports say when a push was too large for GitHub to list every changed file.
- Clear error when the runner's Node is older than 18.
- Fix: the gate, sweep and intel scripts did nothing when started through npx or npm bin links (found by the new `published` test).
- New `published` workflow tests the released Action and the npx gate exactly as an outside repository uses them.
- Example report, issue templates for new variants and false alarms, pull request template, badges.

## 0.1.0 (2026-11-28)
- Detection engine with PolinRider signatures and behaviour checks.
- Push mode (GitHub Action): reset infected branches, hold unauthorised pushes to protected branches, reports naming the pushing account.
- Scheduled sweep across any number of accounts and organisations.
- Build gate (Action and CLI).
- Daily update of malicious npm packages from GitHub's malware advisories.
- Verified live on GitHub (28 Nov 2026): a new infected branch was deleted; an
  amended, force-pushed infected commit was put back to the exact original
  commit; an unauthorised clean push to a protected branch was moved to
  `guard/held/...` and the branch restored.
