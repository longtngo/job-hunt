ALTER TABLE `learn_runs` ADD `max_status_event_id` integer;--> statement-breakpoint
ALTER TABLE `learn_runs` ADD `dropped_json` text;--> statement-breakpoint
ALTER TABLE `learned_prefs` ADD `kind` text DEFAULT 'pref' NOT NULL;--> statement-breakpoint
ALTER TABLE `learned_prefs` ADD `jobs_json` text;--> statement-breakpoint
ALTER TABLE `learned_prefs` ADD `block` text;--> statement-breakpoint
ALTER TABLE `learned_prefs` ADD `block_why` text;--> statement-breakpoint
ALTER TABLE `learned_prefs` ADD `user_on` integer;--> statement-breakpoint
ALTER TABLE `learned_prefs` ADD `lineage_id` integer;--> statement-breakpoint
ALTER TABLE `profile` ADD `learn_rule_min` integer DEFAULT 2 NOT NULL;