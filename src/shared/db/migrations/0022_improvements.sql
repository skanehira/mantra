CREATE TABLE `improvements` (
	`id` text PRIMARY KEY NOT NULL,
	`lesson_id` text NOT NULL,
	`reverts_id` text,
	`kind` text NOT NULL,
	`target` text NOT NULL,
	`project_id` text,
	`repository_path` text NOT NULL,
	`default_branch` text NOT NULL,
	`branch` text NOT NULL,
	`base_commit` text NOT NULL,
	`head_commit` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`loosens_verification` integer NOT NULL,
	`justification` text,
	`state` text NOT NULL,
	`applied_commit` text,
	`applied_at` integer,
	`strength` text,
	`reject_reason` text,
	`revision_note` text,
	`replaced_by` text,
	`error` text,
	`watch_result` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `improvements_lesson` ON `improvements` (`lesson_id`);--> statement-breakpoint
CREATE INDEX `improvements_state_created` ON `improvements` (`state`,`created_at`);