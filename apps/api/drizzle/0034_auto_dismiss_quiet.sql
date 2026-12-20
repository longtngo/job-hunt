ALTER TABLE `profile` ADD `auto_dismiss_quiet` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `status_events` ADD `dismiss_quiet` integer;