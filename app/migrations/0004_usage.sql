CREATE TABLE `usage_days` (
  `day` text NOT NULL,
  `kind` text NOT NULL,
  `label` text NOT NULL,
  `count` integer DEFAULT 0 NOT NULL,
  PRIMARY KEY (`day`, `kind`, `label`)
);

CREATE TABLE `local_uses` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `item_id` integer NOT NULL,
  `at` text NOT NULL,
  `actor_type` text NOT NULL,
  FOREIGN KEY (`item_id`) REFERENCES `items`(`id`)
);

CREATE TABLE `topic_suggestions` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `record_id` integer NOT NULL,
  `heading` text NOT NULL,
  `source` text NOT NULL,
  `confidence` text DEFAULT '' NOT NULL,
  `status` text DEFAULT 'pending' NOT NULL,
  `created_at` text NOT NULL,
  FOREIGN KEY (`record_id`) REFERENCES `records`(`id`)
);
