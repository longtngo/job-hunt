ALTER TABLE `jobs` ADD `viewed_at` integer;--> statement-breakpoint
UPDATE `jobs` SET `viewed_at` = `created_at`;
