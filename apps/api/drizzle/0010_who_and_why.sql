ALTER TABLE "categories" ADD COLUMN "purpose" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "party" text;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_purpose" CHECK ("categories"."purpose" is null or ("categories"."kind" = 'expense' and "categories"."purpose" in ('need', 'want', 'future')));--> statement-breakpoint
-- A first guess for the standard categories of personal workspaces. People change it in Settings.
UPDATE "categories" SET "purpose" = CASE
	WHEN lower("name") IN ('housing', 'groceries', 'transport', 'utilities', 'health', 'education', 'fees and taxes') THEN 'need'
	ELSE 'want'
END
WHERE "kind" = 'expense'
	AND lower("name") IN ('housing', 'groceries', 'transport', 'utilities', 'health', 'education', 'fees and taxes', 'eating out', 'shopping', 'entertainment', 'travel')
	AND "workspace_id" IN (SELECT "id" FROM "workspaces" WHERE "kind" = 'personal');
