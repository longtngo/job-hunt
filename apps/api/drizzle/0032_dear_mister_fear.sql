ALTER TABLE `profile` ADD `apply_enabled` integer DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE `profile` SET `apply_enabled` = 1;
