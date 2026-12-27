ALTER TABLE `skill_list` ADD `resume_hash` text;--> statement-breakpoint
ALTER TABLE `skill_list` ADD `linkedin_hash` text;--> statement-breakpoint
ALTER TABLE `skill_list` ADD `auto_resume` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `skill_list` ADD `auto_linkedin` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `skill_list` ADD `made_at` integer;--> statement-breakpoint
ALTER TABLE `skill_list` ADD `tried_key` text;--> statement-breakpoint
ALTER TABLE `skill_matches` ADD `owed` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `skill_list` SET `mode` = 'on' WHERE `mode` = 'shadow';