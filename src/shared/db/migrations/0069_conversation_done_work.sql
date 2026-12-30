CREATE TABLE `conversation_done_work` (
	`conversation_id` text PRIMARY KEY NOT NULL,
	`completed_at` integer NOT NULL,
	`work_duration_ms` integer,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
