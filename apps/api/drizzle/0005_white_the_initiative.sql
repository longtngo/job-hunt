ALTER TABLE `jobs` ADD `follow_up_on` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `follow_up_reason` text;--> statement-breakpoint
ALTER TABLE `status_events` ADD `follow_up_set` integer;