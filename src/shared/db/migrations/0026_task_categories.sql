CREATE TABLE `task_categories` (
	`conversation_id` text NOT NULL,
	`task_id` text NOT NULL,
	`title` text NOT NULL,
	`category` text,
	`failures` integer DEFAULT 0 NOT NULL,
	`classified_at` integer,
	PRIMARY KEY(`conversation_id`, `task_id`),
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
