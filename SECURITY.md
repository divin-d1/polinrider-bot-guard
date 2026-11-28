# Security policy

## Reporting a problem in the guard
If you find a way to make the guard miss malware, reset branches it should not, or leak report details, please report it privately: use **Security → Report a vulnerability** on this repository. Do not open a public issue. You will get an answer within 7 days.

## Reporting a new PolinRider variant
New variants are welcome as public issues or pull requests, with:
- the repository and commit id where it was seen (if public),
- the file names and what was added,
- base64 of the marker strings, never the raw payload.

Never paste working malware into an issue, and never run a sample to "test" it.

## How the guard protects itself
- No runtime dependencies.
- Settings are read from before each push, so a push cannot disable the guard.
- Code patterns only change through reviewed pull requests; the daily update adds package names only.
- Pin the Action or the gate to a commit id for the strongest guarantee.
