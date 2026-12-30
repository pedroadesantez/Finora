CREATE INDEX "loan_entries_principal_idx" ON "loan_entries" USING btree ("principal_transaction_id") WHERE "loan_entries"."principal_transaction_id" is not null;--> statement-breakpoint
CREATE INDEX "loan_entries_interest_idx" ON "loan_entries" USING btree ("interest_transaction_id") WHERE "loan_entries"."interest_transaction_id" is not null;--> statement-breakpoint
CREATE INDEX "transactions_investment_idx" ON "transactions" USING btree ("investment_id") WHERE "transactions"."investment_id" is not null;--> statement-breakpoint
CREATE INDEX "transactions_asset_idx" ON "transactions" USING btree ("asset_id") WHERE "transactions"."asset_id" is not null;--> statement-breakpoint
CREATE INDEX "transactions_loan_idx" ON "transactions" USING btree ("loan_id") WHERE "transactions"."loan_id" is not null;--> statement-breakpoint
CREATE INDEX "transactions_invoice_idx" ON "transactions" USING btree ("invoice_id") WHERE "transactions"."invoice_id" is not null;