ALTER TYPE "genre" ADD VALUE 'poetry';--> statement-breakpoint
ALTER TYPE "lending"."loan_status" ADD VALUE 'lost';--> statement-breakpoint
CREATE TABLE "lending"."renewals" (
	"id" serial PRIMARY KEY,
	"loan_id" integer NOT NULL,
	"renewed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reviews" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "reviews_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"book_id" uuid NOT NULL,
	"member_id" integer NOT NULL,
	"rating" integer NOT NULL,
	"body" text,
	CONSTRAINT "reviews_book_member_unique" UNIQUE("book_id","member_id"),
	CONSTRAINT "reviews_rating_range" CHECK ("rating" between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "authors" ADD COLUMN "bio" text;--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "tags" text[];--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "slug" text GENERATED ALWAYS AS (lower("title")) STORED;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "phone" varchar(32);--> statement-breakpoint
ALTER TABLE "books" ALTER COLUMN "title" SET DATA TYPE varchar(255) USING "title"::varchar(255);--> statement-breakpoint
ALTER TABLE "lending"."loans" ALTER COLUMN "member_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_phone_key" UNIQUE("phone");--> statement-breakpoint
CREATE INDEX "books_genre_published_idx" ON "books" ("genre","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "members_email_lower_idx" ON "members" (lower("email"));--> statement-breakpoint
CREATE INDEX "members_phone_idx" ON "members" ("phone") WHERE "phone" is not null;--> statement-breakpoint
ALTER TABLE "lending"."renewals" ADD CONSTRAINT "renewals_loan_id_loans_id_fkey" FOREIGN KEY ("loan_id") REFERENCES "lending"."loans"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_book_id_books_id_fkey" FOREIGN KEY ("book_id") REFERENCES "books"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_member_id_members_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id");--> statement-breakpoint
ALTER TABLE "lending"."loans" DROP CONSTRAINT "loans_member_fk", ADD CONSTRAINT "loans_member_fk" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE VIEW "lending"."open_loans" AS (select "id", "due_on" from "lending"."loans" where "lending"."loans"."status" = 'open');--> statement-breakpoint
CREATE MATERIALIZED VIEW "genre_counts" AS (select "genre", count(*) as "total" from "books" group by "books"."genre");