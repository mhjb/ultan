CREATE TABLE `branches` (
  `code` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `address` text DEFAULT '' NOT NULL,
  `opening_hours` text DEFAULT '' NOT NULL,
  `contact_email` text DEFAULT '' NOT NULL
);

CREATE TABLE `records` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `marc` text NOT NULL,
  `title` text DEFAULT '' NOT NULL,
  `title_sort` text DEFAULT '' NOT NULL,
  `author` text DEFAULT '' NOT NULL,
  `author_sort` text DEFAULT '' NOT NULL,
  `publisher` text DEFAULT '' NOT NULL,
  `pub_year` text DEFAULT '' NOT NULL,
  `edition` text DEFAULT '' NOT NULL,
  `isbns` text DEFAULT '[]' NOT NULL,
  `lccn` text DEFAULT '' NOT NULL,
  `lc_class` text DEFAULT '' NOT NULL,
  `dewey` text DEFAULT '' NOT NULL,
  `subjects` text DEFAULT '[]' NOT NULL,
  `series` text DEFAULT '' NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `search_text` text DEFAULT '' NOT NULL,
  `koha_biblionumber` integer,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);

CREATE TABLE `items` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `record_id` integer NOT NULL,
  `home_branch` text NOT NULL,
  `current_branch` text NOT NULL,
  `barcode` text NOT NULL,
  `call_number` text DEFAULT '' NOT NULL,
  `call_number_sort` text DEFAULT '' NOT NULL,
  `item_type` text NOT NULL,
  `collection` text DEFAULT '' NOT NULL,
  `location` text DEFAULT '' NOT NULL,
  `enumchron` text DEFAULT '' NOT NULL,
  `copy_number` text DEFAULT '' NOT NULL,
  `not_for_loan` integer DEFAULT 0 NOT NULL,
  `lost` integer DEFAULT 0 NOT NULL,
  `withdrawn` integer DEFAULT 0 NOT NULL,
  `damaged` integer DEFAULT 0 NOT NULL,
  `public_note` text DEFAULT '' NOT NULL,
  `staff_note` text DEFAULT '' NOT NULL,
  `date_acquired` text,
  `date_last_seen` text,
  `total_loans` integer DEFAULT 0 NOT NULL,
  `koha_itemnumber` integer,
  FOREIGN KEY (`record_id`) REFERENCES `records`(`id`)
);
CREATE UNIQUE INDEX `items_barcode` ON `items` (`barcode`);
CREATE INDEX `items_record` ON `items` (`record_id`);

CREATE TABLE `authorities` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `type` text NOT NULL,
  `heading` text NOT NULL,
  `heading_norm` text NOT NULL,
  `marc` text NOT NULL,
  `koha_authid` integer
);

CREATE TABLE `record_authorities` (
  `record_id` integer NOT NULL,
  `authority_id` integer NOT NULL,
  `tag` text NOT NULL,
  `field_index` integer NOT NULL,
  PRIMARY KEY (`record_id`, `tag`, `field_index`),
  FOREIGN KEY (`record_id`) REFERENCES `records`(`id`),
  FOREIGN KEY (`authority_id`) REFERENCES `authorities`(`id`)
);

CREATE TABLE `patrons` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `card_number` text NOT NULL,
  `surname` text DEFAULT '' NOT NULL,
  `first_name` text DEFAULT '' NOT NULL,
  `preferred_name` text DEFAULT '' NOT NULL,
  `category` text NOT NULL,
  `email` text DEFAULT '' NOT NULL,
  `phone` text DEFAULT '' NOT NULL,
  `expiry` text,
  `staff_note` text DEFAULT '' NOT NULL,
  `restricted_until` text,
  `restriction_note` text DEFAULT '' NOT NULL,
  `anonymised_at` text,
  `status` text DEFAULT 'active' NOT NULL,
  `phone_circ_enabled` integer DEFAULT 0 NOT NULL,
  `phone_circ_until` text,
  `phone_circ_note` text DEFAULT '' NOT NULL,
  `extra` text DEFAULT '{}' NOT NULL,
  `koha_borrowernumber` integer
);
CREATE UNIQUE INDEX `patrons_card` ON `patrons` (`card_number`);
CREATE INDEX `patrons_email` ON `patrons` (`email`);

