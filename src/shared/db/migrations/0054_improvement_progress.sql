CREATE TABLE `improvement_round_events` (
	`id` text PRIMARY KEY NOT NULL,
	`round_started_at` integer NOT NULL,
	`at` integer NOT NULL,
	`step` text NOT NULL,
	`kind` text NOT NULL,
	`ref_id` text,
	`subject` text,
	`detail` text,
	`count` integer,
	`total` integer
);
--> statement-breakpoint
CREATE INDEX `improvement_round_events_round` ON `improvement_round_events` (`round_started_at`,`at`,`id`);--> statement-breakpoint
CREATE TABLE `improvement_events` (
	`id` text PRIMARY KEY NOT NULL,
	`improvement_id` text NOT NULL,
	`at` integer NOT NULL,
	`kind` text NOT NULL,
	`path` text,
	`detail` text,
	`count` integer,
	`failures` text,
	FOREIGN KEY (`improvement_id`) REFERENCES `improvements`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `improvement_events_at_id` ON `improvement_events` (`at`,`id`);
