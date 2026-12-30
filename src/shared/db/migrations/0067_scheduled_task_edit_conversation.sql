ALTER TABLE `scheduled_tasks` ADD `edit_conversation_id` text;
--> statement-breakpoint
CREATE INDEX `scheduled_tasks_edit_conversation_id_index` ON `scheduled_tasks` (`edit_conversation_id`);
