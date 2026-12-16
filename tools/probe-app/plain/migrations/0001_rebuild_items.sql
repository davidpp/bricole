-- drizzle-kit's rebuild for making items.text nullable. On Durable Object SQLite the pragma is
-- ignored, so dropping items cascades into notes: the runner must refuse this file.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`text` text
);
--> statement-breakpoint
INSERT INTO `__new_items`("id", "text") SELECT "id", "text" FROM `items`;--> statement-breakpoint
DROP TABLE `items`;--> statement-breakpoint
ALTER TABLE `__new_items` RENAME TO `items`;--> statement-breakpoint
PRAGMA foreign_keys=ON;
