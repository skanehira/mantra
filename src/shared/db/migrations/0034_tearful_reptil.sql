CREATE TABLE `conversation_pull_requests` (
	`conversation_id` text NOT NULL,
	`url` text NOT NULL,
	`source` text NOT NULL,
	`number` integer NOT NULL,
	`state` text,
	`is_draft` integer DEFAULT false NOT NULL,
	`review_decision` text DEFAULT '' NOT NULL,
	`review_requested` integer DEFAULT false NOT NULL,
	`checks` text,
	`merged_at` integer,
	`head_commit` text,
	`fetched_at` integer,
	`fetch_error` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`conversation_id`, `url`),
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `conversation_pull_requests_state_index` ON `conversation_pull_requests` (`state`);--> statement-breakpoint
CREATE TABLE `conversation_stage_events` (
	`conversation_id` text NOT NULL,
	`seq` integer NOT NULL,
	`stage` text NOT NULL,
	`trigger` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`conversation_id`, `seq`),
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
UPDATE `conversations` SET `stage` = 'impl_review' WHERE `stage` = 'review';--> statement-breakpoint
UPDATE `conversations` SET `stage` = 'implement' WHERE `stage` IN ('pr', 'ci', 'merge');
