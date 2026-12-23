CREATE TABLE `conversation_work` (
	`conversation_id` text PRIMARY KEY NOT NULL,
	`work_time_ms` integer NOT NULL,
	`growing_since` integer,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
