# Security

Please report vulnerabilities privately through
[GitHub private vulnerability reporting](https://github.com/StanGirard/Milk/security/advisories/new).
Do not open a public issue or pull request for a suspected vulnerability.

Include the commit or CLI version, the affected route or command, the steps to
reproduce and the impact. Use a local instance and synthetic data. Leave out
real tokens, invitation links, `.env` files and database contents.

Do not test against milk.thevibecompany.co or another team's instance.
[`./ops/init`](docs/operations.md#start-on-localhost) gives you a private one.

Fixes land on `main`, which is the only supported version. Self-hosted
instances receive them by [updating](docs/operations.md#update). If you exposed
a secret of your own instance, rotate it first.
