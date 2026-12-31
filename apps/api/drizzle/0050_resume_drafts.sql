CREATE TABLE `resume_drafts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer,
	`state` text DEFAULT 'none' NOT NULL,
	`error` text,
	`draft_json` text,
	`record_version` integer,
	`dismissed_json` text DEFAULT '[]' NOT NULL,
	`undo_json` text,
	`undo_pdf` blob,
	`finding_at` integer,
	`made_at` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `resume_drafts_job_id_unique` ON `resume_drafts` (`job_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `resume_drafts_one_general` ON `resume_drafts` ((1)) WHERE job_id is null;