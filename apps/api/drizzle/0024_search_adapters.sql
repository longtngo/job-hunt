CREATE TABLE `search_adapter_state` (
	`search_id` integer NOT NULL,
	`domain` text NOT NULL,
	`consecutive_failures` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`probe_ok` integer,
	`probed_at` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`search_id`) REFERENCES `searches`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `search_adapter_state_unique` ON `search_adapter_state` (`search_id`,`domain`);--> statement-breakpoint
ALTER TABLE `search_runs` ADD `adapter_results` text;
