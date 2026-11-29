-- NOTE-7: switch email notices on for one borrower at a time while the library-wide setting is still off.
ALTER TABLE `patrons` ADD `notices_enabled` integer DEFAULT 0 NOT NULL;
