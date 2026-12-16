CREATE TABLE `suggestions` (
	`id` text PRIMARY KEY NOT NULL,
	`tab` text NOT NULL,
	`author` text,
	`at` text NOT NULL,
	`state` text NOT NULL,
	`decided_by` text,
	`decided_at` text
);
--> statement-breakpoint
CREATE INDEX `suggestions_author` ON `suggestions` (`author`);