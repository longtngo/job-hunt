ALTER TABLE `jobs` ADD `check_at` integer;--> statement-breakpoint
ALTER TABLE `jobs` ADD `check_json` text;--> statement-breakpoint
ALTER TABLE `profile` ADD `closed_every_hours` integer DEFAULT 24;--> statement-breakpoint
ALTER TABLE `profile` ADD `closed_seen_at` integer;--> statement-breakpoint
ALTER TABLE `profile` ADD `last_check_json` text;--> statement-breakpoint
ALTER TABLE `status_events` ADD `closed_json` text;