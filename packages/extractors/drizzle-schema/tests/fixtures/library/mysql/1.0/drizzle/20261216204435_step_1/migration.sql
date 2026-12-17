CREATE TABLE `authors` (
	`id` serial PRIMARY KEY,
	`name` text NOT NULL,
	`born` int
);
--> statement-breakpoint
CREATE TABLE `book_authors` (
	`book_id` int NOT NULL,
	`author_id` int NOT NULL,
	`position` int NOT NULL DEFAULT 1,
	CONSTRAINT PRIMARY KEY(`book_id`,`author_id`)
);
--> statement-breakpoint
CREATE TABLE `books` (
	`id` int AUTO_INCREMENT PRIMARY KEY,
	`title` varchar(200) NOT NULL,
	`genre` enum('fiction','history','science') NOT NULL DEFAULT 'fiction',
	`price` decimal(8,2),
	`in_print` boolean NOT NULL DEFAULT true,
	CONSTRAINT `books_price_positive` CHECK(`books`.`price` >= 0)
);
--> statement-breakpoint
CREATE TABLE `members` (
	`id` serial PRIMARY KEY,
	`email` varchar(255) NOT NULL,
	`joined_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `members_email_unique` UNIQUE INDEX(`email`)
);
--> statement-breakpoint
CREATE INDEX `books_title_idx` ON `books` (`title`);--> statement-breakpoint
ALTER TABLE `book_authors` ADD CONSTRAINT `book_authors_book_id_books_id_fkey` FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE `book_authors` ADD CONSTRAINT `ba_author_fk` FOREIGN KEY (`author_id`) REFERENCES `authors`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;--> statement-breakpoint
CREATE ALGORITHM = undefined SQL SECURITY definer VIEW `in_print_books` AS (select `id`, `title` from `books` where `books`.`in_print`);