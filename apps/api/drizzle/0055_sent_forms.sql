CREATE TABLE `sent_forms` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`key` text NOT NULL,
	`job_id` integer NOT NULL,
	`status_event_id` integer,
	`state` text NOT NULL,
	`said_by` text,
	`at` integer NOT NULL,
	`page_url` text NOT NULL,
	`form_json` text NOT NULL,
	`sent_resume_id` integer,
	`dropped_at` integer,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`status_event_id`) REFERENCES `status_events`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sent_resume_id`) REFERENCES `sent_resumes`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sent_forms_key_unique` ON `sent_forms` (`key`);--> statement-breakpoint
CREATE INDEX `sent_forms_job` ON `sent_forms` (`job_id`);--> statement-breakpoint
CREATE INDEX `sent_forms_event` ON `sent_forms` (`status_event_id`);