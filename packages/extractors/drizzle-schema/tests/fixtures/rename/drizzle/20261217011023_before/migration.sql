CREATE TABLE "books" (
	"id" integer,
	CONSTRAINT "books_pk" PRIMARY KEY("id")
);
--> statement-breakpoint
CREATE TABLE "loans" (
	"book_id" integer
);
--> statement-breakpoint
CREATE INDEX "books_id_idx" ON "books" ("id");--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_book_fk" FOREIGN KEY ("book_id") REFERENCES "books"("id");