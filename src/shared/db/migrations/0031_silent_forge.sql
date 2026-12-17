CREATE TABLE `completion_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`agent` text NOT NULL,
	`model` text,
	`purpose` text NOT NULL,
	`conversation_id` text,
	`input_tokens` integer NOT NULL,
	`output_tokens` integer NOT NULL,
	`cache_creation_input_tokens` integer NOT NULL,
	`cache_read_input_tokens` integer NOT NULL,
	`cost_usd` real,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `completion_usage_created_at_index` ON `completion_usage` (`created_at`);