CREATE TABLE `loans` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `item_id` integer NOT NULL,
  `patron_id` integer,
  `checked_out_at` text NOT NULL,
  `due_at` text NOT NULL,
  `renewals` integer DEFAULT 0 NOT NULL,
  `returned_at` text,
  `channel` text DEFAULT 'desk' NOT NULL,
  `koha_issue_id` text,
  FOREIGN KEY (`item_id`) REFERENCES `items`(`id`),
  FOREIGN KEY (`patron_id`) REFERENCES `patrons`(`id`)
);
CREATE UNIQUE INDEX `loans_one_open_per_item` ON `loans` (`item_id`) WHERE `returned_at` IS NULL;
CREATE INDEX `loans_patron` ON `loans` (`patron_id`);

CREATE TABLE `holds` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `record_id` integer NOT NULL,
  `item_id` integer,
  `patron_id` integer,
  `pickup_branch` text NOT NULL,
  `placed_at` text NOT NULL,
  `status` text NOT NULL,
  `waiting_since` text,
  `expires_at` text,
  `priority` integer DEFAULT 0 NOT NULL,
  `koha_reserve_id` text,
  FOREIGN KEY (`record_id`) REFERENCES `records`(`id`),
  FOREIGN KEY (`item_id`) REFERENCES `items`(`id`),
  FOREIGN KEY (`patron_id`) REFERENCES `patrons`(`id`)
);

CREATE TABLE `loan_rules` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `patron_category` text NOT NULL,
  `item_type` text NOT NULL,
  `branch` text,
  `loan_days` integer NOT NULL,
  `renewals` integer NOT NULL,
  `renewal_days` integer NOT NULL,
  `max_loans` integer,
  `holds_allowed` integer
);

CREATE TABLE `closed_days` (
  `date` text PRIMARY KEY NOT NULL,
  `reason` text DEFAULT '' NOT NULL
);

CREATE TABLE `notices` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `patron_id` integer,
  `kind` text NOT NULL,
  `body` text NOT NULL,
  `sent_at` text NOT NULL,
  `status` text NOT NULL,
  `error` text DEFAULT '' NOT NULL,
  FOREIGN KEY (`patron_id`) REFERENCES `patrons`(`id`)
);

CREATE TABLE `notice_templates` (
  `kind` text PRIMARY KEY NOT NULL,
  `subject` text NOT NULL,
  `body` text NOT NULL
);

CREATE TABLE `audit_log` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `at` text NOT NULL,
  `actor_type` text NOT NULL,
  `actor_id` text DEFAULT '' NOT NULL,
  `action` text NOT NULL,
  `item_id` integer,
  `patron_id` integer,
  `details` text DEFAULT '{}' NOT NULL
);

CREATE TABLE `staff_users` (
  `email` text PRIMARY KEY NOT NULL,
  `name` text DEFAULT '' NOT NULL,
  `role` text NOT NULL,
  `active` integer DEFAULT 1 NOT NULL,
  `branch_code` text
);

CREATE TABLE `kiosk_devices` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `name` text NOT NULL,
  `token_hash` text NOT NULL,
  `branch_code` text,
  `created_at` text NOT NULL,
  `last_seen_at` text,
  `revoked_at` text
);

CREATE TABLE `lists` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `name` text NOT NULL,
  `owner` text NOT NULL
);

CREATE TABLE `list_entries` (
  `list_id` integer NOT NULL,
  `record_id` integer NOT NULL,
  `position` integer DEFAULT 0 NOT NULL,
  PRIMARY KEY (`list_id`, `record_id`),
  FOREIGN KEY (`list_id`) REFERENCES `lists`(`id`),
  FOREIGN KEY (`record_id`) REFERENCES `records`(`id`)
);

