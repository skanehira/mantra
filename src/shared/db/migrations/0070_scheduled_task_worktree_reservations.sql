CREATE TABLE `scheduled_task_worktree_reservations` (
	`task_id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`worktree_id` text NOT NULL,
	`creation` text NOT NULL,
	`notice` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `scheduled_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scheduled_task_worktree_reservations_worktree_id_unique` ON `scheduled_task_worktree_reservations` (`worktree_id`);
