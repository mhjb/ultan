CREATE TABLE `ai_usage` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `at` text NOT NULL,
  `month` text NOT NULL,
  `actor` text DEFAULT '' NOT NULL,
  `provider` text NOT NULL,
  `model` text NOT NULL,
  `input_tokens` integer DEFAULT 0 NOT NULL,
  `output_tokens` integer DEFAULT 0 NOT NULL,
  `cost_usd` real DEFAULT 0 NOT NULL,
  `cost_nzd` real DEFAULT 0 NOT NULL
);
CREATE INDEX `ai_usage_month` ON `ai_usage` (`month`);
