CREATE TABLE `snapshot_blocks` (
	`tab` text NOT NULL,
	`version` integer NOT NULL,
	`position` integer NOT NULL,
	`node` text NOT NULL,
	PRIMARY KEY(`tab`, `version`, `position`)
);
