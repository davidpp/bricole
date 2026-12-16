CREATE TABLE `todos` (
	`key` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`done_by` text,
	`done_at` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
