-- CIRC-6: checking a copy out to a borrower now fills their own hold on that record.
-- Before that, the hold stayed open, and check-in put the copy back on the hold shelf for the
-- same borrower. Close every open hold whose borrower has since borrowed a copy of the record.
UPDATE `holds` SET `status` = 'filled'
WHERE `status` IN ('queued', 'waiting')
  AND `patron_id` IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM `loans` l JOIN `items` i ON i.`id` = l.`item_id`
    WHERE i.`record_id` = `holds`.`record_id`
      AND l.`patron_id` = `holds`.`patron_id`
      AND l.`checked_out_at` >= `holds`.`placed_at`
  );