CREATE TABLE `label_profiles` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `name` text NOT NULL,
  `template` text NOT NULL,
  `nudge_x_mm` text DEFAULT '0' NOT NULL,
  `nudge_y_mm` text DEFAULT '0' NOT NULL
);

CREATE TABLE `label_queue` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `item_id` integer NOT NULL,
  `kind` text NOT NULL,
  `added_at` text NOT NULL,
  FOREIGN KEY (`item_id`) REFERENCES `items`(`id`)
);

CREATE TABLE `lookups` (
  `kind` text NOT NULL,
  `code` text NOT NULL,
  `label` text NOT NULL,
  `not_for_loan` integer DEFAULT 0 NOT NULL,
  PRIMARY KEY (`kind`, `code`)
);

CREATE TABLE `settings` (
  `key` text PRIMARY KEY NOT NULL,
  `value` text NOT NULL
);

CREATE TABLE `revisions` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `entity_type` text NOT NULL,
  `entity_id` text NOT NULL,
  `action` text NOT NULL,
  `source` text NOT NULL,
  `actor` text DEFAULT '' NOT NULL,
  `at` text NOT NULL,
  `note` text DEFAULT '' NOT NULL,
  `before` text DEFAULT '' NOT NULL,
  `after` text DEFAULT '' NOT NULL,
  `batch_id` text
);

CREATE TABLE `patron_identities` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `patron_id` integer NOT NULL,
  `provider` text NOT NULL,
  `subject` text NOT NULL,
  `email` text DEFAULT '' NOT NULL,
  `created_at` text NOT NULL,
  FOREIGN KEY (`patron_id`) REFERENCES `patrons`(`id`)
);

CREATE TABLE `sessions` (
  `id_hash` text PRIMARY KEY NOT NULL,
  `email` text DEFAULT '' NOT NULL,
  `patron_id` integer,
  `staff_role` text,
  `csrf_token` text NOT NULL,
  `expires_at` text NOT NULL,
  `created_at` text NOT NULL
);

CREATE TABLE `login_tokens` (
  `token_hash` text PRIMARY KEY NOT NULL,
  `email` text NOT NULL,
  `expires_at` text NOT NULL,
  `used_at` text
);

CREATE TABLE `push_subscriptions` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `patron_id` integer NOT NULL,
  `endpoint` text NOT NULL,
  `keys` text NOT NULL,
  `user_agent` text DEFAULT '' NOT NULL,
  `created_at` text NOT NULL,
  `last_success_at` text,
  FOREIGN KEY (`patron_id`) REFERENCES `patrons`(`id`)
);

INSERT INTO `settings` (`key`, `value`) VALUES
  ('library_name', 'Library'),
  ('library_short_name', 'Library'),
  ('timezone', 'Pacific/Auckland'),
  ('due_soon_days', '3'),
  ('overdue_days', '[1,14,28]');

INSERT INTO `loan_rules` (`patron_category`, `item_type`, `branch`, `loan_days`, `renewals`, `renewal_days`, `max_loans`, `holds_allowed`)
VALUES ('*', '*', NULL, 28, 2, 28, 20, 5);

INSERT INTO `lookups` (`kind`, `code`, `label`, `not_for_loan`) VALUES
  ('item_type', 'BOOK', 'Book', 0),
  ('item_type', 'REF', 'Reference', 1),
  ('patron_category', 'STUDENT', 'Student', 0),
  ('patron_category', 'STAFF', 'Staff', 0),
  ('patron_category', 'COMMUNITY', 'Community', 0);

INSERT INTO `notice_templates` (`kind`, `subject`, `body`) VALUES
  ('digest', 'Library notice', '{{patron.first_name}}
{{#items}}{{item.title}}
{{/items}}');
