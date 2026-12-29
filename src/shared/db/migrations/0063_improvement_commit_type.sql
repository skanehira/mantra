ALTER TABLE `improvements` ADD `commit_type` text DEFAULT 'docs' NOT NULL;
--> statement-breakpoint
ALTER TABLE `improvements` ADD `change_type` text DEFAULT 'behavioral' NOT NULL;
