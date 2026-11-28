# Instructions for AI coding assistants

This file guides Claude, Cursor, Copilot, Codex and other AI tools working **on this repository**. To install the guard **in another repository**, follow [docs/install-with-ai.md](docs/install-with-ai.md) instead.

## What this project is
PolinRider Bot Guard detects repository malware (starting with the PolinRider campaign), moves infected branches back to their last clean commit, holds unauthorised pushes to protected branches, and reports the GitHub account that pushed. It runs as a GitHub Action (push mode and gate mode) and as a scheduled sweep. Read `README.md` and `docs/how-it-works.md` before changing behaviour.

## Hard rules
1. **No runtime dependencies.** Plain JavaScript (ES modules, Node 18+), only `node:` built-ins and `fetch`. Do not add packages, build steps or TypeScript compilation.
2. **Never write a live malware sample** into any file. Tests build samples at runtime from base64 (`test/fake-github.js` → `samples`). Signatures in `rules/*.json` are stored as base64.
3. **The guard must stay safe to run on other people's repositories.** It only moves branch refs; it never rewrites, reverts or deletes commits, and never acts on its own pushes. Keep it that way.
4. **Settings are read from before the push** (`trustedRef` in `src/core/guard.js`). Never read them from the pushed commit.
5. **`high` confidence resets branches automatically.** Only use it for findings that are certain. Anything that can appear in normal projects is `medium` or `info`.
6. **No secrets or repository names in public logs.** The sweep prints counts only; details go to the private state repository.
7. **Everything runs in the cloud.** Do not ask the maintainer to run tests locally; push a branch and read the GitHub Actions results.

## Layout
| Path | Purpose |
| --- | --- |
| `rules/polinrider.json` | Hand-curated indicators (base64). Bump `version` (YYYY.MM.DD) when changed. |
| `rules/packages.json` | Generated daily by `intel/update.js`. Do not edit by hand. |
| `src/core/rules.js` | Loads and compiles every `rules/*.json`. |
| `src/core/detect.js` | `Detector`: path checks, content checks, confidence levels. |
| `src/core/settings.js` | Defaults, validation, org + repo settings files, branch patterns. |
| `src/core/policy.js` | Pure `decide()`: none / reset / hold / report. No I/O. |
| `src/core/github.js` | Minimal REST client with retries. |
| `src/core/scan.js` | `CommitScanner`: scans a commit through the API. |
| `src/core/remediate.js` | Reset, hold, delete branch; find the nearest clean commit. |
| `src/core/report.js` | Report text and issue creation. |
| `src/core/guard.js` | `handlePush()`: one push end to end. |
| `src/core/archive.js` | Reads GitHub's .tar.gz archives in memory, for full scans. |
| `src/core/repair.js` | Cleaning pull requests: `repairContent()` (pure, per file), `planRepair()`, `Repairer.open()` (commit on `guard/repair/*` + PR). |
| `src/core/main.js` | `isMain()`: direct-run detection that works through npx. |
| `src/adapters/push.js` | GitHub Action push mode. |
| `src/adapters/gate.js` | Build gate CLI / Action gate mode. |
| `src/adapters/sweep.js` | Scheduled sweep over accounts and organisations. |
| `src/adapters/full-scan.js` | First-run scan of every branch of one repository: repair PRs + one summary issue, never moves branches. |
| `intel/update.js` | Daily malicious-package update from GitHub advisories. |
| `test/` | `node:test` tests with an in-memory GitHub (`fake-github.js`). |

## How to make common changes
- **New indicator:** add to `rules/polinrider.json` (base64 + id + note), bump `version`, add a positive and a negative test in `test/detect.test.js`.
- **New behaviour check:** add it in `Detector.inspectContent` or `inspectPath` with an id starting `H-`, choose confidence carefully, add tests.
- **New setting:** add the default in `DEFAULTS`, validate it in `sanitize()`, use it in `policy.js`, document it in `docs/settings.md`, test it in `test/policy.test.js`.
- **Behaviour change in the push flow:** change `src/core/guard.js` and add a flow test in `test/guard.test.js` using `FakeGitHub`. If the fake lacks an endpoint, add it there.

## Checks before you finish
- `node --test test/*.test.js` passes (in CI: the `test` workflow on Node 22 and 24).
- `node src/adapters/gate.js .` reports this repository clean.
- Docs updated: `README.md`, `docs/*`, `CHANGELOG.md`.
- Commit messages say what changed and why. One topic per pull request.
