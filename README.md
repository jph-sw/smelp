# smelp

A self-hosted alternative to Jira for small teams. You run it yourself, and all your data stays in one SQLite database on your own server.

smelp is early software. Each release is a git tag, and [CHANGELOG.md](CHANGELOG.md) lists what changed. Back up before upgrading.

## What's in it

- Workspaces and projects with boards, work items, sub-items, relations and attached files
- Rich-text comments with @mentions, an inbox, search, cycles and modules
- GitHub integration, signed webhooks and import from Jira
- Two-factor sign-in, passkeys and OpenID Connect
- Daily backups, with optional copies to S3-compatible storage
- An MCP server for AI agents, and a command line
- Works on phones

The [full feature list](https://github.com/jph-sw/smelp/wiki/Features) is on the wiki.

## Install

You need Docker with Compose 2.24 or newer:

```sh
mkdir smelp && cd smelp
curl -fsSLO https://raw.githubusercontent.com/jph-sw/smelp/v0.23.0/compose.yaml
echo SMELP_VERSION=0.23.0 >> .env
docker compose pull
docker compose up -d
```

Open <http://localhost:3000> and create your account. The first account becomes the instance admin. Before you open it to the internet, put it behind HTTPS.

## Documentation

The [wiki](https://github.com/jph-sw/smelp/wiki) covers the rest:

- [Installation](https://github.com/jph-sw/smelp/wiki/Installation), including building from source and trying it on a local network
- [HTTPS with a reverse proxy](https://github.com/jph-sw/smelp/wiki/HTTPS-with-a-reverse-proxy)
- [Configuration](https://github.com/jph-sw/smelp/wiki/Configuration): [email](https://github.com/jph-sw/smelp/wiki/Email), [push notifications](https://github.com/jph-sw/smelp/wiki/Push-notifications), [OpenID Connect](https://github.com/jph-sw/smelp/wiki/Sign-in-with-OpenID-Connect) and [passkeys](https://github.com/jph-sw/smelp/wiki/Passkeys)
- [Backup and restore](https://github.com/jph-sw/smelp/wiki/Backup-and-restore)
- [Upgrading](https://github.com/jph-sw/smelp/wiki/Upgrading)
- [AI agents (MCP)](https://github.com/jph-sw/smelp/wiki/AI-agents-MCP) and the [command line](https://github.com/jph-sw/smelp/wiki/Command-line)
- [Troubleshooting](https://github.com/jph-sw/smelp/wiki/Troubleshooting): logs, health checks and getting back in when you're locked out
- [Development](https://github.com/jph-sw/smelp/wiki/Development), including releasing

## Upgrade

Back up, then download the new version's compose file and restart:

```sh
docker compose exec smelp bun run backup
curl -fsSLO https://raw.githubusercontent.com/jph-sw/smelp/v0.23.0/compose.yaml
sed -i 's/^SMELP_VERSION=.*/SMELP_VERSION=0.23.0/' .env
docker compose pull
docker compose up -d
```

Read the version's entry in [CHANGELOG.md](CHANGELOG.md) first. Database changes can't be undone, so to go back you restore the backup. See [Upgrading](https://github.com/jph-sw/smelp/wiki/Upgrading) for details.

## Development

You need [Bun](https://bun.com) 1.3.14.

```sh
bun install
bun run dev
```

Open <http://localhost:5173>. Run `bun run test`, `bun run chore:check` and `bun run typecheck` before opening a pull request. [Development](https://github.com/jph-sw/smelp/wiki/Development) has the rest.

## License

[AGPL-3.0](LICENSE). If you run a modified version for others over a network, you have to offer them its source.
