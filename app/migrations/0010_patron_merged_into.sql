-- PAT-6: a borrower merged into another keeps its row (old loans, audit and Koha ids still point at it),
-- hidden like an anonymised record, with merged_into naming the record that took over.
ALTER TABLE `patrons` ADD `merged_into` integer REFERENCES `patrons`(`id`);
