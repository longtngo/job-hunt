PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_profile` (
	`id` integer PRIMARY KEY NOT NULL,
	`linkedin_text` text,
	`linkedin_imported_at` integer,
	`linkedin_login` text,
	`linkedin_login_at` integer,
	`linkedin_read_ok_at` integer,
	`linkedin_source` text,
	`resume_file` text,
	`resume_text` text,
	`prefs_json` text DEFAULT '{}' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`auto_dismiss_on` integer DEFAULT false NOT NULL,
	`auto_dismiss_below` integer DEFAULT 6 NOT NULL,
	`home_city` text,
	`use_learned` integer DEFAULT true NOT NULL,
	`linkedin_name` text,
	`greenhouse_added` integer,
	`greenhouse_login` text,
	`greenhouse_login_at` integer,
	`apply_json` text DEFAULT '{}' NOT NULL,
	`apply_stop` text DEFAULT 'unsure' NOT NULL,
	`apply_review_at` text DEFAULT 'page' NOT NULL,
	`apply_keep_open_min` integer DEFAULT 10 NOT NULL,
	`apply_paused` integer DEFAULT false NOT NULL,
	`score_weights` text
);
--> statement-breakpoint
INSERT INTO `__new_profile`("id", "linkedin_text", "linkedin_imported_at", "linkedin_login", "linkedin_login_at", "linkedin_read_ok_at", "linkedin_source", "resume_file", "resume_text", "prefs_json", "version", "auto_dismiss_on", "auto_dismiss_below", "home_city", "use_learned", "linkedin_name", "greenhouse_added", "greenhouse_login", "greenhouse_login_at", "apply_json", "apply_stop", "apply_review_at", "apply_keep_open_min", "apply_paused") SELECT "id", "linkedin_text", "linkedin_imported_at", "linkedin_login", "linkedin_login_at", "linkedin_read_ok_at", "linkedin_source", "resume_file", "resume_text", "prefs_json", "version", "auto_dismiss_on", "auto_dismiss_below", "home_city", "use_learned", "linkedin_name", "greenhouse_added", "greenhouse_login", "greenhouse_login_at", "apply_json", "apply_stop", "apply_review_at", "apply_keep_open_min", "apply_paused" FROM `profile`;--> statement-breakpoint
DROP TABLE `profile`;--> statement-breakpoint
ALTER TABLE `__new_profile` RENAME TO `profile`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
ALTER TABLE `rating_events` ADD `note` text;--> statement-breakpoint
UPDATE `profile` SET `auto_dismiss_below` = 6 WHERE `auto_dismiss_below` = 5;