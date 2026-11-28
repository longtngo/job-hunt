CREATE TABLE `learn_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`state` text NOT NULL,
	`fresh` integer NOT NULL,
	`trigger` text,
	`rated` integer NOT NULL,
	`weight` real NOT NULL,
	`max_event_id` integer NOT NULL,
	`job_ids` text NOT NULL,
	`sent_ids` text NOT NULL,
	`error` text,
	`model` text,
	`started_at` integer NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `learn_runs_one_running` ON `learn_runs` (`state`) WHERE "learn_runs"."state" = 'running';--> statement-breakpoint
CREATE TABLE `learned_prefs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`text` text NOT NULL,
	`criterion` text,
	`direction` text,
	`origin` text NOT NULL,
	`state` text DEFAULT 'active' NOT NULL,
	`rev` integer DEFAULT 0 NOT NULL,
	`support` integer,
	`learn_run_id` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`learn_run_id`) REFERENCES `learn_runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `jobs` ADD `no_adjust` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `profile` ADD `use_learned` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `rating_events` ADD `source` text;