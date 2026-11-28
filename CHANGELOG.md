# Changelog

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
