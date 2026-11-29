-- OPAC-10: "Recently returned" on the catalogue home page reads the newest returns through this index,
-- so a page view touches a few dozen loans rather than the whole table (see the Nov 2026 D1 read spike).
CREATE INDEX IF NOT EXISTS `loans_returned_at` ON `loans` (`returned_at`) WHERE `returned_at` IS NOT NULL;
