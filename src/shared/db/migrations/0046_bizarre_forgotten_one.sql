ALTER TABLE `projects` ADD `sort_order` integer;
--> statement-breakpoint
UPDATE `projects` SET `sort_order` = rowid;
