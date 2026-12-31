# Architecture

| Part               | Role                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `packages/shared`  | Zod schemas, currency and country codes, and the permission matrix, used by the API and web |
| `packages/finance` | Money calculations: decimals, conversion, cash flow, totals. No database or interface code  |
| `apps/api`         | Fastify REST API under `/api/v1`, with Drizzle and PostgreSQL                               |
| `apps/web`         | React app: `app` (routes, layout), `components` (design system), `features` (pages), `lib`  |
| `e2e`              | Browser tests against the production build                                                  |

The browser reaches the API on its own origin: through the Vite proxy in development, and by the API serving the built app (`WEB_DIST`) or a reverse proxy in production.

## Interface

Every screen is designed for a phone. On a wider window the app stays one phone-wide column, so links from emails still work in any browser. Only a workbook uses the full width.

- **Tokens** for colors, corners, shadows and motion are in `apps/web/src/index.css`, for the light and the dark theme. Pages use their names (`bg-surface`, `text-muted`), never color values.
- **Building blocks** are in `components/ui.tsx`: buttons, fields, sheets that slide up (`Drawer`, `ConfirmDialog`), headings, meters, empty and loading states. Lists are a `panel rows`.
- **Brand:** forest green carries the main figure and main buttons, lime marks what is selected on dark ground. Typeface: Geist.
- Motion stops for people who ask their phone for less of it. Text and controls keep the contrast of WCAG AA, which the browser tests check on every page in both themes.

## API conventions

- Success is `{ data }`, and lists in pages add `meta: { page, pageSize, total }`. Errors are `{ error: { code, message, fields? } }`.
- Response schemas are allow-lists: a field that is not declared is never sent.
- `401` no session, `403` role too low, `404` missing or not yours, `422` invalid input, `429` too many requests.

## Sign-in security

- Passwords are hashed with Argon2id. Session cookies and emailed tokens are stored only as SHA-256 hashes.
- Sessions end after 7 idle days or 30 days in total. A password change ends the other sessions; a reset ends all of them.
- Emailed links work once: 24 hours for confirmation, 1 hour for a reset. Tokens sit in the URL fragment, so servers never log them.
- Sign-up, reset and sign-in answers do not reveal whether an email has an account.
- Requests that change data need the `X-Finora-Client: web` header and a matching `Origin`, which blocks cross-site requests.
- Password guesses and emails per address are counted in PostgreSQL, so those limits hold across servers. The general limits per IP address are kept in each API process.

- Changing or resetting a password sends an email to its owner.

## Protecting data

- **Who is asking is checked first,** in `preParsing`, before the body is read. `test/security.test.ts` takes every route from the API description and tries it without a session, from outside the workspace and as a viewer, so a new route without a guard fails the tests.
- **The log never holds the values of a query.** `lib/log.ts` keeps the text of a failed query, its error code and the table, without amounts, emails or hashes.
- **Limits:** a query may take 30 seconds and a request 2 minutes. A body may be 1 MB, or 5 MB of workbook.
- **Compression** is only for the files of the web app, written during the build. API answers are not compressed, because their size could then give away secrets in them.
- **Two-step sign-in** uses the codes of an authenticator app (RFC 6238). It is asked for only after the right password, and no session exists before that. Each code works once: using it raises `last_step` in the same statement that checks it. Ten guesses in 15 minutes and thirty a day are allowed. The app's key is encrypted with `SECRET_KEY`; recovery codes are stored as keyed hashes. A password reset by email does not turn it off.
- **Deleting an account** erases it, unlike other deletions, which only mark a record. `modules/erase.ts` lists the tables, and `test/privacy.test.ts` fails when a new table is missing or in the wrong order. Someone who shares a business has to delete it first.

## Speed

- `pnpm --filter @finora/api speed` measures the API with 100,000 entries over ten years, in a throwaway database, and fails when something is above its target.
- Balances are added up on every read. That stays quick because each account is summed by itself.
- The transaction list picks its page from an index first and only then looks up names.
- Net worth over time uses running totals per account, and `lastOn` finds the rate, price or total for a day by halving the list.
- Each page of the web app loads when it is first opened.

## Permissions

`packages/shared/src/permissions.ts` is the only definition. Routes with `:workspaceId` use `requireWorkspace(permission)`.

|                            | Viewer | Editor | Admin | Owner |
| -------------------------- | :----: | :----: | :---: | :---: |
| Read workspace and records |  yes   |  yes   |  yes  |  yes  |
| Write records              |        |  yes   |  yes  |  yes  |
| Change workspace, members  |        |        |  yes  |  yes  |
| Delete workspace           |        |        |       |  yes  |

Member management has a permission but no routes yet. The personal workspace is deleted only together with the account.

## Money rules

