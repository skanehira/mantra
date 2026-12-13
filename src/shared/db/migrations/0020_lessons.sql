CREATE TABLE `lesson_candidates` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`project_id` text NOT NULL,
	`conversation_started_at` integer NOT NULL,
	`conversation_title` text,
	`seq_from` integer NOT NULL,
	`seq_to` integer NOT NULL,
	`occurred_at` integer NOT NULL,
	`kind` text NOT NULL,
	`statement` text NOT NULL,
	`applies_when` text NOT NULL,
	`rule_status` text NOT NULL,
	`direction` text NOT NULL,
	`first_failed_stage` text NOT NULL,
	`target` text NOT NULL,
	`flagged` integer NOT NULL,
	`urgency` text NOT NULL,
	`note` text NOT NULL,
	`agent` text,
	`harness` text,
	`lesson_id` text,
	`discard_reason` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `lesson_candidates_lesson_occurred` ON `lesson_candidates` (`lesson_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `lesson_candidates_pending` ON `lesson_candidates` (`kind`,`created_at`) WHERE "lesson_candidates"."lesson_id" IS NULL AND "lesson_candidates"."discard_reason" IS NULL;--> statement-breakpoint
CREATE TABLE `lesson_scans` (
	`conversation_id` text PRIMARY KEY NOT NULL,
	`through_seq` integer NOT NULL,
	`scanned_at` integer NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `lessons` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text,
	`kind` text NOT NULL,
	`statement` text NOT NULL,
	`applies_when` text NOT NULL,
	`rule_status` text NOT NULL,
	`direction` text NOT NULL,
	`first_failed_stage` text NOT NULL,
	`target` text NOT NULL,
	`strength` text DEFAULT 'none' NOT NULL,
	`applied_at` integer,
	`dismissed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `lessons_kind_index` ON `lessons` (`kind`);