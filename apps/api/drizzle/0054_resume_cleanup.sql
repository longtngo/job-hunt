ALTER TABLE `career` ADD `clean_days` integer DEFAULT 90 NOT NULL;--> statement-breakpoint
ALTER TABLE `resumes` ADD `file_cleaned_at` integer;--> statement-breakpoint
ALTER TABLE `sent_resumes` ADD `file_cleaned_at` integer;