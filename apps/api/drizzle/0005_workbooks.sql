CREATE TABLE "workbook_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"workbook_id" uuid NOT NULL,
	"name" text,
	"content" "bytea" NOT NULL,
	"size" integer NOT NULL,
	"saved_at" timestamp with time zone NOT NULL,
	"saved_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workbook_versions_size" CHECK ("workbook_versions"."size" = octet_length("workbook_versions"."content"))
);
--> statement-breakpoint
CREATE TABLE "workbooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"content" "bytea" NOT NULL,
	"size" integer NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"content_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "workbooks_identity" UNIQUE("id","workspace_id"),
	CONSTRAINT "workbooks_size" CHECK ("workbooks"."size" = octet_length("workbooks"."content") and "workbooks"."size" <= 5242880)
);
--> statement-breakpoint
ALTER TABLE "workbook_versions" ADD CONSTRAINT "workbook_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbook_versions" ADD CONSTRAINT "workbook_versions_saved_by_users_id_fk" FOREIGN KEY ("saved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbook_versions" ADD CONSTRAINT "workbook_versions_workbook_fk" FOREIGN KEY ("workbook_id","workspace_id") REFERENCES "public"."workbooks"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbooks" ADD CONSTRAINT "workbooks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbooks" ADD CONSTRAINT "workbooks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbooks" ADD CONSTRAINT "workbooks_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workbook_versions_workbook_idx" ON "workbook_versions" USING btree ("workbook_id","saved_at");--> statement-breakpoint
CREATE INDEX "workbook_versions_workspace_idx" ON "workbook_versions" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "workbooks_workspace_idx" ON "workbooks" USING btree ("workspace_id");