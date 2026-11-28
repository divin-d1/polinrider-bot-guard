# Settings reference

Files, in order (later wins):

1. Built-in defaults.
2. `polinrider-guard.json` in the `.github` repository of the account or organisation.
3. `.github/polinrider-guard.json` in the repository.

In push mode the repository file is read at the commit **before** the push. A push that changes the settings takes effect only from the next push, so malware cannot switch the guard off in the same push. Unknown keys and wrong types are ignored.

| Key | Values | Default | Meaning |
| --- | --- | --- | --- |
| `mode` | `"reset"`, `"report"` | `"reset"` | What to do with malware. `report` changes nothing and only opens a report. |
| `suspicious` | `"report"`, `"reset"` | `"report"` | What to do with medium-confidence findings (for example a config file with a very long line). |
| `protectedBranches` | patterns | `["main", "master"]` | Branches where `authorizedPushers` and `requireVerifiedCommits` apply. `*` matches one level (`release/*`), `**` any depth. |
| `authorizedPushers` | GitHub usernames | `[]` | Who may push to protected branches: real GitHub usernames (the account that pushes, as in github.com/<username>), not display names or commit author names. Case does not matter. Empty means anyone with write access. |
| `requireVerifiedCommits` | `true`, `false` | `false` | Every new commit on a protected branch must have a verified signature. |
| `unauthorizedPush` | `"hold"`, `"report"` | `"hold"` | For clean but unauthorised pushes: move them to `guard/held/<branch>-<id>` and put the branch back, or only report. |
| `reportRepo` | `"owner/name"` or `null` | `null` | Where reports are opened as issues. `null` means the repository itself when it is private; for public repositories nothing is opened (to avoid publishing details), so set this to a private repository. The sweep falls back to its state repository. |
| `mentionPusher` | `true`, `false` | `true` | @mention the pushing account in the report so GitHub notifies them. |
| `ignorePaths` | patterns | `[]` | Paths never scanned, for example `vendor/**` or test fixtures. |
| `repairBranches` | `"protected"`, `"all"` | `"protected"` | Which branches get cleaning pull requests: the default branch and `protectedBranches`, or every branch. Infected side branches (old features, Dependabot) are listed in the report so you can delete them. |
| `repair` | `"pr"`, `"off"` | `"pr"` | When malware is found but there is no clean commit to go back to (the branch was already infected before the push, or before the first sweep): open a pull request that removes it. `off` restores the old behaviour: delete a side branch, only report the default branch. |

## Examples

Skip your own security tools, rule files or malware samples (they contain PolinRider strings on purpose):

```json
{ "ignorePaths": ["scripts/security/**", "fixtures/**", "rules/**"] }
```

Put it in `polinrider-guard.json` of your account's or organisation's `.github` repository to apply it to every repository at once.

Report only while you evaluate the guard:

```json
{ "mode": "report", "unauthorizedPush": "report" }
```

Strict main branch for a small team:

```json
{
  "protectedBranches": ["main", "release/*"],
  "authorizedPushers": ["alice", "bob"],
  "requireVerifiedCommits": true,
  "reportRepo": "acme/security-reports"
}
```
