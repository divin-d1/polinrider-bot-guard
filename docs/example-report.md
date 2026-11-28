# Example report

This is what the guard opens as an issue after undoing a PolinRider push (from a live test, repository names changed).

---

**PolinRider Guard: Malware found. acme/web-app@main**

**Repository:** `acme/web-app`
**Branch:** `main`
**Commit:** `4ec9852bd9660884df2979d6adde735d1987d058`
**Pushed by:** @mallory
**What the guard did:** Branch moved back to clean commit `abe82b40c3b80fd8fde3fd2270eff2f1ccd76138`.

| File | Finding | Confidence | Rule |
| --- | --- | --- | --- |
| `init` | Malware file name "init". | high | PR-FN-005 |
| `package.json` | Script "build" runs root file "init" before the real command. | high | H-SCRIPT-PREFIX |

**Commits taken off the branch** (recover real work by hand, without the payload):
- `4ec9852bd9660884df2979d6adde735d1987d058` Add checkout page

### What to do now
1. Do not check out, build or open the infected commit. It stays reachable by id for investigation only.
2. The machine of the account that pushed is likely infected. @mallory should stop using it for development until it is rebuilt.
3. Revoke that account's tokens and sessions from a clean device: GitHub → Settings → Sessions, Applications, Personal access tokens.
4. Rotate secrets that any build of this commit could read.

<sub>polinrider-bot-guard · rules 2026.11.27</sub>
