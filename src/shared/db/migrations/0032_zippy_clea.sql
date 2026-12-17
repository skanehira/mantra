PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_projects` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`path` text NOT NULL,
	`uses_github` integer DEFAULT false NOT NULL,
	`default_branch` text NOT NULL,
	`permission_mode` text DEFAULT 'bypassPermissions' NOT NULL,
	`agent` text,
	`api_provider` text,
	`model` text,
	`design_merge_mode` text DEFAULT 'direct' NOT NULL,
	`auto_stages` text DEFAULT '["triage","design","impl"]' NOT NULL,
	`impl_concurrency` integer DEFAULT 5 NOT NULL,
	`confirm_before_merge_default` integer DEFAULT false NOT NULL,
	`flow_paused` integer DEFAULT false NOT NULL,
	`workspace_id` text,
	`settings_revision` integer DEFAULT 0 NOT NULL,
	`removed_at` integer,
	CONSTRAINT "projects_registered_workspace" CHECK("__new_projects"."removed_at" IS NOT NULL OR "__new_projects"."workspace_id" IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_projects`("rowid", "id", "name", "path", "uses_github", "default_branch", "permission_mode", "agent", "api_provider", "model", "design_merge_mode", "auto_stages", "impl_concurrency", "confirm_before_merge_default", "flow_paused", "workspace_id", "settings_revision", "removed_at") SELECT "rowid", "id", "name", "path", "uses_github", "default_branch", "permission_mode", "agent", "api_provider", "model", "design_merge_mode", "auto_stages", "impl_concurrency", "confirm_before_merge_default", "flow_paused", "workspace_id", "settings_revision", "removed_at" FROM `projects`;--> statement-breakpoint
DROP TABLE `projects`;--> statement-breakpoint
ALTER TABLE `__new_projects` RENAME TO `projects`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `projects_path_unique` ON `projects` (`path`);