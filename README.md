# smelp

A self-hosted alternative to Jira for small teams. You run it yourself, and all your data stays in one SQLite database on your own server.

smelp is early software. Each release is a git tag, and [CHANGELOG.md](CHANGELOG.md) lists what changed. Back up before upgrading.

## What's in it

- Workspaces and projects, with guest, member and admin roles
- A board for each project, with your own states and drag and drop
- Work items with types (task, bug, story, epic), assignees, sub-items, relations, links, attached files and an activity timeline
- Rich-text descriptions and comments, with @mentions and emoji reactions, and an inbox for what needs you
- "My work" on the home page, workspace-wide search, a list view and an activity feed
- Cycles to plan time-boxed work, and modules to group work into features
- Archiving finished projects
- Connecting a GitHub repository, so branches, commits and pull requests that mention a work item show on it
- Signed outbound webhooks, so CI, bots and scripts hear about changes to work items
- Importing projects from a Jira CSV export
- Invite links, closed sign-up and password reset that work without a mail server
- Two-factor sign-in with an authenticator app, with one-time recovery codes
- Passkeys, to sign in with a fingerprint, face, screen lock or security key
- An optional public mode, where anyone can read the public projects of public workspaces without an account
- Optional sign-in with one or more OpenID Connect providers (Google, GitLab, Authentik, Keycloak and others)
- Optional email over any SMTP server, with email verification when public sign-up is open
- An MCP server, so AI agents can find, file and update work items as you
- Works on phones

