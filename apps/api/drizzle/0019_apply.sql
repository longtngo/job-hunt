CREATE TABLE `apply_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`state` text NOT NULL,
	`pos` integer,
	`reason` text,
	`fields_json` text,
	`steps_json` text,
	`started_at` integer,
	`ended_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `apply_runs_one_slot` ON `apply_runs` ((1)) WHERE "apply_runs"."state" in ('starting','running','waiting','review','submitting','stopped');--> statement-breakpoint
CREATE UNIQUE INDEX `apply_runs_one_open_per_job` ON `apply_runs` (`job_id`) WHERE "apply_runs"."state" in ('starting','running','waiting','review','submitting','stopped','queued','confirm');--> statement-breakpoint
CREATE TABLE `saved_answers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`key` text NOT NULL,
	`question` text NOT NULL,
	`answer` text NOT NULL,
	`uses` integer DEFAULT 0 NOT NULL,
	`last_used_on` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `saved_answers_key_unique` ON `saved_answers` (`key`);--> statement-breakpoint
ALTER TABLE `profile` ADD `apply_json` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `profile` ADD `apply_stop` text DEFAULT 'unsure' NOT NULL;--> statement-breakpoint
ALTER TABLE `profile` ADD `apply_keep_open_min` integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE `profile` ADD `apply_paused` integer DEFAULT false NOT NULL;