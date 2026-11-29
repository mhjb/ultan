-- CIRC-11: barcode lookups ignore case (a scanner or keyboard may send "a05476" for "A05476").
-- Hand-written, like the FTS5 table: not declared in the Drizzle schema. Not unique, so an
-- existing pair of barcodes that differ only by case cannot make this migration fail.
CREATE INDEX IF NOT EXISTS `items_barcode_nocase` ON `items` (`barcode` COLLATE NOCASE);