The look is plain for now: the components are built on [ui-sdk](https://ui-sdk.dev) with its default styles, and a proper design is next.

## Install

You need Docker with Compose 2.24 or newer. Each release is published as an image at `ghcr.io/jph-sw/smelp`. You only need its compose file. Make a folder for it, download the file, pick a version and start it. Use the newest version from [CHANGELOG.md](CHANGELOG.md) in place of `v0.20.0`.

```sh
mkdir smelp && cd smelp
curl -fsSLO https://raw.githubusercontent.com/jph-sw/smelp/v0.20.0/compose.yaml
echo SMELP_VERSION=0.20.0 >> .env
docker compose pull
docker compose up -d
```

Run the other `docker compose` commands in this README from that folder. Your data isn't in it, it's in the `smelp-data` Docker volume.

To build from source instead, clone the repository at the release tag with `git clone --branch v0.20.0 https://github.com/jph-sw/smelp.git`, and run `docker compose up -d --build` in the checkout.

Open <http://localhost:3000> and create your account. The first account becomes the instance admin. After that, people join through invite links from a workspace's member settings, unless you open public sign-up at `/ceo`.

### Trying it from another computer

Browsers refuse the login cookie over plain HTTP, except on localhost, so signing in fails and the sign-in page tells you so. To try smelp on a local network before setting up HTTPS:

```sh
echo SECURE_COOKIES=false >> .env
docker compose up -d
```

Take it out of `.env` again once you have HTTPS.

## HTTPS with a reverse proxy

Anything reachable from the internet should be behind HTTPS. With [nginx](https://nginx.org) on the same server, put this in `/etc/nginx/conf.d/smelp.conf`:

```nginx
server {
	listen 80;
	server_name smelp.example.com;

	# Attached files can be 25 MB, and Jira imports 10 MB.
	# Raise this if you raise MAX_ATTACHMENT_MB.
	client_max_body_size 30m;

	location / {
		proxy_pass http://127.0.0.1:3000;
		proxy_set_header Host $host;
		proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header X-Forwarded-Proto $scheme;
	}

	# Live updates: one long-lived stream per open tab, sent as it happens.
	location /api/live {
		proxy_pass http://127.0.0.1:3000;
		proxy_set_header Host $host;
		proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header X-Forwarded-Proto $scheme;
		proxy_http_version 1.1;
		proxy_set_header Connection "";
		proxy_buffering off;
		proxy_read_timeout 1h;
	}
}
```

Then get a certificate with [Certbot](https://certbot.eff.org). It adds HTTPS to this config and renews the certificate for you:

```sh
sudo certbot --nginx -d smelp.example.com
```

Then set these in `.env` and run `docker compose up -d`:

```sh
# Only the proxy can reach smelp now.
SMELP_PORT=127.0.0.1:3000
# Rate limits see each person's address, not the proxy's.
TRUST_PROXY=true
```

Only use `TRUST_PROXY` behind a proxy that adds to `X-Forwarded-For`, as the nginx config above does, and only when smelp can't be reached directly. Otherwise anyone can fake their address to get around sign-in rate limits.

## Settings

All of these are optional. Put them in `.env`, which [`.env.example`](.env.example) has a starting point for, and run `docker compose up -d` to apply them.

| Setting | What it does |
| --- | --- |
| `SMELP_VERSION` | The image version to run, like `0.20.0`. Defaults to `latest`, the newest release. |
| `SMELP_PORT` | Port on this machine, optionally with an address. Defaults to `3000`. |
| `SECURE_COOKIES` | `false` allows signing in over plain HTTP. |
| `TRUST_PROXY` | `true` when behind a reverse proxy. See above. |
| `MAX_ATTACHMENT_MB` | Largest file that can be attached to a work item or comment, in megabytes. Defaults to `25`. |
| `ATTACHMENTS_PATH` | Where attached files are stored. Defaults to an `attachments` folder next to the database, which is on the `smelp-data` volume in Docker. Keep it on a persistent volume. |
| `CORS_ORIGINS` | Comma-separated origins allowed to call the API from another site. The web app doesn't need this. |
| `WEBHOOK_ALLOW_PRIVATE_ADDRESSES` | `true` lets webhooks (and push notifications) send to this machine and private networks, which are refused by default so nobody can use smelp to reach inside your network. |
| `WEBHOOK_DELIVERY_RETENTION_DAYS` | How many days finished deliveries stay in a webhook's log. Defaults to `14`. |

### Email

Email turns on when `SMTP_HOST`, `SMTP_FROM` and `APP_URL` are all set. Invites and admin-created reset links are then emailed, and sign-in gains "Forgot your password?". Without email, you copy those links and send them yourself. People can also opt in to email for their inbox notifications in their account settings; it is off by default. When public sign-up is open, new accounts get a link to confirm their email address (it works once and expires in 24 hours). Until they confirm, they can sign in and join workspaces by invite, but not create one. Accounts that join through an invite link, the first account and accounts that existed before count as confirmed, and an instance admin can mark anyone as confirmed at `/ceo`.

| Setting | What it does |
| --- | --- |
| `SMTP_HOST` | Mail server |
| `SMTP_FROM` | Sender, such as `smelp <smelp@example.com>` |
| `APP_URL` | Public address of this install, used in emailed links |
| `SMTP_PORT` | Defaults to `587` |
| `SMTP_USER`, `SMTP_PASSWORD` | Login, if the server needs one |
| `SMTP_SECURE` | `true` for TLS from the first byte. Defaults to on for port `465`. |
| `SMTP_REQUIRE_TLS` | `false` allows an unencrypted connection, for a local relay |

To check your settings, use **Send test email** at `/ceo`. Self-signed certificates on mail servers are rejected.

### Push notifications

People can turn on browser push notifications in their account settings, per browser. smelp then shows a system notification for mentions and assignments (each kind can be switched on or off), even with smelp in a background tab, and clicking it opens the item. There is nothing to configure: smelp makes its VAPID keys the first time someone turns push on and keeps them in the database, so back the database up and subscriptions keep working after a restore.

Browsers only allow push on HTTPS, or on `localhost` while trying smelp out, so put smelp behind HTTPS first (see above). smelp sends each notification through the browser's push service (Google's for Chrome and Edge, Mozilla's for Firefox, Apple's for Safari), so the server needs outbound HTTPS to the internet. Set `APP_URL` to an `https://` address so push services know whose notifications they carry.

### Sign in with OpenID Connect

OpenID Connect providers (Google, GitLab, Authentik, Keycloak and so on) can be added next to passwords, one or several. The first one turns on when `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `APP_URL` are all set, and the sign-in and sign-up pages then show a button. Without them, nothing changes.

| Setting | What it does |
| --- | --- |
| `OIDC_ISSUER_URL` | The provider's issuer address. smelp reads `/.well-known/openid-configuration` from it. It must be `https://`, except on this machine. |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | The client you registered with the provider |
| `APP_URL` | Public address of this install, shared with email |
| `OIDC_BUTTON_LABEL` | Text of the button. Defaults to `Sign in with SSO`. |

Register `APP_URL/api/auth/oidc/callback` as the redirect URI with your provider. smelp asks for the `openid email profile` scopes and uses the authorization code flow with PKCE.

To offer more providers, for example Authentik for staff and Google for contributors, list their ids in `OIDC_PROVIDERS` and give each the same settings with its id in the name. Ids use `a-z`, `0-9` and `-`, and a `-` becomes `_` in the setting names. Each gets its own button, in the order listed, after the one set up with the plain `OIDC_` settings (if any).

```sh
OIDC_PROVIDERS=authentik,google
OIDC_AUTHENTIK_ISSUER_URL=https://auth.example.com/application/o/smelp/
OIDC_AUTHENTIK_CLIENT_ID=...
OIDC_AUTHENTIK_CLIENT_SECRET=...
OIDC_AUTHENTIK_BUTTON_LABEL=Sign in with Authentik
OIDC_GOOGLE_ISSUER_URL=https://accounts.google.com
OIDC_GOOGLE_CLIENT_ID=...
OIDC_GOOGLE_CLIENT_SECRET=...
```

Register `APP_URL/api/auth/oidc/<id>/callback` for each of these, like `APP_URL/api/auth/oidc/google/callback`. A button label defaults to `Sign in with` and the id. Two providers can't share an issuer; the second one stays off, and the server log says why. Existing setups with only the plain `OIDC_` settings keep working unchanged, under the id `default`.

- **Existing accounts are linked by the person, never by email.** Someone who already has an account signs in with their password, opens Account, then Single sign-on, and presses "Link" with the provider's name. They go through the provider and come back with it attached to the account they were signed in to. The provider's email doesn't have to match, and nothing is guessed from it. From then on that sign-in finds the account by the provider's own id.
- **Signing in without a link:** a person with no linked account gets a new one only if public sign-up is open at `/ceo`, or they came through an invite link, or it's the first account on a new install (which becomes the admin). The provider must report a verified email (`email_verified` set to `true`) that no account uses. In every other case, including an email that already belongs to an account, they see the same message telling them to sign in with their password and link the provider, so it never says whether an email has an account.
- **Unlinking:** the account settings show each linked provider. One can be unlinked by someone who also has a password or another linked provider. People whose account was made through the provider have none yet, and can set one there or through a password reset.
- Logins in progress are kept in memory, like the rate limits, so a restart cancels any that are half done.
- Links belong to a provider's issuer, not its id. Changing an issuer to a different provider starts fresh. Existing links to the old one stop matching, and their owners can sign in with their password and link the new provider.

### Passkeys

Anyone can add passkeys on their account page, name them and delete them, and the sign-in page then offers "Sign in with a passkey". There is nothing to configure. Passkeys belong to the host name of `APP_URL` (or of the address people use, without it), so changing that host name stops existing passkeys from working, and people sign in another way and add new ones. Browsers only allow passkeys on HTTPS, or on `localhost` while trying smelp out.

A passkey is something you have, unlocked with a PIN or biometrics, so it counts as both factors: signing in with one doesn't ask for a two-factor code. Passwords, single sign-on and two-factor keep working alongside it.

## Using smelp from AI agents

Agents like Claude Code and Cursor, or any other MCP client, can work in smelp as you: search, read, create and update work items, and comment. They see and change only what you can.

Add your smelp address with `/mcp` added as an MCP server. Your account page shows it under API tokens. In Claude Code:

```sh
claude mcp add --transport http smelp https://smelp.example.com/mcp
```

The first time the agent connects, it opens a browser. Sign in to smelp if you aren't already, and allow the agent to work as you. It signs in with OAuth 2.1, so no token goes into a config file. Other clients that support MCP sign-in need only the URL too.

Set `APP_URL` to your public address, like `https://smelp.example.com`. Agents learn where to sign in from it, and the links to work items they get use it. Without it, smelp uses the address each request came in on, taking the scheme from `X-Forwarded-Proto` when `TRUST_PROXY=true`, so a proxy that handles HTTPS needs to set that header, as the nginx config above does.

Each agent you allow shows up in the API tokens list on your account page, marked "Signed in through OAuth". Revoking it signs the agent out right away. Its access lasts an hour at a time and renews by itself while the grant stands.

For a client without MCP sign-in, or a script, create a token on your account page under API tokens and send it as a header:

```sh
claude mcp add --transport http smelp https://smelp.example.com/mcp --header "Authorization: Bearer smelp_..."
```

Other clients take a URL and headers, usually in a JSON file shaped like this:

```json
{
  "mcpServers": {
    "smelp": {
      "url": "https://smelp.example.com/mcp",
      "headers": { "Authorization": "Bearer smelp_..." }
    }
  }
}
```

Agents name work items by their key, like `ABC-12`, and states and people by name. Revoking a token cuts its agent off right away.

## The smelp command line

`smelp` lists, creates and opens work items from a terminal, and `smelp start ABC-12` creates or switches to the item's git branch and moves it to In Progress. Each release has a single-file binary for Linux, macOS and Windows on [its GitHub release](https://github.com/jph-sw/smelp/releases/latest), named `smelp-<os>-<arch>`, with checksums in `SHA256SUMS`. On Linux (use `smelp-linux-arm64` on ARM):

```sh
curl -fLO https://github.com/jph-sw/smelp/releases/latest/download/smelp-linux-x64
curl -fLO https://github.com/jph-sw/smelp/releases/latest/download/SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
install -m 755 smelp-linux-x64 ~/.local/bin/smelp
smelp --version
```

On macOS, take `smelp-darwin-arm64` (Apple silicon) or `smelp-darwin-x64`, and check it with `shasum -a 256 --check --ignore-missing SHA256SUMS`. macOS blocks downloaded binaries that aren't notarized, so run `xattr -d com.apple.quarantine smelp-darwin-arm64` once. On Windows, download `smelp-windows-x64.exe`.

Then sign in with `smelp login --url https://smelp.example.com` and an API token from your account page, and run `smelp help` for the rest.

## Backup

Your data is a SQLite database, which includes photos, and a folder of attached files (`/data/attachments`), both on the `smelp-data` Docker volume.

smelp backs itself up every day at 03:00 UTC and keeps the newest 7 scheduled backups, removing older ones only after a new backup succeeds. An instance admin can change this on the instance admin page (`/ceo`): off, every hour, or every day at a chosen hour, and how many to keep. The same page shows when the last backup ran and whether it worked, and a failed backup is also logged. Scheduled backups are named `smelp-scheduled-<time>.sqlite` under `/data/backups`, on the same disk as your data, so copy them elsewhere as shown below.

Without shell access, an instance admin can press **Back up now** on `/ceo` and download any backup listed there. The database downloads as one `.sqlite` file, and a backup's attached files as a `.tar` you unpack beside it, which recreates its `.attachments` folder. Backing up from the page is limited to 5 times in 15 minutes.

### Copy backups to S3-compatible storage

To survive losing the server, smelp can upload every backup, scheduled or taken on `/ceo`, to a bucket on any S3-compatible service: AWS S3, Backblaze B2, Cloudflare R2, MinIO and so on. Fill in the endpoint, bucket, optional region and folder, and an access key under **Copy to S3-compatible storage** on `/ceo`, then press **Test connection**, which writes, lists and deletes a small file. The keys are never shown again, only whether they're set. Or set them on the server, which takes over from the page:

| Variable | What it is |
| --- | --- |
| `BACKUP_S3_BUCKET` | The bucket. Setting it turns copying on. |
| `BACKUP_S3_ENDPOINT` | The service's address, like `https://<account>.r2.cloudflarestorage.com`. Leave it unset for AWS. |
| `BACKUP_S3_REGION` | The bucket's region, for services that need one. |
| `BACKUP_S3_PREFIX` | A folder in the bucket, like `smelp/`. |
| `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | The key. It needs to put, list and delete objects. |

Each backup uploads as its `.sqlite` file, and its attached files as the same `.attachments.tar` the page downloads. Copies of scheduled backups are pruned to the same number to keep, and copies of backups taken by hand stay until you delete them. The page shows when the last copy was made and whether it worked, and a failed copy is also logged. To restore from a copy, download it next to the database and follow the steps below. Backups taken with `bun run backup` aren't uploaded.

To take one from the shell, which is also safe while smelp is running:

```sh
docker compose exec smelp bun run backup
```

It prints the backup's path, under `/data/backups`. If anything is attached, the files are saved in a folder beside it with the same name plus `.attachments`. **That's on the same disk as your data, so copy both somewhere else:**

```sh
docker compose cp smelp:/data/backups/smelp-2026-01-31T03-00-00-000Z.sqlite .
docker compose cp smelp:/data/backups/smelp-2026-01-31T03-00-00-000Z.sqlite.attachments .
```

Keep backups private, because they contain password hashes and two-factor secrets. Backups you take by hand are never removed automatically. Don't copy the database file directly while smelp is running, because the copy can be damaged.

## Restore

Stop smelp, restore, then start it again:

```sh
docker compose stop
docker compose run --rm smelp bun run restore /data/backups/smelp-2026-01-31T03-00-00-000Z.sqlite
docker compose start
```

If the backup is outside the container, such as on a new server, put it on the volume first:

```sh
docker compose run --rm -T smelp sh -c 'cat > /data/incoming.sqlite' < smelp-2026-01-31T03-00-00-000Z.sqlite
tar -C smelp-2026-01-31T03-00-00-000Z.sqlite.attachments -c . | docker compose run --rm -T smelp sh -c 'mkdir /data/incoming.sqlite.attachments && tar -x -C /data/incoming.sqlite.attachments'
docker compose run --rm smelp bun run restore /data/incoming.sqlite
docker compose up -d
```

If the backup has a `.attachments` folder beside it, restore brings those files back too. Backups from before attachments existed have none, so your current files, which that backup no longer refers to, are set aside in the same `.before-restore-…` folder rather than deleted. If you move a backup, move the folder with it, and restore warns if it's missing.

Your current database is set aside in `/data/backups`, and your current attached files in a hidden `.before-restore-…` folder inside the attachments folder, not deleted. Because that folder is used for the swap, `ATTACHMENTS_PATH` can safely be a mount point of its own. If any step fails, the restore is undone and says so. Files that no backup or row refers to are removed on start, once they're an hour old, so the set-aside folder is left alone but stray files from a crash are cleaned up. Restore refuses damaged files, and backups from a newer version of smelp. An older backup is fine, because it's brought up to date when smelp starts. If smelp crashed, restore waits 30 seconds after the crash before it will run.

## Upgrade

Back up, set `SMELP_VERSION` in `.env` to the new version, download that version's compose file, then pull it and restart:

```sh
docker compose exec smelp bun run backup
curl -fsSLO https://raw.githubusercontent.com/jph-sw/smelp/v0.20.0/compose.yaml
docker compose pull
docker compose up -d
```

Replace `v0.20.0` with the version you're upgrading to, and read its entry in [CHANGELOG.md](CHANGELOG.md) first. Each release is tested by upgrading a database from the release before it. You can skip versions.

If you build from source, check out the new version and build it instead of pulling:

```sh
docker compose exec smelp bun run backup
git fetch --tags
git checkout v0.20.0
docker compose up -d --build
```

Database changes run automatically when smelp starts, and they can't be undone. To go back, set the older version again, or check it out, and restore the backup you just took. `/ceo` shows which version is running.

## Logs and health

If something goes wrong, the logs show what failed. Routine errors, like a wrong password or an expired session, aren't logged.

```sh
docker compose logs smelp
```

`/api/status` checks that the database can be read. It returns `200` when it can and `503` when it can't, and Docker uses it to mark the container unhealthy. Point an uptime monitor at it if you use one.

## If you're locked out

An instance admin can create a password reset link for anyone at `/ceo`. If you're the only admin and you've lost your password:

```sh
docker compose exec smelp bun run admin:reset-link you@example.com
```

Add what it prints to your smelp address. It works once, for 24 hours.

If you turned on two-factor authentication and lost both your authenticator and your recovery codes, an admin can reset it at `/ceo`. If you're the only admin, add `--reset-two-factor` to the command above, which turns it off for that account as well.

## Stopping and removing

`docker compose down` stops smelp and keeps your data. **`docker compose down -v` deletes the volume, and with it all your data and any backups stored there.**

## Development

You need [Bun](https://bun.com) 1.3.10.

```sh
bun install
bun run dev
```

Open <http://localhost:5173>. The API runs on port 3000 and keeps its data in `./database.sqlite`.

| Command | What it does |
| --- | --- |
| `bun run test` | Runs the API tests on a temporary database, then the web app's tests in their own process |
| `bun run chore:check` | Formats and lints with Biome |
| `bun run typecheck` | Checks types in the API and the web app |
| `bun run migrate:new <name>` | Creates a new migration in `migrations/` |
| `bun run build:web && bun run start` | Runs the production build without Docker |

Without Docker, `PORT`, `DATABASE_PATH` and `WEB_DIST` set the port, the database file and the built web app's location, and `ATTACHMENTS_PATH` the attached files' folder.

### Releasing

1. Set the new version in `package.json`, and move the changes under it in `CHANGELOG.md`, with the date.
2. Run `bun run test:upgrade v0.19.0`, using the previous release's tag. It builds that version and this one in Docker, adds data to the old one, upgrades the same volume and checks nothing was lost. Add `--bun` to run them without Docker.
3. Merge to `main`, then tag that commit:

```sh
git tag -a v0.20.0 -m "smelp 0.20.0"
git push origin v0.20.0
```

4. Pushing the tag runs the Release workflow. It publishes the image as `0.20.0`, `0.20` and `latest`, creates the GitHub release with that version's section of `CHANGELOG.md` as its notes, and attaches the CLI binaries and their checksums. Run `gh run watch` and pick it to follow it until it's done. To publish an existing tag again, run `gh workflow run release.yml -f tag=v0.20.0`. That keeps the release's notes, replaces its binaries, and only moves `latest` when the tag is the newest release.

## License

[AGPL-3.0](LICENSE). If you run a modified version for others over a network, you have to offer them its source.
