CREATE TABLE `design_completions` (
	`source_id` text NOT NULL,
	`approval_seq` integer NOT NULL,
	`request_hash` text NOT NULL,
	`mode` text NOT NULL,
	`base_commit` text,
	`worktree_id` text,
	`creation` text,
	`target_id` text,
	`source_seq` integer,
	`completed_at` integer,
	PRIMARY KEY(`source_id`, `approval_seq`),
	FOREIGN KEY (`source_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `design_completions_worktree_id_unique` ON `design_completions` (`worktree_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `design_completions_target_id_unique` ON `design_completions` (`target_id`);