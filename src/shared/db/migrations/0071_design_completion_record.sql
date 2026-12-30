DELETE FROM `design_completions` WHERE `completed_at` IS NULL;
--> statement-breakpoint
DROP INDEX `design_completions_worktree_id_unique`;
--> statement-breakpoint
DROP INDEX `design_completions_target_id_unique`;
--> statement-breakpoint
ALTER TABLE `design_completions` DROP COLUMN `base_commit`;
--> statement-breakpoint
ALTER TABLE `design_completions` DROP COLUMN `worktree_id`;
--> statement-breakpoint
ALTER TABLE `design_completions` DROP COLUMN `creation`;
--> statement-breakpoint
ALTER TABLE `design_completions` DROP COLUMN `target_id`;
--> statement-breakpoint
ALTER TABLE `design_completions` DROP COLUMN `source_seq`;
