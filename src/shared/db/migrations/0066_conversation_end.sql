INSERT INTO conversation_stage_events (conversation_id, seq, stage, trigger, at)
SELECT c.id,
       COALESCE((SELECT MAX(e.seq) FROM conversation_stage_events e WHERE e.conversation_id = c.id), 0) + 1,
       CASE WHEN c.stage = 'design_completed' THEN 'design_completed' ELSE 'done' END,
       'manual',
       c.closed_at
FROM conversations c
WHERE c.kind = 'chat' AND c.closed_at IS NOT NULL
  AND COALESCE((SELECT e.stage FROM conversation_stage_events e WHERE e.conversation_id = c.id ORDER BY e.seq DESC LIMIT 1), 'reply')
      <> CASE WHEN c.stage = 'design_completed' THEN 'design_completed' ELSE 'done' END;
--> statement-breakpoint
DELETE FROM conversation_merge_approvals
WHERE merged_at IS NULL
  AND conversation_id IN (SELECT id FROM conversations WHERE kind = 'chat' AND closed_at IS NOT NULL);
--> statement-breakpoint
DELETE FROM conversation_merge_queue
WHERE conversation_id IN (SELECT id FROM conversations WHERE kind = 'chat' AND closed_at IS NOT NULL);
--> statement-breakpoint
DELETE FROM conversation_pr_merges
WHERE conversation_id IN (SELECT id FROM conversations WHERE kind = 'chat' AND closed_at IS NOT NULL);
--> statement-breakpoint
UPDATE conversations
SET stage = CASE WHEN stage = 'design_completed' THEN 'design_completed' ELSE 'done' END,
    stage_changed_at = closed_at,
    stage_manual = 1,
    closed_at = NULL
WHERE kind = 'chat' AND closed_at IS NOT NULL;
--> statement-breakpoint
DELETE FROM settings WHERE key LIKE 'conversation-close-withdraw:%';
