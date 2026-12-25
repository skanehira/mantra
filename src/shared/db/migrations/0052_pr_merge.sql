CREATE TABLE `conversation_pr_merges` (
	`conversation_id` text PRIMARY KEY NOT NULL,
	`url` text,
	`number` integer,
	`state` text NOT NULL,
	`waiting_kind` text,
	`reason` text,
	`auto_fixes` integer DEFAULT 0 NOT NULL,
	`fix_head_commit` text,
	`ci_since` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `conversation_pull_requests` ADD `mergeable` text;
