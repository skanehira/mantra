PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_improvements` (
	`id` text PRIMARY KEY NOT NULL,
	`lesson_id` text,
	`reverts_id` text,
	`kind` text NOT NULL,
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
	`issue_kind` text,
	`issue_body` text,
	`issue_id` text,
	`stage` text,
	`state` text NOT NULL,
	`applied_commit` text,
	`applied_at` integer,
	`strength` text,
	`reject_reason` text,
	`reject_category` text,
	`rejected_by` text,
	`checked` integer DEFAULT true NOT NULL,
	`revision_note` text,
	`replaced_by` text,
	`criteria_id` text,
	`error` text,
	`watch_result` text,
	`regenerating_since` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_improvements`("id", "lesson_id", "reverts_id", "kind", "target", "project_id", "repository_path", "default_branch", "branch", "base_commit", "head_commit", "title", "body", "loosens_verification", "justification", "state", "applied_commit", "applied_at", "strength", "reject_reason", "revision_note", "replaced_by", "error", "watch_result", "regenerating_since", "created_at", "updated_at", "rejected_by", "checked") SELECT "id", "lesson_id", "reverts_id", "kind", "target", "project_id", "repository_path", "default_branch", "branch", "base_commit", "head_commit", "title", "body", "loosens_verification", "justification", "state", "applied_commit", "applied_at", "strength", "reject_reason", "revision_note", "replaced_by", "error", "watch_result", "regenerating_since", "created_at", "updated_at", CASE WHEN "state" = 'rejected' THEN 'developer' END, 0 FROM `improvements`;--> statement-breakpoint
DROP TABLE `improvements`;--> statement-breakpoint
ALTER TABLE `__new_improvements` RENAME TO `improvements`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `improvements_lesson` ON `improvements` (`lesson_id`);--> statement-breakpoint
CREATE INDEX `improvements_state_created` ON `improvements` (`state`,`created_at`);--> statement-breakpoint
ALTER TABLE `lessons` ADD `merged_into` text;