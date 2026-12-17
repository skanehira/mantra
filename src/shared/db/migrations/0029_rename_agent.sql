ALTER TABLE `cli_session_imports` RENAME COLUMN "provider" TO "agent";--> statement-breakpoint
ALTER TABLE `cli_session_workspaces` RENAME COLUMN "provider" TO "agent";--> statement-breakpoint
ALTER TABLE `conversations` RENAME COLUMN "provider" TO "agent";--> statement-breakpoint
ALTER TABLE `projects` RENAME COLUMN "provider" TO "agent";--> statement-breakpoint
DROP INDEX `cli_session_imports_provider_fork`;--> statement-breakpoint
CREATE INDEX `cli_session_imports_agent_fork` ON `cli_session_imports` (`agent`,`fork_session_id`);--> statement-breakpoint
UPDATE conversation_events SET type = 'agent_changed' WHERE type = 'provider_changed';--> statement-breakpoint
UPDATE settings SET key = 'improvement_agent' WHERE key = 'improvement_provider';--> statement-breakpoint
UPDATE conversation_events
SET payload = json_remove(json_set(payload, '$.agent.agent', json_extract(payload, '$.agent.provider')), '$.agent.provider')
WHERE type = 'turn_end' AND json_valid(payload) AND json_type(payload, '$.agent.provider') = 'text';--> statement-breakpoint
UPDATE lesson_candidates
SET agent = json_remove(json_set(agent, '$.agent', json_extract(agent, '$.provider')), '$.provider')
WHERE json_valid(agent) AND json_type(agent, '$.provider') = 'text';--> statement-breakpoint
UPDATE settings
SET value = json_remove(json_set(value, '$.expectedAgentRevision', json_extract(value, '$.expectedProviderRevision')), '$.expectedProviderRevision')
WHERE key GLOB 'runner-stock-send:*:selection' AND json_valid(value) AND json_type(value, '$.expectedProviderRevision') = 'integer';
