CREATE TEMP TABLE migrated_conversations AS SELECT id FROM conversations WHERE kind IN ('triage', 'design', 'impl');--> statement-breakpoint
INSERT INTO lesson_scans (conversation_id, through_seq, scanned_at) SELECT c.id, c.last_seq, CAST(strftime('%s', 'now') AS INTEGER) * 1000 FROM conversations c WHERE c.id IN (SELECT id FROM migrated_conversations) OR c.parent_conversation_id IN (SELECT id FROM migrated_conversations) ON CONFLICT(conversation_id) DO UPDATE SET through_seq = excluded.through_seq, scanned_at = excluded.scanned_at;--> statement-breakpoint
UPDATE conversations SET kind = 'chat', stage = NULL, stage_changed_at = NULL, closed_at = COALESCE(closed_at, CAST(strftime('%s', 'now') AS INTEGER) * 1000) WHERE id IN (SELECT id FROM migrated_conversations);--> statement-breakpoint
UPDATE worktrees SET origin = 'user' WHERE origin = 'flow';--> statement-breakpoint
DELETE FROM improvements WHERE kind IN ('revert', 'criteria') OR target = 'sukuna';--> statement-breakpoint
UPDATE lessons SET target = 'none' WHERE target = 'sukuna';--> statement-breakpoint
UPDATE queued_instructions SET stock_item_id = NULL WHERE stock_item_id IN (SELECT id FROM stock_items WHERE json_valid(quote) AND json_extract(quote, '$.kind') IN ('design_diff', 'pr_diff'));--> statement-breakpoint
DELETE FROM stock_items WHERE json_valid(quote) AND json_extract(quote, '$.kind') IN ('design_diff', 'pr_diff');--> statement-breakpoint
DELETE FROM notifications WHERE target_kind = 'issue';--> statement-breakpoint
UPDATE notifications SET dismissed_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000 WHERE dismissed_at IS NULL AND target_kind = 'conversation' AND target_id IN (SELECT id FROM conversations WHERE id IN (SELECT id FROM migrated_conversations) OR parent_conversation_id IN (SELECT id FROM migrated_conversations));--> statement-breakpoint
DELETE FROM settings WHERE key IN ('flow_paused', 'sukuna_project');--> statement-breakpoint
DROP TABLE `issue_dependencies`;--> statement-breakpoint
DROP TABLE `issue_events`;--> statement-breakpoint
DROP TABLE `issues`;--> statement-breakpoint
DROP TABLE `pr_snapshots`;--> statement-breakpoint
DROP INDEX `conversations_issue_id_index`;--> statement-breakpoint
ALTER TABLE `conversations` DROP COLUMN `issue_id`;--> statement-breakpoint
ALTER TABLE `conversations` DROP COLUMN `no_question_turn_at`;--> statement-breakpoint
ALTER TABLE `improvements` DROP COLUMN `reverts_id`;--> statement-breakpoint
ALTER TABLE `improvements` DROP COLUMN `issue_kind`;--> statement-breakpoint
ALTER TABLE `improvements` DROP COLUMN `issue_body`;--> statement-breakpoint
ALTER TABLE `improvements` DROP COLUMN `issue_id`;--> statement-breakpoint
ALTER TABLE `improvements` DROP COLUMN `criteria_id`;--> statement-breakpoint
ALTER TABLE `improvements` DROP COLUMN `watch_result`;--> statement-breakpoint
ALTER TABLE `projects` DROP COLUMN `uses_github`;--> statement-breakpoint
ALTER TABLE `projects` DROP COLUMN `design_merge_mode`;--> statement-breakpoint
ALTER TABLE `projects` DROP COLUMN `auto_stages`;--> statement-breakpoint
ALTER TABLE `projects` DROP COLUMN `impl_concurrency`;--> statement-breakpoint
ALTER TABLE `projects` DROP COLUMN `confirm_before_merge_default`;--> statement-breakpoint
ALTER TABLE `projects` DROP COLUMN `flow_paused`;--> statement-breakpoint
ALTER TABLE `stock_items` DROP COLUMN `github_comment_url`;--> statement-breakpoint
ALTER TABLE `worktrees` DROP COLUMN `issue_id`;--> statement-breakpoint
ALTER TABLE `worktrees` DROP COLUMN `port_slot`;--> statement-breakpoint
DROP TABLE migrated_conversations;
