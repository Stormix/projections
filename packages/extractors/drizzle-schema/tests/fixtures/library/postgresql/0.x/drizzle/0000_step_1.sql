CREATE SCHEMA "lending";
--> statement-breakpoint
CREATE TYPE "public"."genre" AS ENUM('fiction', 'history', 'science');--> statement-breakpoint
CREATE TYPE "lending"."loan_status" AS ENUM('open', 'returned');--> statement-breakpoint
CREATE TABLE "authors" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"born" integer
);
--> statement-breakpoint
CREATE TABLE "book_authors" (
	"book_id" uuid NOT NULL,
	"author_id" integer NOT NULL,
	"position" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "book_authors_book_id_author_id_pk" PRIMARY KEY("book_id","author_id")
);
--> statement-breakpoint
CREATE TABLE "books" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" varchar(200) NOT NULL,
	"genre" "genre" DEFAULT 'fiction' NOT NULL,
	"price" numeric(8, 2),
	"in_print" boolean DEFAULT true NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "books_price_positive" CHECK ("books"."price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "lending"."loans" (
	"id" serial PRIMARY KEY NOT NULL,
	"book_id" uuid NOT NULL,
	"member_id" integer,
	"status" "lending"."loan_status" DEFAULT 'open' NOT NULL,
	"due_on" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "members" (
	"id" serial PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"joined_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "members_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "book_authors" ADD CONSTRAINT "book_authors_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_authors" ADD CONSTRAINT "book_authors_author_id_authors_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."authors"("id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "lending"."loans" ADD CONSTRAINT "loans_book_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lending"."loans" ADD CONSTRAINT "loans_member_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "books_title_idx" ON "books" USING btree ("title");--> statement-breakpoint
CREATE UNIQUE INDEX "loans_book_member_idx" ON "lending"."loans" USING btree ("book_id","member_id");--> statement-breakpoint
CREATE VIEW "public"."in_print_books" AS (select "id", "title" from "books" where "books"."in_print");