- Amounts are `NUMERIC(19,4)` in PostgreSQL, decimal.js in code and strings in JSON. Never floats; only chart pixels use them.
- **Balance** = opening balance + posted entries. It is calculated on every read and never stored, so it cannot drift.
- **Pending** entries are shown apart and are in no balance or total. A posted entry cannot have a future date.
- **Opening date:** entries before it are refused, because the opening balance already includes them.
- **Transfers** are two linked entries written together, and count as neither income nor expense. Across currencies both amounts are recorded; within one currency they must match, and a fee is a separate expense.
- **Refunds** lower expenses in their category. They are not income.
- **Liabilities** (credit cards) have a negative balance while money is owed. The overview shows money held and money owed separately.
- **Conversion** uses the latest rate on or before a date: the entry's own date for cash flow, today for balances. A rate entered the other way round is inverted. Rates are entered by hand.
- **A missing rate** is never treated as zero or 1:1. The amount is left out and the overview says which currency is affected.
- **Rounding** is half up, to the currency's decimals, after adding up. Net cash flow is income minus expenses as shown.
- **Main currency:** changing it converts totals again and never rewrites recorded amounts.

## Planning rules

- **Budget remaining** = budget - spending, where spending is expenses minus refunds. A budget repeats every month until it is changed; earlier months keep their amount.
- **Savings progress** = saved / target. Contributions only mark money as saved. They do not move it, so they are in no balance, income or expense. Savings cannot fall below zero.
- **Bills never record money by themselves.** Someone confirms each payment, and the bill and its expense are then saved together. A date can also be marked as already recorded, or skipped.
- Each due date can be handled once. Deleting the expense of a bill makes that date due again.
- Monthly bills keep their original day: one due on the 31st falls on the last day of shorter months.
- **Monthly cost** is an average: a yearly bill counts for one twelfth. It is not what is due this month.
- **Notifications** are worked out when someone opens the app: bills within their reminder time or overdue, budgets from 80%, and goals reached. Unread ones disappear when they no longer apply. Whoever turns on **Email me reminders** in Preferences also gets the new ones by email.

## Investments, assets and loans

- **Capital entries.** Buying or selling an investment or asset, and borrowing or repaying a loan, change what form your money has. In the account they are entries of kind `capital`: neither income nor expense. Only dividends (income), and interest and fees on a loan (expense), affect cash flow.
- **One owner.** These entries belong to their investment, asset or loan, are written with it in one database transaction, and can only be changed there.
- **Without an account:** any of them can be recorded without one, for things owned or owed before Finora.
- **Average cost:** a sale takes its share of the total cost, fees included. Gains on paper (value - cost), gains from sales and dividends are always shown apart. These are not tax figures.
- **Value of an investment** = units x latest price, from a price entered by hand or the last purchase or sale. There are no live prices. A split lowers older prices, so the value does not jump.
- **Value of an asset** = its latest valuation, or its cost.
- **Loans:** owed = opening amount + borrowed - repaid, plus corrections. It can never go below zero on any day. The suggested interest and the payoff date are estimates.
- **Net worth** = accounts + investments + assets - credit cards - loans. Each past month uses the prices and exchange rates of its last day.

## Businesses and invoices

- **A business is a workspace** of kind `business`, with its own accounts, categories and totals. Nothing is added up across workspaces. Routes under `/business`, `/contacts` and `/invoices` use `requireBusiness` after `requireWorkspace`.
- **Owner's money** put into or taken out of a business has the kind `contribution` or `withdrawal`: neither income nor expense. The other side, in the personal workspace, is recorded separately.
- **Invoice totals:** each line is rounded, then tax is worked out once per rate on the sum of its lines. Prices are before tax. A discount is a line with a negative price.
- **Life of an invoice to a customer:** a draft can change. Issuing gives it the next number, copies both parties' details and makes it final. After that it can only be paid or made void, and it keeps its number.
- **Numbers** are handed out while the business row is locked, in the transaction that issues the invoice, so there are no repeats or gaps. Changing the next number by hand can leave a gap.
- **Invoices from suppliers** count as owed at once, and can change until they have a payment. The same number from the same supplier is refused.
- **Income and expenses follow payments, not invoices.** A payment and its account entry are saved together, and the entry can only be changed from the invoice. Payments never exceed the total.
- **Tax** is part of the payment, so income and expenses include it. Sales, purchases and tax by invoice date are shown apart, on Home.
- **Net worth** of a business adds unpaid invoices to customers and takes off unpaid ones from suppliers. Void invoices are left out of past months too.
- Invoices are not certified for any tax authority.

## Spreadsheets

