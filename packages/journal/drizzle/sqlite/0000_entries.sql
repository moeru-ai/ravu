CREATE TABLE `entries` (
	`at` integer NOT NULL,
	`caused_by` text,
	`data` text NOT NULL,
	`id` text NOT NULL,
	`key` text,
	`kind` text NOT NULL,
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`v` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `entries_id_unique` ON `entries` (`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `entries_key_unique` ON `entries` (`key`);--> statement-breakpoint
CREATE INDEX `entries_kind` ON `entries` (`kind`,`seq`);--> statement-breakpoint
CREATE INDEX `entries_caused` ON `entries` (`seq`) WHERE caused_by IS NOT NULL;