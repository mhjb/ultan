-- Hand-written. Drizzle Kit cannot describe FTS5 virtual tables.
CREATE VIRTUAL TABLE `records_fts` USING fts5(
  title,
  identifiers,
  author,
  subject,
  series,
  call_number,
  notes,
  content='',
  tokenize = 'unicode61 remove_diacritics 2'
);
