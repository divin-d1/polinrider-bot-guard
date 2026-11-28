# Changelog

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
