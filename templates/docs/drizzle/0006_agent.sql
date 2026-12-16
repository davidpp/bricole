CREATE TABLE `agent_calls` (
	`by` text NOT NULL,
	`op_id` text NOT NULL,
	`rev` integer NOT NULL,
	`ack` text NOT NULL,
	PRIMARY KEY(`by`, `op_id`)
);
--> statement-breakpoint
CREATE TABLE `requests` (
	`id` text PRIMARY KEY NOT NULL,
	`by` text NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	`preset` text,
	`tab` text NOT NULL,
	`block` text NOT NULL,
	`quote` text,
	`start` integer,
	`end` integer,
	`context` text NOT NULL,
	`rev` integer NOT NULL,
	`at` text NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`note` text,
	`answered_rev` integer,
	`answered_at` text
);
--> statement-breakpoint
CREATE INDEX `requests_by_state` ON `requests` (`by`,`state`);