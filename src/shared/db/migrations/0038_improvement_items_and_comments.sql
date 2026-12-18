PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_improvements` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text DEFAULT 'lessons' NOT NULL,
	`target` text NOT NULL,
	`project_id` text,
	`repository_path` text,
	`default_branch` text,
	`branch` text,
	`base_commit` text,
	`head_commit` text,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`loosens_verification` integer NOT NULL,
	`justification` text,
	`judgments` text,
	`state` text NOT NULL,
	`applied_commit` text,
	`applied_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);--> statement-breakpoint
CREATE TABLE `__new_improvement_lessons` (
	`improvement_id` text NOT NULL,
	`lesson_id` text NOT NULL
);--> statement-breakpoint
INSERT INTO `__new_improvements`("id", "source", "target", "project_id", "repository_path", "default_branch", "branch", "base_commit", "head_commit", "title", "body", "loosens_verification", "justification", "judgments", "state", "applied_commit", "applied_at", "created_at", "updated_at")
SELECT "id", 'lessons', "target", "project_id", "repository_path", "default_branch", "branch", "base_commit", "head_commit", "title", "body", "loosens_verification", "justification", NULL, "state", "applied_commit", "applied_at", "created_at", "updated_at"
FROM `improvements` WHERE COALESCE("rejected_by", '') <> 'ai' AND "state" <> 'superseded';--> statement-breakpoint
INSERT INTO `__new_improvement_lessons`("improvement_id", "lesson_id")
SELECT "id", "lesson_id" FROM `improvements` WHERE COALESCE("rejected_by", '') <> 'ai' AND "state" <> 'superseded' AND "lesson_id" IS NOT NULL;--> statement-breakpoint
DROP TABLE `improvements`;--> statement-breakpoint
ALTER TABLE `__new_improvements` RENAME TO `improvements`;--> statement-breakpoint
CREATE TABLE `improvement_lessons` (
	`improvement_id` text NOT NULL,
	`lesson_id` text NOT NULL,
	PRIMARY KEY(`improvement_id`, `lesson_id`),
	FOREIGN KEY (`improvement_id`) REFERENCES `improvements`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`lesson_id`) REFERENCES `lessons`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
INSERT INTO `improvement_lessons`("improvement_id", "lesson_id") SELECT "improvement_id", "lesson_id" FROM `__new_improvement_lessons`;--> statement-breakpoint
DROP TABLE `__new_improvement_lessons`;--> statement-breakpoint
CREATE INDEX `improvements_state_created` ON `improvements` (`state`,`created_at`);--> statement-breakpoint
CREATE INDEX `improvement_lessons_lesson` ON `improvement_lessons` (`lesson_id`);--> statement-breakpoint
CREATE TABLE `improvement_items` (
	`id` text PRIMARY KEY NOT NULL,
	`improvement_id` text NOT NULL,
	`path` text NOT NULL,
	`state` text NOT NULL,
	`reject_reason` text,
	`replying_since` integer,
	`conflict_resolved` integer DEFAULT false NOT NULL,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`improvement_id`) REFERENCES `improvements`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX `improvement_items_improvement` ON `improvement_items` (`improvement_id`);--> statement-breakpoint
CREATE TABLE `improvement_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`author` text NOT NULL,
	`body` text NOT NULL,
	`changed_diff` integer NOT NULL,
	`failed` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `improvement_items`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX `improvement_comments_item` ON `improvement_comments` (`item_id`);--> statement-breakpoint
CREATE TABLE `improvement_apply_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text,
	`state` text NOT NULL,
	`item_ids` text NOT NULL,
	`failures` text NOT NULL,
	`applied_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`finished_at` integer
);--> statement-breakpoint
CREATE TABLE `improvement_failure_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`author` text NOT NULL,
	`body` text NOT NULL,
	`changed_diff` integer NOT NULL,
	`failed` integer NOT NULL,
	`created_at` integer NOT NULL
);--> statement-breakpoint
CREATE INDEX `improvement_failure_messages_thread` ON `improvement_failure_messages` (`thread_id`);--> statement-breakpoint
PRAGMA foreign_keys=ON;
