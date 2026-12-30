# Database

Defined in `apps/api/src/db/schema.ts`; migrations are the SQL files in `apps/api/drizzle`. Never edit a migration that has been applied: generate a new one.

| Table                     | Holds                                            | Rules worth knowing                                                                        |
| ------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `users`                   | People who can sign in                           | Unique lowercase email; soft deletion                                                      |
| `user_settings`           | Theme, formats, time zone, week start            | One row per user                                                                           |
| `sessions`                | Signed-in devices                                | Token hash only; expired rows are purged hourly                                            |
| `auth_tokens`             | Emailed links                                    | Token hash only; `used_at` makes them single-use                                           |
| `two_step`                | Two-step sign-in of a person                     | On once `confirmed_at` is set; `secret` is encrypted with `SECRET_KEY`                     |
| `recovery_codes`          | Codes for signing in without the phone           | Keyed hash only; `used_at` makes them single-use                                           |
| `auth_throttles`          | Attempt counters                                 | Hashed keys; purged hourly                                                                 |
| `workspaces`              | A set of financial records                       | One active personal workspace per user; soft deletion                                      |
| `workspace_memberships`   | Who may use a workspace, and as what             | Unique per person and workspace; at most one owner                                         |
| `audit_logs`              | Who changed what                                 | Written in the same database transaction as the change; no secrets                         |
| `account_types`           | Reference list with a class: asset or liability  | Filled by migrations; must match `ACCOUNT_TYPES`                                           |
| `accounts`                | Bank accounts, cash, cards                       | No stored balance; soft deletion; `version`                                                |
| `categories`              | Groups for income and expenses                   | Unique name per kind, ignoring case                                                        |
| `category_rules`          | Text that chooses a category                     | One per text and kind; removed with its category                                           |
| `transactions`            | Every entry, signed by its effect on the account | Foreign keys include workspace and currency; checks tie the sign to the kind               |
| `transfers`               | Links two transactions                           | At most one entry out and one in                                                           |
| `exchange_rates`          | Rates entered by hand                            | One per pair and day                                                                       |
| `budgets`                 | Monthly amount per category                      | A row counts from its month until a later row; a null amount ends it                       |
| `savings_goals`           | What someone saves for                           | Soft deletion; `version`                                                                   |
| `goal_contributions`      | Money set aside or taken back                    | Signed; never moves an account balance                                                     |
| `bills`                   | Bills and subscriptions, told apart by `kind`    | Due dates are calculated from `first_due`, never stored                                    |
| `bill_payments`           | Due dates that were paid or skipped              | One per bill and date, and one per transaction                                             |
| `notifications`           | One person's messages                            | One per event; holds facts, not text                                                       |
| `investments`             | What someone invests in                          | Units, cost, value and gains are calculated, never stored                                  |
| `investment_transactions` | Purchases, sales, dividends, splits              | `transaction_id` links the account entry, if any                                           |
| `investment_prices`       | Prices entered by hand                           | One per investment and day                                                                 |
| `assets`                  | Things of value, with cost and sale              | Sale date and price are set together                                                       |
| `asset_valuations`        | Estimates of what an asset is worth              | One per asset and day                                                                      |
| `loans`                   | Debts other than credit cards                    | `amount` is what was owed on `starts_on`                                                   |
| `loan_entries`            | Payments, extra borrowing, corrections           | Principal and interest have separate account entries                                       |
| `businesses`              | What a business prints on invoices               | One row per business workspace; holds the next invoice number                              |
| `contacts`                | Customers and suppliers                          | One contact can be both; archived once it has invoices                                     |
| `invoices`                | Invoices to customers and from suppliers         | Totals are stored with the lines they come from; `parties` is a copy from the day of issue |
| `invoice_lines`           | What was sold or bought                          | Replaced as a whole on every edit                                                          |
| `invoice_payments`        | Full or partial payments                         | `transaction_id` links the account entry, if any                                           |
| `workbooks`               | Spreadsheets                                     | One Excel file per row, in `content`; soft-deleted                                         |
| `workbook_versions`       | Earlier content of a workbook                    | No name means Finora kept it by itself; only the last 50 of those stay                     |
| `idempotency_keys`        | Create requests already handled                  | Purged after a week                                                                        |

Every financial table has a required `workspace_id` and is only read through a checked membership. The foreign keys of `transactions` include the workspace, so the database itself refuses an entry that points at another workspace's account, category or transfer.

`transactions.party` is who was paid or who paid, as free text. `categories.purpose` says what spending is for (`need`, `want`, `future`), and is empty until someone decides.

`transactions` has `investment_id`, `asset_id`, `loan_id` and `invoice_id`. An entry of kind `capital` has exactly one of the first three, and no entry has more than one owner.