- **Engine:** formulas, formatting and Excel files are handled by [IronCalc](https://www.ironcalc.com) (MIT or Apache 2.0), which runs as WebAssembly in the browser and is loaded only when a workbook opens. The grid is ours: `features/sheet-grid.tsx` draws only the cells on screen. The content security policy therefore allows `'wasm-unsafe-eval'`, which permits WebAssembly but not JavaScript `eval`. Its licence is served at `/licenses/ironcalc.txt`.
- **Storage:** a workbook is one Excel file (.xlsx) in the database, so it stays readable without Finora. The server checks its size and that it looks like an Excel file, but never opens it.
- **Records are read only.** "Add records" makes a sheet with a reserved name, such as `Finora Transactions`, and fills it from `GET /workbooks/records`. It is filled again each time the workbook opens, and with Refresh. Nothing in a sheet is ever sent back to accounts or transactions.
- A missing exchange rate leaves an empty cell. Record sheets hold up to 20,000 rows, the newest ones, and say so when rows were left out.
- Spreadsheet arithmetic uses ordinary floating-point numbers, as Excel does. The exact decimal rules above apply to the app's own totals, not to formulas.
- **Text stays text:** descriptions, CSV cells and names from records are never run as formulas. CSV downloads put an apostrophe before text that another program might run.
- **Saving:** changes are saved 1.5 seconds after the last one, naming the version they started from. If someone else saved first, nothing is overwritten: the person can download their copy and open the latest one. Two people cannot edit at the same moment.
- **Versions:** while someone works, the previous content is kept every ten minutes (the last 50), plus up to 100 named versions. Restoring keeps the present content first.
- Limits: 5 MB per workbook, 200 workbooks and 500 MB per workspace. Charts, images and macros in imported files are left out.

## Reports

- **One form for all:** `GET /reports/:kind` returns titled tables with typed columns. The page, Excel, CSV and print all draw that answer, so they cannot disagree. The figures come from `packages/finance` and match Home, Net worth and the invoice summary; tests compare them.
- **Totals** are added up before rounding, as on Home. With several currencies, rows can therefore differ from their total by a cent.
- A period that is not over yet ends today and is compared with the same days of the period before. Up to two years are shown by month, longer periods by year.
- **Cash flow** covers all accounts together, with cards as negative. It starts and ends at real balances. What moves do not explain is shown as "Exchange rates". If a currency lacks a rate on any day needed, it is left out of every line and named.
- **Tax figures** split invoice tax by rate and list income, gains from sales, dividends and loan interest. They are not a tax return.
- **PDF** is made by the browser's print dialog, which handles every language and currency sign. **Excel** files are made in the browser, with real numbers and dates.

## Insights, forecast and rules

- **How a month was used** is judged in `packages/finance/src/habits.ts`: the first rule that applies decides, from spending above income down to using money wisely. Money put into investments, assets and loans is not spending. Only personal workspaces show it.
- **Nothing leaves Finora.** All of this is fixed arithmetic in `packages/finance` on the workspace's own records. No AI service is involved.
- **Category rules** look for text in a description, ignoring capitals and accents. The longest text that fits wins. The entry form fills in the category and says which rule did it; the person can pick another. Rules never replace a category that is already set.
- **Earlier entries** are changed only after someone confirms the list. The request names each entry with the category that was shown, so a rule edited meanwhile changes nothing unseen. Every change is in the audit log. Entries of invoices, investments, assets and loans are left out.
- **Usual** means the median of up to six full months, and needs at least three. An alert needs a category at more than 1.5 times its usual month, or an expense of the last 14 days at three times the median of its category, and at least 5% of a usual month's spending. The same amount, description, account and day twice is a possible duplicate.
- **The low-balance alert** needs at least one account and a rate for every currency; otherwise the balance is not really known.
- **The forecast is a projection.** It is never stored and is in no balance, total or report. It starts from today's balances and adds open bills, open invoices, pending entries, income that came exactly once in each of the last three full months, and everyday spending: the median of those months without bills and invoices. Overdue customer invoices are named but not counted. Loan payments, transfers to investments and other planned purchases count only when they are entered as a bill or a pending entry. Future amounts use today's exchange rate.

### Changing records safely

- Creating a transaction or transfer, paying a bill or adding to a goal needs an `Idempotency-Key` header. A repeat with the same key returns the first result for a week.
- Edits and deletions name the `version` they started from. If the record has changed since, they get `409 VERSION_CONFLICT`.
- Paying a bill locks the bill, then the account. Investments, assets, loans and invoices are also locked before the account. Code that needs both locks keeps that order.
- Writing an entry locks its accounts, so an account cannot be archived or deleted at the same moment.
- Only an account with a zero balance and nothing pending can be archived. Its entries are then frozen until it is restored.
- An account's type and currency are fixed. Deleted accounts, transactions and transfers are kept in the database, marked as deleted, until their owner deletes the whole account.

## Adding a module

1. Schemas in `packages/shared`, tables in `schema.ts`, then `pnpm db:generate` and read the SQL.
2. Routes in `apps/api/src/modules`, registered in `app.ts`, with tests for roles and other workspaces.
3. Pages in `apps/web/src/features`, a route in `router.tsx` and a menu entry in `layout.tsx`.
4. A browser test, and updated docs.

## Roadmap

1. **Foundation: built**
2. **Financial core: built**
3. **Planning: built**
4. **Assets and liabilities: built**
5. **Business: built**
6. **Spreadsheets: built**
7. **Reports: built**
8. **Insights and automation: built**, without any outside AI service
9. **Security and optimization: built**
10. **Deployment: built and tested on one computer.** Not online yet: see [Running Finora on a server](deployment.md)
