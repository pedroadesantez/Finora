ALTER TYPE "public"."notification_type" ADD VALUE 'spending_high';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'large_expense';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'possible_duplicate';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'balance_low';--> statement-breakpoint
CREATE TABLE "category_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"match" text NOT NULL,
	"match_key" text NOT NULL,
	"kind" "category_kind" NOT NULL,
	"category_id" uuid NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "category_rules" ADD CONSTRAINT "category_rules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_rules" ADD CONSTRAINT "category_rules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_rules" ADD CONSTRAINT "category_rules_category_fk" FOREIGN KEY ("category_id","workspace_id") REFERENCES "public"."categories"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "category_rules_match_key" ON "category_rules" USING btree ("workspace_id","kind","match_key");