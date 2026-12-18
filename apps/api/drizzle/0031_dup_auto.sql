CREATE TABLE `duplicate_answers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`run_id` integer NOT NULL,
	`same` integer,
	`at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `duplicate_answers_run_id_job_id_idx` ON `duplicate_answers` (`run_id`,`job_id`);--> statement-breakpoint
ALTER TABLE `profile` ADD `dup_auto_on` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `profile` ADD `dup_auto_min` integer DEFAULT 85 NOT NULL;--> statement-breakpoint
ALTER TABLE `status_events` ADD `dup_run` integer REFERENCES runs(id);--> statement-breakpoint
CREATE INDEX `status_events_job_id_id_idx` ON `status_events` (`job_id`,`id`);