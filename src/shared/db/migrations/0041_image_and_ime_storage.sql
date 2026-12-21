CREATE TABLE `image_blobs` (
	`hash` text PRIMARY KEY NOT NULL,
	`media_type` text NOT NULL,
	`bytes` integer NOT NULL,
	`data` blob NOT NULL
);
--> statement-breakpoint
CREATE TABLE `conversation_images` (
	`conversation_id` text NOT NULL,
	`image_id` text NOT NULL,
	`blob_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`conversation_id`, `image_id`),
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`blob_hash`) REFERENCES `image_blobs`(`hash`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `conversation_images_blob_hash_index` ON `conversation_images` (`blob_hash`);
--> statement-breakpoint
CREATE TABLE `ime_learning` (
	`name` text PRIMARY KEY NOT NULL,
	`content` blob NOT NULL
);
