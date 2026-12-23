CREATE TABLE `conversation_merge_approvals` (
	`conversation_id` text PRIMARY KEY NOT NULL,
	`worktree_id` text NOT NULL,
	`branch` text NOT NULL,
	`commit` text NOT NULL,
	`issues` text NOT NULL,
	`created_at` integer NOT NULL,
	`merged_at` integer,
	`merge_commit` text,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `queued_instructions` ADD `origin` text;