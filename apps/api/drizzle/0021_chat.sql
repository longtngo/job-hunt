CREATE TABLE `chat_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`role` text NOT NULL,
	`text` text NOT NULL,
	`outcome` text,
	`error` text,
	`cost_usd` real,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chat_role_outcome" CHECK(role in ('user','assistant') and (outcome in ('done','stopped','error') or outcome is null)),
	CONSTRAINT "chat_assistant_has_outcome" CHECK((role = 'assistant') = (outcome is not null))
);
--> statement-breakpoint
CREATE INDEX `chat_messages_job_id_idx` ON `chat_messages` (`job_id`);