CREATE TABLE `stats_conversations` (
	`conversation_id` text PRIMARY KEY NOT NULL,
	`last_seq` integer NOT NULL,
	`agent` text NOT NULL,
	`timeline_entries` integer NOT NULL,
	`classified_at` integer,
	`usage_rows` integer NOT NULL,
	`usage_finalized` integer NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `stats_subagent_rounds` (
	`conversation_id` text NOT NULL,
	`start_seq` integer NOT NULL,
	`subagent_type` text NOT NULL,
	`description` text NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer NOT NULL,
	`duration_ms` integer,
	`tokens` integer,
	`think` integer,
	`tool` integer,
	`calls` text,
	`no_record` integer NOT NULL,
	PRIMARY KEY(`conversation_id`, `start_seq`),
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `stats_subagent_rounds_ended_at_index` ON `stats_subagent_rounds` (`ended_at`);--> statement-breakpoint
CREATE TABLE `stats_tasks` (
	`conversation_id` text NOT NULL,
	`task_id` text NOT NULL,
	`category` text NOT NULL,
	`title` text NOT NULL,
	`seq` integer,
	`started_at` integer,
	`ended_at` integer NOT NULL,
	`duration_ms` integer,
	`tokens` integer NOT NULL,
	`think` integer NOT NULL,
	`tool` integer NOT NULL,
	`agent` integer NOT NULL,
	`developer` integer NOT NULL,
	`background` integer NOT NULL,
	`stopped` integer NOT NULL,
	`calls` text NOT NULL,
	PRIMARY KEY(`conversation_id`, `task_id`),
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `stats_tasks_ended_at_index` ON `stats_tasks` (`ended_at`);