# Finora

Personal and business finances in one place. Built so far: sign-in, profile, settings and personal workspaces (phase 1), accounts, transactions, transfers, categories, exchange rates and the overview (phase 2), budgets, savings goals, bills, subscriptions, the calendar and notifications (phase 3), investments, assets, loans and net worth (phase 4), businesses with contacts, invoices and payments (phase 5), spreadsheets with formulas, versions, and Excel and CSV files (phase 6), reports on income, cash flow, net worth and tax (phase 7), and insights, a cash flow forecast, spending alerts and category rules (phase 8). Phase 9 reviewed security and speed. See [the roadmap](docs/architecture.md#roadmap).

## Set up

You need Node.js 22.12+, pnpm 10 and the PostgreSQL 16+ programs. PostgreSQL does not have to be running.

```sh
pnpm install
pnpm db:setup     # private database in .local/pgdata on port 5433, and a .env file
pnpm db:migrate   # create or update the tables
pnpm dev          # http://localhost:5173
```

`db:setup` never connects to another PostgreSQL server and never overwrites `.env`. If it cannot find PostgreSQL, set `PG_BIN` to the folder with `initdb`. To use another port, set `FINORA_PG_PORT`.

To use your own server instead, copy `.env.example` to `.env` and fill in the two database addresses.

In development no email is sent. Messages, with their links, are printed in the terminal and saved in `.local/outbox`.

## Commands

| Command                | What it does                                                               |
| ---------------------- | -------------------------------------------------------------------------- |
| `pnpm dev`             | Starts the local database, the API (port 4000) and the web app (port 5173) |
| `pnpm db:stop`         | Stops the local database, which otherwise keeps running                    |
| `pnpm db:generate`     | Writes a new SQL migration after a change to `apps/api/src/db/schema.ts`   |
| `pnpm test`            | Unit and API tests                                                         |
| `pnpm test:e2e`        | Browser tests in installed Chrome; run `pnpm build` first                  |
| `pnpm typecheck`       | Checks types                                                               |
| `pnpm lint`            | Checks code rules and formatting (`pnpm format` fixes formatting)          |
| `pnpm build`           | Builds `apps/api/dist` and `apps/web/dist`                                 |
| `pnpm release`         | Builds `release/`, a folder that runs on a server                          |
| `pnpm release:check`   | Runs that folder in production mode, with a backup and restore             |
| `pnpm backup <folder>` | Saves the database to a file                                               |
| `pnpm restore <file>`  | Puts a backup into an empty database                                       |

Tests create databases named `finora_test_*` and drop them afterwards. They never use `finora_dev`.

## Environment variables

| Name                   | Meaning                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------- |
| `NODE_ENV`             | `development`, `test` or `production`                                                  |
| `DATABASE_URL`         | Database the app uses                                                                  |
| `TEST_DATABASE_URL`    | Connection the tests use to create databases. The role needs `CREATEDB`                |
| `APP_ORIGIN`           | Address people open. Must be `https` in production                                     |
| `API_HOST`, `API_PORT` | Where the API listens. The Vite proxy expects `127.0.0.1:4000`                         |
| `LOG_LEVEL`            | `fatal` to `trace`, or `silent`                                                        |
| `TRUST_PROXY_HOPS`     | Reverse proxies in front of the API. A wrong value lets visitors fake their IP         |
| `WEB_DIST`             | Folder of the built web app, when the API should serve it                              |
| `SECRET_KEY`           | Encrypts the keys of authenticator apps. Required in production, 32 characters or more |
| `SMTP_URL`             | Mail server. Required in production                                                    |
| `MAIL_FROM`            | Sender of the emails                                                                   |
| `OUTBOX_DIR`           | Where development emails are saved. Defaults to `.local/outbox`                        |

## Documentation

- [Architecture, permissions and roadmap](docs/architecture.md)
- [Database](docs/database.md)
- [Running it on a server, backups and updates](docs/deployment.md)
- [User guide](docs/user-guide.md)
- [Android app](docs/android.md)
- API reference: <http://localhost:4000/api/docs> while `pnpm dev` runs. It is generated from the schemas and is off in production.
