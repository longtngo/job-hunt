CREATE TABLE `report_files` (
	`path` text PRIMARY KEY NOT NULL,
	`folder` text NOT NULL,
	`day` text NOT NULL,
	`title` text NOT NULL,
	`hash` text NOT NULL,
	`skills_json` text DEFAULT '[]' NOT NULL,
	`how` text NOT NULL,
	`read_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `report_scan` (
	`id` integer PRIMARY KEY NOT NULL,
	`state` text DEFAULT 'idle' NOT NULL,
	`error` text,
	`read_at` integer,
	`left_out_json` text DEFAULT '[]' NOT NULL,
	`answers_json` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
ALTER TABLE `skill_list` ADD `prev_json` text;--> statement-breakpoint
ALTER TABLE `skill_list` ADD `held_key` text;--> statement-breakpoint
ALTER TABLE `skill_list` ADD `held_why` text;