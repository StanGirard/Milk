# Contributing to Milk

Use Node 22.22+ (22.x) or 24.x, npm ci at the root and the single root
lockfile. Keep TypeScript strict and imports relative with ESM .js suffixes.
Read docs/contract.md before changing a shared interface. Validate external
values at boundaries. Keep credentials out of apps, logs and git. Use only
synthetic data in fixtures.

Run npm run check and npm run build before review. Tests use node:test in
*.test.ts files and require native PostgreSQL tools (initdb, pg_ctl on PATH
or discoverable via pg_config) as an unprivileged user. Each database test
suite creates and stops its own temporary local cluster. Keep browser
specs separate. Include real commands, results and seams exercised in PRs.

## OpenBoard

For assigned tasks, connect using
`npx -y @the-vibe-company/openboard-cli@0.18.0 connect "$BOARD_URL" --as <worker>`
with your own worker identity. Check ob whoami, claim and read your task,
respect owned paths, renew before expiry and report the branch, PR and
verification on that task. Keep board links and private context out of git.
