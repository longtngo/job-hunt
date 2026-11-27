CREATE TABLE `rating_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`kind` text NOT NULL,
	`by` text NOT NULL,
	`criterion` text,
	`value` integer,
	`ai_value` real,
	`ai_score` real,
	`score` real,
	`score_run_id` integer,
	`read_run_id` integer,
	`at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`score_run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`read_run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `rating_events_job_id_idx` ON `rating_events` (`job_id`,`id`);