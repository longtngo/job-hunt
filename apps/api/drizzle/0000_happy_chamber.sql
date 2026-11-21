CREATE TABLE `jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`url` text NOT NULL,
	`url_key` text NOT NULL,
	`status` text NOT NULL,
	`outcome` text,
	`archived_at` integer,
	`status_changed_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`source_text` text,
	`notes` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `jobs_url_key_unique` ON `jobs` (`url_key`);--> statement-breakpoint
CREATE TABLE `profile` (
	`id` integer PRIMARY KEY NOT NULL,
	`linkedin_text` text,
	`linkedin_imported_at` integer,
	`resume_file` text,
	`resume_text` text,
	`prefs_json` text DEFAULT '{}' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `rounds` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`n` integer NOT NULL,
	`kind` text NOT NULL,
	`scheduled_at` integer,
	`people_json` text,
	`notes` text,
	`outcome` text,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`round_id` integer,
	`kind` text NOT NULL,
	`state` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`error_kind` text,
	`error` text,
	`output_json` text,
	`profile_version` integer,
	`model` text,
	`created_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `runs_state_created_idx` ON `runs` (`state`,`created_at`);--> statement-breakpoint
CREATE TABLE `status_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`from_status` text,
	`to_status` text NOT NULL,
	`outcome` text,
	`note` text,
	`at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action
);
