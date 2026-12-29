-- OPAC-14: the bookshelf on a record page reads a few copies either side of one call number, straight from this index.
CREATE INDEX IF NOT EXISTS `items_shelf` ON `items` (`call_number_sort`, `id`, `record_id`, `lost`, `withdrawn`) WHERE `lost` = 0 AND `withdrawn` = 0 AND `call_number_sort` != '';
