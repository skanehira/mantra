CREATE TABLE `timeline_entries` (
	`conversation_id` text NOT NULL,
	`phase` integer NOT NULL,
	`seq` integer NOT NULL,
	`at` integer NOT NULL,
	`tool_use_id` text NOT NULL,
	`agent_id` text,
	`ops` text NOT NULL,
	PRIMARY KEY(`conversation_id`, `phase`, `seq`),
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `timeline_summaries` (
	`conversation_id` text PRIMARY KEY NOT NULL,
	`completed` real NOT NULL,
	`task` text,
	`started_at` integer,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
