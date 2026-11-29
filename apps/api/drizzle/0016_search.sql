CREATE TABLE `search_hits` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`run_id` integer NOT NULL,
	`url` text NOT NULL,
	`url_key` text NOT NULL,
	`title` text NOT NULL,
	`company` text,
	`location` text,
	`work_mode` text,
	`salary` text,
	`snippet` text NOT NULL,
	`verdict` text NOT NULL,
	`reason` text,
	`detail` text,
	`job_id` integer,
	`added_anyway_job_id` integer,
	FOREIGN KEY (`run_id`) REFERENCES `search_runs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`added_anyway_job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `search_hits_url_key` ON `search_hits` (`url_key`);--> statement-breakpoint
CREATE TABLE `search_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`search_id` integer NOT NULL,
	`trigger` text NOT NULL,
	`state` text NOT NULL,
	`phase` text,
	`error` text,
	`cost_usd` real,
	`found` integer DEFAULT 0 NOT NULL,
	`added` integer DEFAULT 0 NOT NULL,
	`note` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`search_id`) REFERENCES `searches`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `search_runs_one_running` ON `search_runs` (`state`) WHERE "search_runs"."state" = 'running';--> statement-breakpoint
CREATE TABLE `searches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`queries` text NOT NULL,
	`sites` text NOT NULL,
	`every_hours` integer,
	`cap` integer DEFAULT 15 NOT NULL,
	`next_run_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
