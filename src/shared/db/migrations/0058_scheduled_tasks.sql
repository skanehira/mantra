CREATE TABLE `scheduled_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`prompt` text NOT NULL,
	`timing` text NOT NULL,
	`target_kind` text NOT NULL,
	`target_conversation_id` text,
	`target_project_id` text,
	`status` text NOT NULL,
	`next_run_at` integer,
	`revision` integer NOT NULL,
	`last_delivered_at` integer,
	`last_occurrence_at` integer,
	`last_delivery_conversation_id` text,
	`last_error` text,
	`history_pruned` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `scheduled_tasks_status_next_run_at_index` ON `scheduled_tasks` (`status`,`next_run_at`);
--> statement-breakpoint
CREATE INDEX `scheduled_tasks_target_conversation_id_index` ON `scheduled_tasks` (`target_conversation_id`);
--> statement-breakpoint
CREATE INDEX `scheduled_tasks_last_delivery_conversation_id_index` ON `scheduled_tasks` (`last_delivery_conversation_id`);
--> statement-breakpoint
CREATE TABLE `scheduled_task_deliveries` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` text NOT NULL,
	`occurrence_at` integer NOT NULL,
	`delivered_at` integer NOT NULL,
	`conversation_id` text NOT NULL,
	`prompt` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `scheduled_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `scheduled_task_deliveries_task_id_seq_index` ON `scheduled_task_deliveries` (`task_id`,`seq`);
--> statement-breakpoint
CREATE TABLE `scheduled_task_involvements` (
	`task_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	PRIMARY KEY(`task_id`, `conversation_id`),
	FOREIGN KEY (`task_id`) REFERENCES `scheduled_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `scheduled_task_involvements_conversation_id_task_id_index` ON `scheduled_task_involvements` (`conversation_id`,`task_id`);
