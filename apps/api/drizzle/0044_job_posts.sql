CREATE TABLE `job_posts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`url` text NOT NULL,
	`url_key` text NOT NULL,
	`site` text NOT NULL,
	`title` text,
	`employer` integer DEFAULT false NOT NULL,
	`confidence` integer NOT NULL,
	`created_at` integer NOT NULL,
	`removed_at` integer,
	`removed_by` text,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `job_posts_job_id_url_key` ON `job_posts` (`job_id`,`url_key`);--> statement-breakpoint
CREATE INDEX `job_posts_url_key` ON `job_posts` (`url_key`);