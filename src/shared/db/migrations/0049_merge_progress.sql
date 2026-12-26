ALTER TABLE `conversation_merge_approvals` ADD `merging_started_at` integer;--> statement-breakpoint
ALTER TABLE `conversation_merge_approvals` ADD `merge_phase` text;--> statement-breakpoint
ALTER TABLE `conversation_merge_approvals` ADD `merge_issue` integer;--> statement-breakpoint
ALTER TABLE `conversation_merge_approvals` ADD `merge_error` text;