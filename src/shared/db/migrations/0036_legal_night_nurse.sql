CREATE TABLE `subagent_usage` (
	`conversation_id` text NOT NULL,
	`start_seq` integer NOT NULL,
	`end_seq` integer NOT NULL,
	`api_provider` text,
	`usage_by_model` text,
	`session_id` text,
	`cwd` text,
	`message_ids` text,
	PRIMARY KEY(`conversation_id`, `start_seq`),
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `completion_usage` ADD `api_provider` text;--> statement-breakpoint
ALTER TABLE `conversations` ADD `model_override` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `model_api_provider` text;--> statement-breakpoint
CREATE TEMP TABLE `_migration_defaults` AS
SELECT COALESCE(
  (SELECT CASE WHEN json_valid(value) THEN json_extract(value, '$') ELSE value END
     FROM settings WHERE key = 'default_agent'
       AND (CASE WHEN json_valid(value) THEN json_extract(value, '$') ELSE value END) IN ('claude', 'codex', 'dsh')),
  (SELECT agent FROM (
      SELECT agent, COUNT(*) AS c FROM projects
      WHERE removed_at IS NULL AND agent IN ('claude', 'codex', 'dsh')
      GROUP BY agent
      ORDER BY c DESC, CASE agent WHEN 'claude' THEN 0 WHEN 'codex' THEN 1 ELSE 2 END
   ) LIMIT 1),
  'claude'
) AS old_agent;--> statement-breakpoint
CREATE TEMP TABLE `_migration_model` AS
SELECT CASE WHEN json_valid(value) THEN json_extract(value, '$') ELSE NULL END AS model
FROM settings WHERE key = 'default_model';--> statement-breakpoint
DELETE FROM settings WHERE key = 'dsh.path';--> statement-breakpoint
DELETE FROM settings WHERE key IN ('default_api_provider', 'default_model');--> statement-breakpoint
INSERT INTO settings (key, value)
SELECT 'default_api_provider', '"default"' FROM `_migration_defaults` WHERE old_agent IN ('dsh', 'claude');--> statement-breakpoint
INSERT INTO settings (key, value)
SELECT 'default_model', json_quote(model) FROM `_migration_model`
WHERE model IS NOT NULL AND model <> '' AND (
  ((SELECT old_agent FROM `_migration_defaults`) = 'claude' AND model IN ('opus', 'sonnet', 'haiku'))
  OR (SELECT old_agent FROM `_migration_defaults`) = 'codex'
);--> statement-breakpoint
INSERT INTO settings (key, value)
SELECT 'default_agent', CASE WHEN old_agent IN ('dsh', 'claude') THEN '"claude"' ELSE '"codex"' END
FROM `_migration_defaults`
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'default_agent');--> statement-breakpoint
UPDATE settings SET value = CASE WHEN (SELECT old_agent FROM `_migration_defaults`) IN ('dsh', 'claude') THEN '"claude"' ELSE '"codex"' END
WHERE key = 'default_agent';--> statement-breakpoint
UPDATE projects SET agent = 'claude', api_provider = 'default', model = NULL, model_api_provider = NULL, settings_revision = settings_revision + 1
WHERE agent = 'dsh';--> statement-breakpoint
UPDATE projects SET
  api_provider = NULL,
  model = CASE
    WHEN (SELECT old_agent FROM `_migration_defaults`) IN ('dsh', 'claude')
      AND model IS NOT NULL AND model NOT IN ('opus', 'sonnet', 'haiku')
    THEN NULL ELSE model END,
  settings_revision = settings_revision + 1
WHERE agent IS NULL AND (
  api_provider IS NOT NULL
  OR (model IS NOT NULL
    AND (SELECT old_agent FROM `_migration_defaults`) IN ('dsh', 'claude')
    AND model NOT IN ('opus', 'sonnet', 'haiku'))
);--> statement-breakpoint
UPDATE projects SET model = NULL, settings_revision = settings_revision + 1
WHERE agent = 'claude' AND model IS NOT NULL AND model NOT IN ('opus', 'sonnet', 'haiku');--> statement-breakpoint
UPDATE projects SET model_api_provider = CASE
  WHEN model IS NOT NULL AND COALESCE(agent, CASE WHEN (SELECT old_agent FROM `_migration_defaults`) = 'dsh' THEN 'claude' ELSE (SELECT old_agent FROM `_migration_defaults`) END) = 'claude'
  THEN 'default' ELSE NULL END;--> statement-breakpoint
DROP TABLE `_migration_defaults`;--> statement-breakpoint
DROP TABLE `_migration_model`;
