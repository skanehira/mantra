CREATE TABLE `worktree_preparations` (
	`conversation_id` text PRIMARY KEY NOT NULL,
	`worktree_id` text NOT NULL,
	`state` text NOT NULL,
	`phase` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`error` text,
	`notice` text,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `worktree_preparations_worktree_id_unique` ON `worktree_preparations` (`worktree_id`);
