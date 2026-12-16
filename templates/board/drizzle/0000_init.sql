CREATE TABLE `items` (
	`key` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`owner` text,
	`status` text NOT NULL,
	`note` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `items_status` ON `items` (`status`);