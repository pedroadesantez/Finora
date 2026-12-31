# Running Finora on a server

One Node.js program serves both the web app and the API. It needs PostgreSQL, a mail server, and a reverse proxy that adds https.

## What you need

- A server with Node.js 22.12 or newer and the PostgreSQL 16+ programs
- A PostgreSQL 16+ database, on the same server or elsewhere
- A web address, such as `finora.example.com`, that points to the server
- An account with a mail service that offers SMTP. Without email nobody can confirm an account

## Build the release

On a computer with the project:

```sh
pnpm install
pnpm release         # writes release/
pnpm release:check   # needs the local database, Chrome and openssl; takes about a minute
```

`release/` holds everything the server needs, and its `RELEASE` file names the version. One part, the password hashing, is compiled for one kind of computer, so **build the release on the same operating system and processor as the server**. For a Linux server, build on Linux.

`release:check` starts the release in production mode behind https with a test mail server. It signs up in Chrome, saves a backup, restores it into another database and signs in there.

## Install

1. Create the database and a role that owns it:

   ```sql
   CREATE ROLE finora LOGIN PASSWORD 'a long random password';
   CREATE DATABASE finora OWNER finora ENCODING 'UTF8' TEMPLATE template0;
   ```

2. Copy `release/` to the server, for example to `/opt/finora`.
3. Copy `.env.example` to `.env` in that folder and fill it in. Only the user that runs Finora should be able to read it.
4. Create the tables, then start Finora. Run both from the release folder:

   ```sh
   node apps/api/dist/migrate.js
   node apps/api/dist/server.js
   ```

Finora refuses to start in production without an `https` address, a mail server and a `SECRET_KEY`.

### Keep it running

Use whatever your server has for this. An example for systemd, in `/etc/systemd/system/finora.service`:

```ini
[Unit]
Description=Finora
After=network-online.target

[Service]
User=finora
WorkingDirectory=/opt/finora
ExecStart=/usr/bin/node apps/api/dist/server.js
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

### Add https

The proxy must pass on the `Host` header and set `X-Forwarded-For`. With Caddy, which also gets the certificate, the whole configuration is:

```
finora.example.com {
	reverse_proxy 127.0.0.1:4000
}
```

With nginx, also allow larger requests, because a spreadsheet can be 5 MB: `client_max_body_size 8m;`, and longer answers, because deleting an account with a very long history can take a minute: `proxy_read_timeout 120s;`.

`TRUST_PROXY_HOPS` is the number of proxies in front of Finora: 1 for the setup above, 2 with a service such as Cloudflare before it. If it is too high, visitors can fake their address and get around the sign-in limits. If it is too low, all visitors share one limit.

The systemd, Caddy and nginx examples have not been run as part of this project. Everything else on this page is covered by `pnpm release:check` on the computer it runs on.

## Settings

| Name               | Meaning                                                                          |
| ------------------ | -------------------------------------------------------------------------------- |
| `DATABASE_URL`     | The database. Add `?sslmode=verify-full` when it is on another computer          |
| `APP_ORIGIN`       | The address people open                                                          |
| `API_HOST`         | `127.0.0.1`, so that only the proxy reaches Finora                               |
| `API_PORT`         | The port the proxy passes requests to                                            |
| `TRUST_PROXY_HOPS` | Number of proxies in front, see above                                            |
| `WEB_DIST`         | `apps/web/dist`                                                                  |
| `SECRET_KEY`       | Encrypts the keys of authenticator apps. Make one with `openssl rand -base64 32` |
| `SMTP_URL`         | The mail server. Use `smtps://`, or `smtp://…?requireTLS=true`                   |
| `BREVO_API_KEY`    | Sends email through Brevo over https instead of `SMTP_URL`                       |
| `SIGN_UP_EMAILS`   | Who may create an account, separated by commas. Empty means everyone             |
| `MAIL_FROM`        | Sender. Your mail service must allow it, or messages end up as spam              |
| `LOG_LEVEL`        | `info` logs every request, with the visitor's address; `warn` only problems      |

