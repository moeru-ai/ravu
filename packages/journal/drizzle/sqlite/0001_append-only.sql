CREATE TRIGGER `entries_no_update` BEFORE UPDATE OF `at`, `caused_by`, `id`, `key`, `kind`, `seq`, `v` ON `entries`
  BEGIN SELECT RAISE(ABORT, 'entries are append-only'); END;
--> statement-breakpoint
CREATE TRIGGER `entries_no_delete` BEFORE DELETE ON `entries`
  BEGIN SELECT RAISE(ABORT, 'entries are append-only'); END;
