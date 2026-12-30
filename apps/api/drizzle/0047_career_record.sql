CREATE TABLE `career` (
	`id` integer PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`state` text DEFAULT 'none' NOT NULL,
	`error` text,
	`career_json` text,
	`pages_json` text,
	`resume_hash` text,
	`linkedin_hash` text,
	`resume_read_at` integer,
	`linkedin_read_at` integer,
	`held_key` text,
	`version` integer DEFAULT 0 NOT NULL
);
