# Contributing

[AGENTS.md](AGENTS.md) holds the rules for people and coding agents alike. This page
gets you to a first pull request.

1. Use Node 22.22+ (22.x) or 24.x, and native PostgreSQL 18 tools with
   `initdb` and `pg_ctl`. On Debian and Ubuntu these are in
   `/usr/lib/postgresql/18/bin`, which you add to `PATH`. Install
   [PostgREST v18.0](https://github.com/PostgREST/postgrest/releases/tag/v18.0)
   on `PATH`. No running database is needed.
2. As an unprivileged user, run

   ```sh
   npm ci
   npm run check
   npm run build
   ```

3. For changes to the portal, player, CLI, Docker image or `ops/`, run the
   matching commands in [docs/verification.md](docs/verification.md).
4. Open a focused pull request against `main`. List the commands you ran and
   their results. CI runs the same commands and needs no secrets, so it works
   from a fork.

Read [docs/contract.md](docs/contract.md) before changing a shared interface, and open
an issue first for a new feature or dependency. Use synthetic data only.
Report vulnerabilities [privately](SECURITY.md).
Contributions are accepted under the [MIT license](LICENSE).
