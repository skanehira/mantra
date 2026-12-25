CREATE TABLE `conversation_merge_queue` (
	`conversation_id` text PRIMARY KEY NOT NULL,
	`queued_at` integer,
	`resolving_since` integer,
	`auto_merges` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `conversation_merge_approvals` ADD `merge_failed_issues` text;
