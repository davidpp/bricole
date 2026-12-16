-- Fails on its second statement, so the first must roll back with it.
CREATE TABLE `tags` (`id` integer PRIMARY KEY NOT NULL);
--> statement-breakpoint
INSERT INTO `no_such_table` VALUES (1);
