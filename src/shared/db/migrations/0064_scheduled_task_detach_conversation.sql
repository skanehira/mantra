UPDATE `scheduled_tasks`
SET
	`target_kind` = 'new_once',
	`target_project_id` = (
		SELECT `project_id` FROM `conversations`
		WHERE `conversations`.`id` = `scheduled_tasks`.`target_conversation_id`
	),
	`target_conversation_id` = NULL,
	`agent` = NULL,
	`api_provider` = NULL,
	`model` = NULL
WHERE `target_kind` = 'conversation';
