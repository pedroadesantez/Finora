CREATE TYPE "public"."asset_type" AS ENUM('property', 'vehicle', 'electronics', 'jewelry', 'collectible', 'other');--> statement-breakpoint
CREATE TYPE "public"."investment_entry_kind" AS ENUM('buy', 'sell', 'dividend', 'split');--> statement-breakpoint
CREATE TYPE "public"."investment_type" AS ENUM('stock', 'fund', 'bond', 'crypto', 'pension', 'other');--> statement-breakpoint
CREATE TYPE "public"."loan_entry_kind" AS ENUM('payment', 'borrow', 'correction');--> statement-breakpoint
CREATE TYPE "public"."loan_type" AS ENUM('mortgage', 'car', 'student', 'personal', 'other');--> statement-breakpoint
ALTER TYPE "public"."entry_kind" ADD VALUE 'capital';--> statement-breakpoint
CREATE TABLE "asset_valuations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"valued_on" date NOT NULL,
	"value" numeric(19, 4) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_valuations_day_key" UNIQUE("asset_id","valued_on"),
	CONSTRAINT "asset_valuations_not_negative" CHECK ("asset_valuations"."value" >= 0)
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type" "asset_type" NOT NULL,
	"currency" char(3) NOT NULL,
	"acquired_on" date NOT NULL,
	"cost" numeric(19, 4) NOT NULL,
	"sold_on" date,
	"sale_price" numeric(19, 4),
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "assets_identity" UNIQUE("id","workspace_id"),
	CONSTRAINT "assets_cost_positive" CHECK ("assets"."cost" > 0),
	CONSTRAINT "assets_sale_complete" CHECK (("assets"."sold_on" is null) = ("assets"."sale_price" is null)),
	CONSTRAINT "assets_sale_after_purchase" CHECK ("assets"."sold_on" >= "assets"."acquired_on")
);
--> statement-breakpoint
CREATE TABLE "investment_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"investment_id" uuid NOT NULL,
	"price_date" date NOT NULL,
	"price" numeric(20, 8) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investment_prices_day_key" UNIQUE("investment_id","price_date"),
	CONSTRAINT "investment_prices_not_negative" CHECK ("investment_prices"."price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "investment_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"investment_id" uuid NOT NULL,
	"kind" "investment_entry_kind" NOT NULL,
	"occurred_on" date NOT NULL,
	"quantity" numeric(24, 10),
	"amount" numeric(19, 4),
	"fees" numeric(19, 4) DEFAULT '0' NOT NULL,
	"note" text,
	"transaction_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investment_transactions_complete" CHECK (("investment_transactions"."kind" = 'dividend') = ("investment_transactions"."quantity" is null) and ("investment_transactions"."kind" = 'split') = ("investment_transactions"."amount" is null)),
	CONSTRAINT "investment_transactions_positive" CHECK ("investment_transactions"."quantity" > 0 and "investment_transactions"."amount" > 0 and "investment_transactions"."fees" >= 0)
);
--> statement-breakpoint
CREATE TABLE "investments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"symbol" text,
	"type" "investment_type" NOT NULL,
	"currency" char(3) NOT NULL,
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "investments_identity" UNIQUE("id","workspace_id")
);
--> statement-breakpoint
CREATE TABLE "loan_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"loan_id" uuid NOT NULL,
	"kind" "loan_entry_kind" NOT NULL,
	"occurred_on" date NOT NULL,
	"principal" numeric(19, 4) NOT NULL,
	"interest" numeric(19, 4) DEFAULT '0' NOT NULL,
	"note" text,
	"principal_transaction_id" uuid,
	"interest_transaction_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_entries_direction" CHECK (case "loan_entries"."kind" when 'payment' then "loan_entries"."principal" <= 0 and "loan_entries"."interest" >= 0 and "loan_entries"."principal" <> "loan_entries"."interest" when 'borrow' then "loan_entries"."principal" > 0 and "loan_entries"."interest" = 0 else "loan_entries"."principal" <> 0 and "loan_entries"."interest" = 0 end)
);
--> statement-breakpoint
CREATE TABLE "loans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type" "loan_type" NOT NULL,
	"lender" text,
	"currency" char(3) NOT NULL,
	"amount" numeric(19, 4) NOT NULL,
	"starts_on" date NOT NULL,
	"yearly_rate" numeric(7, 4),
	"monthly_payment" numeric(19, 4),
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "loans_identity" UNIQUE("id","workspace_id"),
	CONSTRAINT "loans_amounts_positive" CHECK ("loans"."amount" > 0 and "loans"."monthly_payment" > 0),
	CONSTRAINT "loans_rate_range" CHECK ("loans"."yearly_rate" between 0 and 100)
);
--> statement-breakpoint
ALTER TABLE "transactions" DROP CONSTRAINT "transactions_amount_direction";--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "investment_id" uuid;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "asset_id" uuid;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "loan_id" uuid;--> statement-breakpoint
ALTER TABLE "asset_valuations" ADD CONSTRAINT "asset_valuations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_valuations" ADD CONSTRAINT "asset_valuations_asset_fk" FOREIGN KEY ("asset_id","workspace_id") REFERENCES "public"."assets"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_prices" ADD CONSTRAINT "investment_prices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_prices" ADD CONSTRAINT "investment_prices_investment_fk" FOREIGN KEY ("investment_id","workspace_id") REFERENCES "public"."investments"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_transactions" ADD CONSTRAINT "investment_transactions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_transactions" ADD CONSTRAINT "investment_transactions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_transactions" ADD CONSTRAINT "investment_transactions_investment_fk" FOREIGN KEY ("investment_id","workspace_id") REFERENCES "public"."investments"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_transactions" ADD CONSTRAINT "investment_transactions_transaction_fk" FOREIGN KEY ("transaction_id","workspace_id") REFERENCES "public"."transactions"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_entries" ADD CONSTRAINT "loan_entries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_entries" ADD CONSTRAINT "loan_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_entries" ADD CONSTRAINT "loan_entries_loan_fk" FOREIGN KEY ("loan_id","workspace_id") REFERENCES "public"."loans"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_entries" ADD CONSTRAINT "loan_entries_principal_fk" FOREIGN KEY ("principal_transaction_id","workspace_id") REFERENCES "public"."transactions"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_entries" ADD CONSTRAINT "loan_entries_interest_fk" FOREIGN KEY ("interest_transaction_id","workspace_id") REFERENCES "public"."transactions"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assets_workspace_idx" ON "assets" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "investment_transactions_investment_idx" ON "investment_transactions" USING btree ("investment_id","occurred_on");--> statement-breakpoint
CREATE UNIQUE INDEX "investment_transactions_transaction_key" ON "investment_transactions" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "investments_workspace_idx" ON "investments" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "loan_entries_loan_idx" ON "loan_entries" USING btree ("loan_id","occurred_on");--> statement-breakpoint
CREATE INDEX "loans_workspace_idx" ON "loans" USING btree ("workspace_id");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_investment_fk" FOREIGN KEY ("investment_id","workspace_id") REFERENCES "public"."investments"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_asset_fk" FOREIGN KEY ("asset_id","workspace_id") REFERENCES "public"."assets"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_loan_fk" FOREIGN KEY ("loan_id","workspace_id") REFERENCES "public"."loans"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_source" CHECK (num_nonnulls("transactions"."investment_id", "transactions"."asset_id", "transactions"."loan_id", "transactions"."transfer_id") <= 1 and ("transactions"."kind"::text <> 'capital' or num_nonnulls("transactions"."investment_id", "transactions"."asset_id", "transactions"."loan_id") = 1));--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_amount_direction" CHECK (case "transactions"."kind"::text when 'expense' then "transactions"."amount" < 0 when 'transfer' then "transactions"."amount" <> 0 when 'capital' then "transactions"."amount" <> 0 else "transactions"."amount" > 0 end);