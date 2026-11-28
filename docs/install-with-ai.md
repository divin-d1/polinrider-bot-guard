# Install PolinRider Bot Guard with an AI assistant

Copy everything in the box below into Claude Code, Cursor, Copilot Chat or any coding assistant while your repository is open. It will set up the guard and tell you the few steps only you can do (secrets and GitHub settings).

```text
Install PolinRider Bot Guard (https://github.com/divin-d1/polinrider-bot-guard) in this repository.
Follow these steps exactly and do not run any project code, installs or builds locally.

1. SAFETY FIRST. Before editing anything, check this repository for PolinRider signs.
   If any are found, list them for me and continue: the guard's full scan will open
   cleaning pull requests for them after installation. Do not run, install or build anything.
   Signs:
   - a file named `init`, `temp_auto_push.bat`, `temp_interactive_push.bat`, `config.bat`
     or `branch_structure.json`; fonts with extensions .lkf .lfk .fml .orc .llf
   - package.json scripts starting with `node <file> &&` (for example `node init && ...`)
   - config files (postcss/eslint/next/tailwind/vite/webpack/jest *.config.*) with code after
     a long run of spaces or tabs, or lines longer than 700 characters
   - `.vscode/tasks.json` containing "runOn": "folderOpen"
   - `.env` missing from .gitignore, or `config.bat` / `temp_auto_push.bat` listed in it

2. PUSH PROTECTION. Create `.github/workflows/polinrider-guard.yml`:
   name: polinrider-guard
   on: { push: {}, workflow_dispatch: {} }
   permissions: { contents: write, issues: write, pull-requests: write }
   jobs:
     guard:
       runs-on: ubuntu-latest
       steps:
         - uses: divin-d1/polinrider-bot-guard@v0
           with: { mode: push }

3. BUILD GATE. In every CI workflow that installs or builds, add this step right after
   checkout and before any install:
         - uses: divin-d1/polinrider-bot-guard@v0
           with: { mode: gate }
   Change `npm ci` / `npm install` to add `--ignore-scripts` where the project allows it.
   For Vercel: create or update vercel.json with
     "installCommand": "npx --yes github:divin-d1/polinrider-bot-guard#v0 . && npm ci --ignore-scripts"
   For a Dockerfile: before the build step add
     RUN npx --yes github:divin-d1/polinrider-bot-guard#v0 .
   Keep the project's existing install flags (for example --legacy-peer-deps).

4. SETTINGS. Create `.github/polinrider-guard.json`. Ask me for:
   - the GitHub usernames allowed to push to main (authorizedPushers)
   - a private repository for reports (reportRepo), required if this repository is public
   Example:
   { "protectedBranches": ["main"], "authorizedPushers": ["<usernames>"],
     "reportRepo": "<owner>/<private-repo>", "mode": "reset" }

5. Commit on a new branch named `security/polinrider-guard`, open a pull request, and show
   me the diff. Do not push to main directly.

6. Tell me what only I can do in GitHub:
   - Settings → Actions → General → Workflow permissions: tick "Allow GitHub Actions to
     create and approve pull requests" (so the guard can open cleaning pull requests).
   - After merging the install pull request: Actions → polinrider-guard → Run workflow.
     This full scan checks every branch and opens a cleaning pull request for each infected
     one. Review those on GitHub and merge them; never check out an infected branch.
   - If the push to main must also be undone when workflow files change: create a token with
     Contents + Workflows read/write and save it as the secret GUARD_TOKEN, then add
     `token: ${{ secrets.GUARD_TOKEN }}` to the push step.
   - Public repositories on any plan, and private ones on paid plans: Settings → Rules →
     Rulesets → new branch ruleset for main: block force pushes, restrict deletions,
     require a pull request.
   - To protect every repository of an account or organisation at once, set up the sweep:
     https://github.com/divin-d1/polinrider-bot-guard#3-sweep-every-repository-in-your-accounts-and-organisations
```

## What the assistant should end with
- One pull request with the workflow, the gate steps and the settings file.
- A short list of what you must do yourself in GitHub (secret, ruleset, sweep).
- If step 1 found anything: the list of suspicious files, and the reminder to run the full scan after merging so the guard opens cleaning pull requests for them.
