# Contributing

Thanks for helping. The most valuable contributions are **new detections** and **fewer false alarms**.

## Ground rules
- No new runtime dependencies without a discussion first. The guard must stay small and auditable.
- Never commit live malware. Tests build their samples at runtime from base64 (see `test/fake-github.js`).
- Every detection or policy change comes with a test.

## Adding a detection
1. Known strings, domains, file names or packages: add them to `rules/polinrider.json` (values in base64, with an `id` and a `note`). Bump `version` to today's date (`YYYY.MM.DD`).
2. New behaviour: add a check in `src/core/detect.js` with a rule id starting with `H-`, and choose the confidence carefully: `high` resets branches automatically.
3. Add a test in `test/detect.test.js` for a positive and a negative case.

## Running tests
```sh
node --test test/*.test.js
```
Node 20 or newer. No network or token needed.

## Pull requests
Explain what you saw in the wild (or why the change is needed), what the rule matches, and how you checked it does not match normal projects.
