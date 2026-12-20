CREATE TABLE `conversation_creations` (
	`source_id` text NOT NULL,
	`title` text NOT NULL,
	`request_hash` text NOT NULL,
	`base_commit` text,
	`worktree_id` text,
	`creation` text,
	`target_id` text,
	`source_seq` integer,
	`completed_at` integer,
	PRIMARY KEY(`source_id`, `title`),
	FOREIGN KEY (`source_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_creations_worktree_id_unique` ON `conversation_creations` (`worktree_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_creations_target_id_unique` ON `conversation_creations` (`target_id`);
