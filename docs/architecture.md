# Architecture

| Part              | Role                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------- |
| `packages/shared` | Zod schemas, currency and country codes, and the permission matrix, used by the API and web |
| `apps/api`        | Fastify REST API under `/api/v1`, with Drizzle and PostgreSQL                               |
| `apps/web`        | React app: `app` (routes, layout), `components` (design system), `features` (pages), `lib`  |
| `e2e`             | Browser tests against the production build                                                  |

The browser reaches the API on its own origin: through the Vite proxy in development, and by the API serving the built app (`WEB_DIST`) or a reverse proxy in production.

## API conventions

- Success is `{ data }`. Errors are `{ error: { code, message, fields? } }`.
- Response schemas are allow-lists: a field that is not declared is never sent.
- `401` no session, `403` role too low, `404` missing or not yours, `422` invalid input, `429` too many requests.

## Sign-in security

- Passwords are hashed with Argon2id. Session cookies and emailed tokens are stored only as SHA-256 hashes.
- Sessions end after 7 idle days or 30 days in total. A password change ends the other sessions; a reset ends all of them.
- Emailed links work once: 24 hours for confirmation, 1 hour for a reset. Tokens sit in the URL fragment, so servers never log them.
- Sign-up, reset and sign-in answers do not reveal whether an email has an account.
- Requests that change data need the `X-Finora-Client: web` header and a matching `Origin`, which blocks cross-site requests.
- Password guesses and emails per address are counted in PostgreSQL, so those limits hold across servers. The general limits per IP address are kept in each API process.

## Permissions

`packages/shared/src/permissions.ts` is the only definition. Routes with `:workspaceId` use `requireWorkspace(permission)`.

|                            | Viewer | Editor | Admin | Owner |
| -------------------------- | :----: | :----: | :---: | :---: |
| Read workspace and records |  yes   |  yes   |  yes  |  yes  |
| Write records              |        |  yes   |  yes  |  yes  |
| Change workspace, members  |        |        |  yes  |  yes  |
| Delete workspace           |        |        |       |  yes  |

Member management and workspace deletion have permissions but no routes yet.

## Money rules, from Phase 2

- Amounts are `NUMERIC(19,4)` in PostgreSQL, decimal.js in code and strings in JSON. Never floats.
- Balance = opening balance + posted transactions. Pending ones are shown separately.
- A transfer is two linked entries in one database transaction and counts as neither income nor expense.
- A refund reduces spending in its original category.
- Entries keep their original currency. Combined totals use the dated exchange rate and flag missing ones.
- Changing a workspace's main currency must re-convert totals and never rewrite recorded amounts.

## Adding a module

1. Schemas in `packages/shared`, tables in `schema.ts`, then `pnpm db:generate` and read the SQL.
2. Routes in `apps/api/src/modules`, registered in `app.ts`, with tests for roles and other workspaces.
3. Pages in `apps/web/src/features`, a route in `router.tsx` and a menu entry in `layout.tsx`.
4. A browser test, and updated docs.

## Roadmap

1. **Foundation: built**
2. Financial core
3. Planning
4. Assets and liabilities
5. Business
6. Spreadsheet
7. Reports
8. AI and automation
9. Security and optimization
10. Deployment
