CREATE SCHEMA "lending";
--> statement-breakpoint
CREATE TYPE "genre" AS ENUM('fiction', 'history', 'science');--> statement-breakpoint
CREATE TYPE "lending"."loan_status" AS ENUM('open', 'returned');--> statement-breakpoint
CREATE TABLE "authors" (
	"id" serial PRIMARY KEY,
	"name" text NOT NULL,
	"born" integer
);
--> statement-breakpoint
CREATE TABLE "book_authors" (
	"book_id" uuid,
	"author_id" integer,
	"position" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "book_authors_pkey" PRIMARY KEY("book_id","author_id")
);
--> statement-breakpoint
CREATE TABLE "books" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"title" varchar(200) NOT NULL,
	"genre" "genre" DEFAULT 'fiction'::"genre" NOT NULL,
	"price" numeric(8,2),
	"in_print" boolean DEFAULT true NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "books_price_positive" CHECK ("price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "lending"."loans" (
	"id" serial PRIMARY KEY,
	"book_id" uuid NOT NULL,
	"member_id" integer,
	"status" "lending"."loan_status" DEFAULT 'open'::"lending"."loan_status" NOT NULL,
	"due_on" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "members" (
	"id" serial PRIMARY KEY,
	"email" text NOT NULL CONSTRAINT "members_email_unique" UNIQUE,
	"joined_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "books_title_idx" ON "books" ("title");--> statement-breakpoint
CREATE UNIQUE INDEX "loans_book_member_idx" ON "lending"."loans" ("book_id","member_id");--> statement-breakpoint
ALTER TABLE "book_authors" ADD CONSTRAINT "book_authors_book_id_books_id_fkey" FOREIGN KEY ("book_id") REFERENCES "books"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "book_authors" ADD CONSTRAINT "book_authors_author_id_authors_id_fkey" FOREIGN KEY ("author_id") REFERENCES "authors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "lending"."loans" ADD CONSTRAINT "loans_book_fk" FOREIGN KEY ("book_id") REFERENCES "books"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "lending"."loans" ADD CONSTRAINT "loans_member_fk" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE VIEW "in_print_books" AS (select "id", "title" from "books" where "books"."in_print");