DELETE FROM `stats_tasks`;
--> statement-breakpoint
DELETE FROM `stats_subagent_rounds`;
--> statement-breakpoint
DELETE FROM `stats_conversations`;
--> statement-breakpoint
DELETE FROM `settings` WHERE `key` = 'stats_aggregated_at';
--> statement-breakpoint
ALTER TABLE `stats_tasks` DROP COLUMN `developer`;
--> statement-breakpoint
ALTER TABLE `stats_tasks` DROP COLUMN `stopped`;
