DELETE FROM `settings` WHERE `key` IN ('harness_repository', 'harness_state');
--> statement-breakpoint
DELETE FROM `improvements` WHERE `target` = 'harness' AND `state` IN ('open', 'applying');
--> statement-breakpoint
ALTER TABLE `lesson_candidates` DROP COLUMN `harness`;
