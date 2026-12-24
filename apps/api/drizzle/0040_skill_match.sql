CREATE TABLE `skill_list` (
	`id` integer PRIMARY KEY NOT NULL,
	`resume_key` text,
	`list_json` text,
	`edits_json` text DEFAULT '{}' NOT NULL,
	`window_years` integer DEFAULT 5 NOT NULL,
	`share` integer DEFAULT 80 NOT NULL,
	`mode` text DEFAULT 'off' NOT NULL,
	`state` text DEFAULT 'none' NOT NULL,
	`error` text
);
--> statement-breakpoint
CREATE TABLE `skill_matches` (
	`job_id` integer PRIMARY KEY NOT NULL,
	`page_read_id` integer,
	`page_text` text,
	`read_run_id` integer,
	`resume_key` text,
	`source` text,
	`reply_json` text,
	`model` text,
	`cost_usd` real,
	`matched_at` integer,
	`ms` integer,
	`state` text DEFAULT 'none' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`error` text,
	`queued_at` integer,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `skill_matches_state_queued` ON `skill_matches` (`state`,`queued_at`);