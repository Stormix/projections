CREATE TABLE `authors` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`name` text NOT NULL,
	`born` integer
);
--> statement-breakpoint
CREATE TABLE `book_authors` (
	`book_id` text NOT NULL,
	`author_id` integer NOT NULL,
	`position` integer DEFAULT 1 NOT NULL,
	CONSTRAINT `book_authors_pk` PRIMARY KEY(`book_id`, `author_id`),
	CONSTRAINT `fk_book_authors_book_id_books_id_fk` FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON DELETE CASCADE,
	CONSTRAINT `ba_author_fk` FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON UPDATE CASCADE ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE `books` (
	`id` text PRIMARY KEY,
	`title` text NOT NULL,
	`genre` text DEFAULT 'fiction' NOT NULL,
	`price` real,
	`in_print` integer DEFAULT true NOT NULL,
	CONSTRAINT "books_price_positive" CHECK("price" >= 0)
);
--> statement-breakpoint
CREATE TABLE `members` (
	`id` integer PRIMARY KEY,
	`email` text NOT NULL CONSTRAINT `members_email_unique` UNIQUE,
	`joined_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `books_title_idx` ON `books` (`title`);--> statement-breakpoint
CREATE VIEW `in_print_books` AS select "id", "title" from "books" where "books"."in_print";