CREATE TABLE `authors` (
	`id` serial AUTO_INCREMENT NOT NULL,
	`name` text NOT NULL,
	`born` int,
	CONSTRAINT `authors_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `book_authors` (
	`book_id` int NOT NULL,
	`author_id` int NOT NULL,
	`position` int NOT NULL DEFAULT 1,
	CONSTRAINT `book_authors_book_id_author_id_pk` PRIMARY KEY(`book_id`,`author_id`)
);
--> statement-breakpoint
CREATE TABLE `books` (
	`id` int AUTO_INCREMENT NOT NULL,
	`title` varchar(200) NOT NULL,
	`genre` enum('fiction','history','science') NOT NULL DEFAULT 'fiction',
	`price` decimal(8,2),
	`in_print` boolean NOT NULL DEFAULT true,
	CONSTRAINT `books_id` PRIMARY KEY(`id`),
	CONSTRAINT `books_price_positive` CHECK(`books`.`price` >= 0)
);
--> statement-breakpoint
CREATE TABLE `members` (
	`id` serial AUTO_INCREMENT NOT NULL,
	`email` varchar(255) NOT NULL,
	`joined_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `members_id` PRIMARY KEY(`id`),
	CONSTRAINT `members_email_unique` UNIQUE(`email`)
);
--> statement-breakpoint
ALTER TABLE `book_authors` ADD CONSTRAINT `book_authors_book_id_books_id_fk` FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `book_authors` ADD CONSTRAINT `ba_author_fk` FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX `books_title_idx` ON `books` (`title`);--> statement-breakpoint
CREATE ALGORITHM = undefined
SQL SECURITY definer
VIEW `in_print_books` AS (select `id`, `title` from `books` where `books`.`in_print`);