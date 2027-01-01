CREATE TABLE `link_changes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer NOT NULL,
	`json` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `job_posts` ADD `linked_at` integer;--> statement-breakpoint
ALTER TABLE `status_events` ADD `link_id` integer;