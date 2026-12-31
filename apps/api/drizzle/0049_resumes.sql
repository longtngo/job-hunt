CREATE TABLE `resumes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer,
	`approved_json` text NOT NULL,
	`approved_text` text NOT NULL,
	`approved_pdf` blob NOT NULL,
	`approved_hash` text NOT NULL,
	`approved_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `resumes_job_id_unique` ON `resumes` (`job_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `resumes_one_general` ON `resumes` ((1)) WHERE job_id is null;