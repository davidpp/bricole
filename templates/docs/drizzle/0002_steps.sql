CREATE TABLE `snapshots` (
	`tab` text NOT NULL,
	`version` integer NOT NULL,
	`rev` integer NOT NULL,
	`blocks` text NOT NULL,
	PRIMARY KEY(`tab`, `version`)
);
--> statement-breakpoint
CREATE TABLE `steps` (
	`tab` text NOT NULL,
	`version` integer NOT NULL,
	`rev` integer NOT NULL,
	`step` text NOT NULL,
	`client` text NOT NULL,
	`author` text,
	`at` text NOT NULL,
	PRIMARY KEY(`tab`, `version`)
);
--> statement-breakpoint
CREATE INDEX `steps_rev` ON `steps` (`rev`);--> statement-breakpoint
ALTER TABLE `tabs` ADD `version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tabs` ADD `deleted` integer;