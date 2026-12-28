-- OPAC-10, KOHA-4: with crawlers opening the home page and old record links all day, both lookups need an index.
-- Before these, each home page view read every item and each old record link read every record.
CREATE INDEX IF NOT EXISTS `items_newest_labelled` ON `items` (`date_acquired` DESC, `record_id` DESC) WHERE `labelled_at` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `records_koha_biblionumber` ON `records` (`koha_biblionumber`) WHERE `koha_biblionumber` IS NOT NULL;
