ALTER TABLE "lending"."renewals" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP VIEW "lending"."open_loans";--> statement-breakpoint
DROP TABLE "lending"."renewals" CASCADE;--> statement-breakpoint
DROP INDEX "members_phone_idx";--> statement-breakpoint
ALTER TABLE "authors" DROP COLUMN "born";