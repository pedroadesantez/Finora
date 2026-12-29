CREATE TYPE "public"."invoice_direction" AS ENUM('sale', 'purchase');--> statement-breakpoint
CREATE TYPE "public"."invoice_status" AS ENUM('draft', 'issued', 'void');--> statement-breakpoint
ALTER TYPE "public"."entry_kind" ADD VALUE 'contribution';--> statement-breakpoint
ALTER TYPE "public"."entry_kind" ADD VALUE 'withdrawal';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'invoice_overdue';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'purchase_due';--> statement-breakpoint
ALTER TYPE "public"."workspace_kind" ADD VALUE 'business';--> statement-breakpoint
CREATE TABLE "businesses" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"legal_name" text NOT NULL,
	"address" text,
	"tax_id" text,
	"email" text,
	"phone" text,
	"payment_details" text,
	"footer" text,
	"invoice_prefix" text DEFAULT 'INV-' NOT NULL,
	"next_number" integer DEFAULT 1 NOT NULL,
	"payment_days" smallint DEFAULT 30 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "businesses_numbers" CHECK ("businesses"."next_number" > 0 and "businesses"."payment_days" between 0 and 365)
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_customer" boolean NOT NULL,
	"is_supplier" boolean NOT NULL,
	"address" text,
	"tax_id" text,
	"email" text,
	"phone" text,
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "contacts_identity" UNIQUE("id","workspace_id"),
	CONSTRAINT "contacts_role" CHECK ("contacts"."is_customer" or "contacts"."is_supplier")
);
--> statement-breakpoint
CREATE TABLE "invoice_lines" (
	"invoice_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(11, 4) NOT NULL,
	"unit_price" numeric(15, 4) NOT NULL,
	"tax_rate" numeric(6, 3) NOT NULL,
	CONSTRAINT "invoice_lines_invoice_id_position_pk" PRIMARY KEY("invoice_id","position"),
	CONSTRAINT "invoice_lines_ranges" CHECK ("invoice_lines"."quantity" > 0 and "invoice_lines"."tax_rate" between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "invoice_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"paid_on" date NOT NULL,
	"amount" numeric(19, 4) NOT NULL,
	"transaction_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_payments_positive" CHECK ("invoice_payments"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"direction" "invoice_direction" NOT NULL,
	"status" "invoice_status" NOT NULL,
	"contact_id" uuid NOT NULL,
	"number" text,
	"currency" char(3) NOT NULL,
	"issue_date" date NOT NULL,
	"due_date" date NOT NULL,
	"category_id" uuid,
	"notes" text,
	"net" numeric(19, 4) NOT NULL,
	"tax" numeric(19, 4) NOT NULL,
	"total" numeric(19, 4) NOT NULL,
	"parties" jsonb,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_on" date,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "invoices_identity" UNIQUE("id","workspace_id"),
	CONSTRAINT "invoices_amounts" CHECK ("invoices"."total" > 0 and "invoices"."total" = "invoices"."net" + "invoices"."tax"),
	CONSTRAINT "invoices_dates" CHECK ("invoices"."due_date" >= "invoices"."issue_date"),
	CONSTRAINT "invoices_sale_complete" CHECK ("invoices"."direction" <> 'sale' or ("invoices"."status" = 'draft') = ("invoices"."number" is null) and ("invoices"."status" = 'draft') = ("invoices"."parties" is null)),
	CONSTRAINT "invoices_sale_kept" CHECK ("invoices"."deleted_at" is null or "invoices"."direction" = 'purchase' or "invoices"."status" = 'draft'),
	CONSTRAINT "invoices_void_date" CHECK (("invoices"."status" = 'void') = ("invoices"."voided_on" is not null))
);
--> statement-breakpoint
ALTER TABLE "transactions" DROP CONSTRAINT "transactions_amount_direction";--> statement-breakpoint
ALTER TABLE "transactions" DROP CONSTRAINT "transactions_source";--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_invoice_fk" FOREIGN KEY ("invoice_id","workspace_id") REFERENCES "public"."invoices"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_transaction_fk" FOREIGN KEY ("transaction_id","workspace_id") REFERENCES "public"."transactions"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_contact_fk" FOREIGN KEY ("contact_id","workspace_id") REFERENCES "public"."contacts"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_category_fk" FOREIGN KEY ("category_id","workspace_id") REFERENCES "public"."categories"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contacts_workspace_idx" ON "contacts" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "invoice_payments_invoice_idx" ON "invoice_payments" USING btree ("invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_payments_transaction_key" ON "invoice_payments" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "invoices_workspace_date_idx" ON "invoices" USING btree ("workspace_id","direction","issue_date");--> statement-breakpoint
CREATE INDEX "invoices_contact_idx" ON "invoices" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_sale_number_key" ON "invoices" USING btree ("workspace_id","number") WHERE "invoices"."direction" = 'sale';--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_purchase_number_key" ON "invoices" USING btree ("contact_id",lower("number")) WHERE "invoices"."direction" = 'purchase' and "invoices"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_invoice_fk" FOREIGN KEY ("invoice_id","workspace_id") REFERENCES "public"."invoices"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_owner_money" CHECK ("transactions"."kind"::text not in ('contribution', 'withdrawal') or ("transactions"."category_id" is null and num_nonnulls("transactions"."investment_id", "transactions"."asset_id", "transactions"."loan_id", "transactions"."invoice_id") = 0));--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_amount_direction" CHECK (case "transactions"."kind"::text when 'expense' then "transactions"."amount" < 0 when 'withdrawal' then "transactions"."amount" < 0 when 'transfer' then "transactions"."amount" <> 0 when 'capital' then "transactions"."amount" <> 0 else "transactions"."amount" > 0 end);--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_source" CHECK (num_nonnulls("transactions"."investment_id", "transactions"."asset_id", "transactions"."loan_id", "transactions"."invoice_id", "transactions"."transfer_id") <= 1 and ("transactions"."kind"::text <> 'capital' or num_nonnulls("transactions"."investment_id", "transactions"."asset_id", "transactions"."loan_id") = 1));