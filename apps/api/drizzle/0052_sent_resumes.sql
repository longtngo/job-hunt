CREATE TABLE `sent_resumes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`status_event_id` integer,
	`source` text NOT NULL,
	`name` text NOT NULL,
	`mime_type` text NOT NULL,
	`file` blob NOT NULL,
	`text` text,
	`doc_json` text,
	`draft_json` text,
	`attached_at` integer NOT NULL,
	`sent_at` integer,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`status_event_id`) REFERENCES `status_events`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sent_resumes_job` ON `sent_resumes` (`job_id`);--> statement-breakpoint
CREATE INDEX `sent_resumes_event` ON `sent_resumes` (`status_event_id`);