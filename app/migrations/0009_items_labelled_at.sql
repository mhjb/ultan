-- LBL-4: when a copy's labels were confirmed as printed and stuck on. New copies start unlabelled (NULL) and stay
-- off "Recently added" (OPAC-10) until staff mark them labelled on the Labels page. Copies already in the
-- catalogue are on the shelves with labels, so they count as labelled from when they were acquired.
ALTER TABLE `items` ADD `labelled_at` text;
UPDATE `items` SET `labelled_at` = coalesce(`date_acquired`, '2000-01-01');
