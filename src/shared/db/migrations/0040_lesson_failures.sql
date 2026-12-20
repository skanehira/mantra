CREATE TABLE `lesson_failures` (
	`conversation_id` text PRIMARY KEY NOT NULL,
	`failures` integer NOT NULL,
	`gave_up_at` integer,
	`last_kind` text NOT NULL,
	`last_detail` text NOT NULL,
	`last_stop_reason` text,
	`last_output_tokens` integer,
	`last_text_length` integer,
	`last_attempts` integer NOT NULL,
	`last_duration_ms` integer NOT NULL,
	`last_seq` integer NOT NULL,
	`last_failed_at` integer NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
