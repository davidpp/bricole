CREATE TABLE `file_chunks` (
	`file` text NOT NULL,
	`seq` integer NOT NULL,
	`data` blob NOT NULL,
	PRIMARY KEY(`file`, `seq`)
);
--> statement-breakpoint
CREATE TABLE `files` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`size` integer NOT NULL,
	`width` integer,
	`height` integer,
	`origin` text,
	`chunks` integer NOT NULL,
	`complete` integer NOT NULL,
	`by` text,
	`at` text NOT NULL
);
