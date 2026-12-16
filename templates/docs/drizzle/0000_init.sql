CREATE TABLE `blocks` (
	`id` text PRIMARY KEY NOT NULL,
	`tab` text NOT NULL,
	`position` integer NOT NULL,
	`node` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `blocks_tab_position` ON `blocks` (`tab`,`position`);--> statement-breakpoint
CREATE TABLE `document` (
	`key` text PRIMARY KEY NOT NULL,
	`v` integer NOT NULL,
	`rev` integer NOT NULL,
	`lang` text NOT NULL,
	`text_font` text NOT NULL,
	`heading_font` text NOT NULL,
	`wide` integer NOT NULL,
	`updated_by` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `tabs` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`sort` text NOT NULL,
	`parent` text,
	`rev` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tabs_parent` ON `tabs` (`parent`);