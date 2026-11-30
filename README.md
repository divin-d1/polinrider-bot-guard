# PolinRider Bot Guard

[![test](https://github.com/divin-d1/polinrider-bot-guard/actions/workflows/test.yml/badge.svg)](https://github.com/divin-d1/polinrider-bot-guard/actions/workflows/test.yml) [![published](https://github.com/divin-d1/polinrider-bot-guard/actions/workflows/published.yml/badge.svg)](https://github.com/divin-d1/polinrider-bot-guard/actions/workflows/published.yml) [![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) ![dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen.svg)

**Most security tools tell you that your repository was infected. This one puts it back.**

PolinRider Bot Guard watches every push to every branch. When a push brings the PolinRider malware (or code that behaves like it), it moves the branch back to the commit before the push. When a branch was already infected, it opens a pull request that removes the malware and keeps your work. It holds unexpected pushes to protected branches, and every report names the GitHub account that really pushed.

It is free, open source (MIT) and runs on GitHub Actions. No server is needed.

> **Status:** early (v0.3). Detection, reverting infected pushes, cleaning pull requests, the full scan, the account-wide sweep, the build gate and daily threat updates work today and are tested live on GitHub. A one-click GitHub App is next (see [Roadmap](#roadmap)). Found a new variant or a false alarm? [Open an issue](https://github.com/divin-d1/polinrider-bot-guard/issues/new/choose).

---

## Why this exists

PolinRider is a supply-chain campaign linked to North Korea that infects developer machines and then spreads through their GitHub access. OpenSourceMalware counted [over 4,000 infected repositories](https://opensourcemalware.com/blog/polinrider-blast-radius-grows) by July 2026, and [Socket notes](https://socket.dev/blog/polinrider-github-packagist) that GitHub's code search misses private repositories and non-default branches. Once a machine is infected, it:

1. Appends obfuscated loader code to config files (`postcss.config.mjs`, `eslint.config.mjs`, `next.config.*`, `tailwind.config.*` and others).
2. Adds an `init` or `api.js` loader and changes `package.json` scripts to `node init && <your real command>`, so every build or dev server runs it.
3. Hides files such as `temp_auto_push.bat` and `config.bat`, plants VS Code tasks that run when a folder is opened, and ships "fonts" that are really code.
4. **Amends your last commit and force-pushes it**, keeping your name, message and date, so the infected commit looks like your own work.
5. Comes back after you clean it, because the infected machine still has your GitHub login.

Rotating SSH keys does not stop it: the pushes usually use a token saved on the infected machine. Notifications alone do not stop it either: by the time someone reads the alert, CI and preview deployments have already run the payload with your secrets.

PolinRider Bot Guard takes the action for you, within seconds of the push.

## What it does

| Situation | What the guard does |
| --- | --- |
| A push brings malware | Moves the branch back to the commit before the push, exactly as it was. Opens a report. |
| The branch was already infected before the push (for example the guard was installed after the infection) | Never goes further back, because that would throw away real work. Instead it opens a **pull request that removes the malware** (deletes the planted files, cuts the hidden code out of config files, removes `node init &&` from scripts) and keeps everything else. Opens a report with the link. Cleaning pull requests go to the default and protected branches; infected side branches are listed so you can delete them. |
| A clean push to a protected branch (e.g. `main`) by someone who is not authorised, or without a verified signature | Moves the pushed commits to `guard/held/<branch>-<id>`, puts the protected branch back, and reports with a link to the held branch. Nothing is lost. |
| A cleaning or held branch (`guard/…`) is overwritten with malware after the guard made it | Puts back the guard's own clean commit and reports who pushed, so the open pull request is safe again. Guard branches are never repaired or deleted. |
| Suspicious but not certain code | Reports it (or resets, if you choose). |
| Everything else | Nothing. |

Every report says which repository, branch and commit, **which GitHub account pushed** (from GitHub's push data, not from the commit author, which the malware fakes), what was found in which file, what the guard did, and what to do next. The pusher is @mentioned, so GitHub notifies them. See an [example report](docs/example-report.md).

The guard only moves branch pointers and proposes cleaning pull requests. It never rewrites history, so everything stays recoverable by commit id.

### Installing on a repository that may already be infected

Run the **full scan** once right after installing: Actions → polinrider-guard → **Run workflow**. It checks every branch, never moves or deletes anything, opens one cleaning pull request per infected branch and one summary issue. Review the diffs on GitHub (do not check the infected branches out), merge them, and the repository is clean; from then on push mode keeps it clean.

## Quick start (5 minutes)

> **Using an AI coding assistant?** Paste [this prompt](docs/install-with-ai.md) into Claude Code, Cursor or Copilot and it sets everything up in a pull request.

### 1. Protect a repository on every push

Add `.github/workflows/polinrider-guard.yml`:

```yaml
name: polinrider-guard
on:
  push:
  workflow_dispatch:     # the "Run workflow" button = full scan of every branch
permissions:
  contents: write        # to move branches back
  issues: write          # to open reports
  pull-requests: write   # to open cleaning pull requests
jobs:
  guard:
    runs-on: ubuntu-latest
    steps:
      - uses: divin-d1/polinrider-bot-guard@v0
        with:
          mode: push
```

Also turn on **Settings → Actions → General → Workflow permissions → "Allow GitHub Actions to create and approve pull requests"**. Without it GitHub refuses the cleaning pull request; the guard then pushes the cleaning branch and puts a one-click link in the report instead.

That is enough for most repositories. GitHub does not let the default job token change branches when the push also changed workflow files; to cover that case too, create a token with **Contents** and **Workflows** read/write access, save it as the secret `GUARD_TOKEN`, and add `token: ${{ secrets.GUARD_TOKEN }}`.

### 2. Stop builds from running infected code

Run the gate before installing dependencies or building:

```yaml
      - uses: actions/checkout@v7
      - uses: divin-d1/polinrider-bot-guard@v0
        with:
          mode: gate
      - run: npm ci --ignore-scripts
```

Outside GitHub Actions (Vercel, Docker, other CI), run the gate with Node 18 or newer before the install step:

```sh
npx --yes github:divin-d1/polinrider-bot-guard#v0 .
```

For the strongest setup, pin the exact commit instead of a tag: `github:divin-d1/polinrider-bot-guard#<commit-sha>`.

### 3. Sweep every repository in your accounts and organisations

The push mode only protects repositories that contain the workflow. The sweep covers everything an account or organisation owns, every 10 minutes, including repositories nobody remembered to set up. It is also the safety net if a push event is missed.

Every repository of the owners you list, including ones created later, is covered on the next run. No file is needed in each repository. The sweep runs in a public repository, so its GitHub Actions minutes are free even when the repositories it protects are private.

Each organisation runs its own sweep, with its own token, from its own repository. Never put your token in someone else's repository: whoever controls that repository controls what runs with your token.

1. In your account or organisation, create a **public** repository for the sweep (for example `my-org/polinrider-sweep`; public, so its Actions minutes are free) and a **private** one for state and reports (for example `my-org/polinrider-guard-state`, with a README so it is not empty).
2. Create a fine-grained token: **Resource owner** your organisation, **All repositories**, with **Contents**, **Workflows**, **Issues** and **Pull requests** read/write. Organisations may need to allow fine-grained tokens first, or approve the token. Save it as the secret `GUARD_TOKEN` in the sweep repository.
3. Add `.github/workflows/sweep.yml` to the sweep repository:

   ```yaml
   name: sweep
   on:
     schedule:
       - cron: '*/10 * * * *'
     workflow_dispatch:
   permissions:
     contents: read
   concurrency: sweep
   jobs:
     sweep:
       runs-on: ubuntu-latest
       timeout-minutes: 30
       steps:
         - uses: divin-d1/polinrider-bot-guard@v0
           with:
             mode: sweep
             owners: my-org
             state-repo: my-org/polinrider-guard-state
             token: ${{ secrets.GUARD_TOKEN }}
             dry-run: 'true'   # remove this line after reading dry-run-report.md
   ```
4. Actions → sweep → **Run workflow**. With `dry-run` on, nothing changes; read `dry-run-report.md` in the state repository: every infected branch and what a real run would do.
5. Remove the `dry-run` line. From the next run, branches it saw clean are reset when they get infected, and branches that were already infected get a cleaning pull request.

Because it uses `@v0`, every new rule and fix reaches you automatically. To protect several accounts you own from one place, list them in `owners` and add the secret `GUARD_TOKENS` with one `owner=token` line per extra owner, passed as `env: { GUARD_TOKENS: ${{ secrets.GUARD_TOKENS }} }` on the step.

Logs print counts only, so the sweep can run in a public repository. Details stay in the private state repository: one summary issue per run lists every cleaning pull request, the infected side branches to delete, and suspicious files to review.

GitHub runs scheduled workflows on a best-effort basis: runs can start late or be skipped when GitHub is busy, especially on new repositories. Push mode reacts within seconds and does not depend on the schedule, so use both.

## Settings

Put settings in `.github/polinrider-guard.json` in a repository, or in `polinrider-guard.json` in your account's or organisation's `.github` repository to apply them everywhere. Repository settings override organisation settings.

```json
{
  "mode": "reset",
  "suspicious": "report",
  "protectedBranches": ["main", "release/*"],
  "authorizedPushers": ["alice", "bob"],
  "requireVerifiedCommits": true,
  "unauthorizedPush": "hold",
  "reportRepo": "my-org/security-reports",
  "mentionPusher": true,
  "ignorePaths": ["vendor/**"],
  "repair": "pr",
  "repairBranches": "protected"
}
```

The guard reads the settings **as they were before the push**, so a malicious push cannot switch it off. Every option is described in [docs/settings.md](docs/settings.md).

### The "authorisation key" for protected branches

- `authorizedPushers` limits who may push to protected branches. On its own it does not stop PolinRider, because the malware pushes with the victim's own account.
- `requireVerifiedCommits` is the strong option: every new commit on a protected branch must carry a verified signature. Malware can reuse a saved GitHub login, but it cannot sign with a key that needs a passphrase or a tap on a hardware key. Unsigned pushes are held for review.

Use both together.

## How detection works and how it keeps up

PolinRider changes often, so the guard uses two layers. Details: [docs/how-it-works.md](docs/how-it-works.md).

1. **Signatures** in `rules/`: known code markers, command-server addresses, file names and malicious packages. Literal values are stored in base64 so the rules never trigger other scanners.
2. **Behaviour checks** that catch new variants without a known sample: code hidden after hundreds of spaces, `node <file> &&` added in front of package scripts, scripts that download and run code, fake font files, VS Code tasks that run on folder open, config files that talk to blockchain nodes, scripts in any language (JavaScript, Python, shell) that run code read from a blockchain transaction, `.gitignore` entries that hide the push script.

**Every file, the first time.** The first time the guard sees a branch (and while a branch is known to be infected) it downloads the commit as one archive and checks every file in memory; after that, a push is checked by reading the files it changed and the files PolinRider targets. Nothing is cloned to disk or run.

**Strict by default.** A known PolinRider string in any file that is not documentation counts as malware. If you keep security tools, rule files or malware samples that contain these strings on purpose, skip them with `ignorePaths`.

**Daily updates.** The `intel` workflow pulls GitHub's reviewed malware advisories for npm every day and adds new package names to `rules/packages.json` automatically. New code patterns are added through pull requests so a person reviews them: a poisoned feed must never be able to make every installation reset branches.

To report a new variant, open an issue with the commit id and the file names (never paste live payloads), or a pull request to `rules/polinrider.json`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Notifications (Slack, Teams, email)

Reports are GitHub issues and fixes are pull requests labelled `polinrider-guard`, so GitHub's own notifications and apps carry them. In Slack, with the GitHub app installed:

```
/github subscribe <owner>/<report-repo> issues pulls +label:"polinrider-guard"
```

The account that pushed is @mentioned in each report, so GitHub notifies it by email too.

## Limits (read this)

- **It reacts, it cannot block.** On GitHub's free plan nothing can refuse a push. Infected code exists on GitHub for the few seconds before the guard runs, and a preview deployment started in that window could still run it. That is why the **gate** belongs in every build. If you can, also add a GitHub ruleset (free for public repositories, paid plans for private ones): import [`.github/rulesets/protect-main.json`](.github/rulesets/protect-main.json) in Settings → Rules → Rulesets → New ruleset → Import a ruleset. It blocks force pushes and deletion of the default branch and requires a pull request with passing tests; then nothing can be pushed to it directly, by malware or anyone else. Edit the `required_status_checks` names to match your own CI jobs.
- **It cannot clean the infected computer.** The report tells you which account pushed; that person's machine must be rebuilt and their tokens and sessions revoked from a clean device.
- **It only sees GitHub.** Malware that never reaches a repository is out of scope.
- **Very large repositories and pushes** are checked partly when GitHub truncates the file list (over 100,000 files) or the change list (over 300 files). Targeted files are always checked, and the report says so.
- **Cost in private repositories.** Each push runs a job of about 15 seconds, which GitHub bills as 1 minute in private repositories (the free plan includes 2,000 minutes a month). Public repositories run free. The guard saves no artifacts or caches, so it uses no Actions storage.

## Running the tests

Tests use Node's built-in test runner and an in-memory fake GitHub, so they need no network or token:

```sh
node --test test/*.test.js
```

They also run on every push in GitHub Actions (Node 22 and 24).

## Roadmap

- **GitHub App**: install with one click on any account or organisation; reacts within seconds with no workflow file in each repository. Self-hostable (Cloudflare Workers or any Node host), with an optional hosted version.
- Direct webhook alerts (Slack, Discord, Teams) without the GitHub app.
- More families beyond PolinRider, using the same engine and rule format.
- Rules for other ecosystems (PyPI, Go, Composer).
- Signed rule releases so installations can verify updates.

## Contributing with AI tools

`AGENTS.md` (also loaded through `CLAUDE.md`) tells Claude, Cursor, Copilot and Codex the rules of this codebase: no dependencies, no live samples, how to add a detection, and which tests to run.

## Project layout

```
rules/              detection rules (JSON). polinrider.json is hand-curated; packages.json is updated daily
src/core/           detection, settings, decisions, scanning through the API, branch actions, repair pull requests, reports
src/adapters/       push.js (Action push mode), full-scan.js (first-run scan), sweep.js (scheduled), gate.js (build check)
intel/update.js     daily threat update
test/               tests with an in-memory GitHub
action.yml          the GitHub Action
```

## License

MIT. See [LICENSE](LICENSE). Security issues: see [SECURITY.md](SECURITY.md).