## Free hosting for one person

`render.yaml` runs Finora on Render's free plan, with the records in a free Neon database and email through Brevo.

1. **Neon:** create a project in Frankfurt. Copy the connection string with **connection pooling off**, because updates of the tables need a direct connection.
2. **Brevo:** confirm your own address as a sender, and create an API key (not an SMTP key).
3. **Render:** choose **New → Blueprint** and this repository. It asks for four values: `DATABASE_URL`, `BREVO_API_KEY`, `MAIL_FROM` (`Finora <your address>`) and `SIGN_UP_EMAILS` (your address, so that nobody else can create an account).
4. Copy `SECRET_KEY` from Render's settings to a safe place.

Render stops a free service after 15 minutes without visitors, and the next visit takes about a minute. It also blocks the ports of SMTP, which is why email goes over https. Every push to `main` puts the new version online.

**Reminders by email** need a running server at about 8 in the morning. `.github/workflows/reminders.yml` wakes it three times, in UTC, in case GitHub is late or skips a turn; Finora still emails once a day. Change its address and times to your own. GitHub stops such timers after 60 days without a change in a public repository, and one click on its **Actions** page starts them again. A server that never sleeps does not need the file.

A backup is one command on your own computer, with `DATABASE_URL` set to the Neon address. Neon keeps only a few hours of history on its free plan, so make backups regularly.

## Backups

```sh
node scripts/backup.mjs /var/backups/finora 30
```

This saves the whole database, spreadsheets included, to one file, checks that it can be read, and keeps the newest 30. Run it every day with cron or a systemd timer, and have the server tell you when it fails: it then ends with an error code.

- **The files are not encrypted** and hold everyone's finances. Copy them to another place, encrypted, or they are lost together with the server.
- Keep `.env` somewhere safe as well, but not next to the backups. It is not in the backup, and without its `SECRET_KEY` nobody with two-step sign-in can sign in after a restore.
- A deleted account is still in older backups until they are replaced. After restoring one, delete those people again: the log has the line `An account was deleted` with their `userId`.
- `pg_dump` must not be older than the database server. Set `PG_BIN` to choose a version.

### Restore

1. Create a new, empty database and point `DATABASE_URL` in `.env` at it.
2. `node scripts/restore.mjs /var/backups/finora/finora-….dump`
3. `node apps/api/dist/migrate.js`, in case the backup is from an older version.
4. Start Finora and sign in.

It either restores everything or nothing, and refuses a database that already has tables. Try a restore now and then: a backup is only proven by one.

## Update to a new version

1. Save a backup.
2. Put the new release in a new folder and copy `.env` into it.
3. Stop Finora, run `node apps/api/dist/migrate.js` in the new folder, and start it from there.

Updates to the database only go forward. To go back to an older version after one, restore the backup from step 1; what was recorded since then is lost.

## Watch it

- `GET /api/v1/health` answers when the program runs, `GET /api/v1/health/ready` when it also reaches the database.
- The log is written as JSON lines. `"level":50` is an error. It holds visitors' addresses, but no amounts, emails or passwords.
- An email the mail server does not take is tried three more times within about six minutes. After that the log has an error, and the person can ask for another one.
- The general limit of requests per visitor is counted in each process. Sign-in limits are kept in the database.

## When someone cannot sign in

Someone who lost both their phone and their recovery codes needs your help. Anyone could claim that, so first make sure by another way that it is really them. Then turn two-step sign-in off for that person in the database:

```sql
DELETE FROM two_step WHERE user_id = (SELECT id FROM users WHERE email = 'person@example.com');
```

## Before you open it to others

- [ ] `https` works and the plain `http` address leads to it
- [ ] The database cannot be reached from the internet
- [ ] A confirmation email arrives, and not as spam
- [ ] A backup runs every day, is copied elsewhere, and was restored once
- [ ] Something tells you when `/api/v1/health/ready` fails
- [ ] You have a privacy notice. People can delete their own account in Settings
