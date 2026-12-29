import { sql } from "drizzle-orm";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const branches = sqliteTable("branches", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  address: text("address").notNull().default(""),
  openingHours: text("opening_hours").notNull().default(""),
  contactEmail: text("contact_email").notNull().default(""),
});

export const records = sqliteTable("records", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  marc: text("marc").notNull(),
  title: text("title").notNull().default(""),
  titleSort: text("title_sort").notNull().default(""),
  author: text("author").notNull().default(""),
  authorSort: text("author_sort").notNull().default(""),
  publisher: text("publisher").notNull().default(""),
  pubYear: text("pub_year").notNull().default(""),
  edition: text("edition").notNull().default(""),
  isbns: text("isbns").notNull().default("[]"),
  lccn: text("lccn").notNull().default(""),
  lcClass: text("lc_class").notNull().default(""),
  dewey: text("dewey").notNull().default(""),
  subjects: text("subjects").notNull().default("[]"),
  series: text("series").notNull().default(""),
  notes: text("notes").notNull().default(""),
  searchText: text("search_text").notNull().default(""),
  kohaBiblionumber: integer("koha_biblionumber"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [index("records_koha_biblionumber").on(table.kohaBiblionumber).where(sql`koha_biblionumber is not null`)]);

export const items = sqliteTable(
  "items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    recordId: integer("record_id").notNull().references(() => records.id),
    homeBranch: text("home_branch").notNull(),
    currentBranch: text("current_branch").notNull(),
    barcode: text("barcode").notNull(),
    callNumber: text("call_number").notNull().default(""),
    callNumberSort: text("call_number_sort").notNull().default(""),
    itemType: text("item_type").notNull(),
    collection: text("collection").notNull().default(""),
    location: text("location").notNull().default(""),
    enumchron: text("enumchron").notNull().default(""),
    copyNumber: text("copy_number").notNull().default(""),
    notForLoan: integer("not_for_loan").notNull().default(0),
    lost: integer("lost").notNull().default(0),
    withdrawn: integer("withdrawn").notNull().default(0),
    damaged: integer("damaged").notNull().default(0),
    publicNote: text("public_note").notNull().default(""),
    staffNote: text("staff_note").notNull().default(""),
    dateAcquired: text("date_acquired"),
    /** LBL-4: set when staff confirm the copy is labelled; null keeps it off Recently added. */
    labelledAt: text("labelled_at"),
    dateLastSeen: text("date_last_seen"),
    totalLoans: integer("total_loans").notNull().default(0),
    kohaItemnumber: integer("koha_itemnumber"),
  },
  (table) => [uniqueIndex("items_barcode").on(table.barcode), index("items_record").on(table.recordId), index("items_shelf").on(table.callNumberSort, table.id, table.recordId, table.lost, table.withdrawn).where(sql`lost = 0 and withdrawn = 0 and call_number_sort != ''`), index("items_newest_labelled").on(sql`date_acquired desc`, sql`record_id desc`).where(sql`labelled_at is not null`)],
);

export const authorities = sqliteTable("authorities", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  type: text("type").notNull(),
  heading: text("heading").notNull(),
  headingNorm: text("heading_norm").notNull(),
  marc: text("marc").notNull(),
  kohaAuthid: integer("koha_authid"),
});

export const recordAuthorities = sqliteTable(
  "record_authorities",
  {
    recordId: integer("record_id").notNull().references(() => records.id),
    authorityId: integer("authority_id").notNull().references(() => authorities.id),
    tag: text("tag").notNull(),
    fieldIndex: integer("field_index").notNull(),
  },
  (table) => [primaryKey({ columns: [table.recordId, table.tag, table.fieldIndex] })],
);

export const patrons = sqliteTable("patrons", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  cardNumber: text("card_number").notNull(),
  surname: text("surname").notNull().default(""),
  firstName: text("first_name").notNull().default(""),
  preferredName: text("preferred_name").notNull().default(""),
  category: text("category").notNull(),
  email: text("email").notNull().default(""),
  phone: text("phone").notNull().default(""),
  expiry: text("expiry"),
  staffNote: text("staff_note").notNull().default(""),
  restrictedUntil: text("restricted_until"),
  restrictionNote: text("restriction_note").notNull().default(""),
  anonymisedAt: text("anonymised_at"),
  status: text("status").notNull().default("active"),
  phoneCircEnabled: integer("phone_circ_enabled").notNull().default(0),
  noticesEnabled: integer("notices_enabled").notNull().default(0),
  phoneCircUntil: text("phone_circ_until"),
  phoneCircNote: text("phone_circ_note").notNull().default(""),
  extra: text("extra").notNull().default("{}"),
  photoKey: text("photo_key"),
  kohaBorrowernumber: integer("koha_borrowernumber"),
  mergedInto: integer("merged_into"),
}, (table) => [uniqueIndex("patrons_card").on(table.cardNumber), index("patrons_email").on(table.email)]);

export const loans = sqliteTable(
  "loans",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    itemId: integer("item_id").notNull().references(() => items.id),
    patronId: integer("patron_id").references(() => patrons.id),
    checkedOutAt: text("checked_out_at").notNull(),
    dueAt: text("due_at").notNull(),
    renewals: integer("renewals").notNull().default(0),
    returnedAt: text("returned_at"),
    channel: text("channel").notNull().default("desk"),
    kohaIssueId: text("koha_issue_id"),
  },
  (table) => [
    uniqueIndex("loans_one_open_per_item").on(table.itemId).where(sql`returned_at is null`),
    index("loans_patron").on(table.patronId),
    index("loans_returned_at").on(table.returnedAt).where(sql`returned_at is not null`),
  ],
);

export const holds = sqliteTable("holds", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  recordId: integer("record_id").notNull().references(() => records.id),
  itemId: integer("item_id").references(() => items.id),
  patronId: integer("patron_id").references(() => patrons.id),
  pickupBranch: text("pickup_branch").notNull(),
  placedAt: text("placed_at").notNull(),
  status: text("status").notNull(),
  waitingSince: text("waiting_since"),
  expiresAt: text("expires_at"),
  priority: integer("priority").notNull().default(0),
  kohaReserveId: text("koha_reserve_id"),
});

export const loanRules = sqliteTable("loan_rules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  patronCategory: text("patron_category").notNull(),
  itemType: text("item_type").notNull(),
  branch: text("branch"),
  loanDays: integer("loan_days").notNull(),
  renewals: integer("renewals").notNull(),
  renewalDays: integer("renewal_days").notNull(),
  maxLoans: integer("max_loans"),
  holdsAllowed: integer("holds_allowed"),
});

export const closedDays = sqliteTable("closed_days", {
  date: text("date").primaryKey(),
  reason: text("reason").notNull().default(""),
});

export const notices = sqliteTable("notices", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  patronId: integer("patron_id").references(() => patrons.id),
  kind: text("kind").notNull(),
  body: text("body").notNull(),
  sentAt: text("sent_at").notNull(),
  status: text("status").notNull(),
  error: text("error").notNull().default(""),
});

export const noticeTemplates = sqliteTable("notice_templates", {
  kind: text("kind").primaryKey(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
});

export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  at: text("at").notNull(),
  actorType: text("actor_type").notNull(),
  actorId: text("actor_id").notNull().default(""),
  action: text("action").notNull(),
  itemId: integer("item_id"),
  patronId: integer("patron_id"),
  details: text("details").notNull().default("{}"),
});

export const staffUsers = sqliteTable("staff_users", {
  email: text("email").primaryKey(),
  name: text("name").notNull().default(""),
  role: text("role").notNull(),
  active: integer("active").notNull().default(1),
  branchCode: text("branch_code"),
});

export const kioskDevices = sqliteTable("kiosk_devices", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull(),
  branchCode: text("branch_code"),
  createdAt: text("created_at").notNull(),
  lastSeenAt: text("last_seen_at"),
  revokedAt: text("revoked_at"),
});

export const lists = sqliteTable("lists", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  owner: text("owner").notNull(),
});

export const listEntries = sqliteTable(
  "list_entries",
  {
    listId: integer("list_id").notNull().references(() => lists.id),
    recordId: integer("record_id").notNull().references(() => records.id),
    position: integer("position").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.listId, table.recordId] })],
);

export const labelProfiles = sqliteTable("label_profiles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  template: text("template").notNull(),
  nudgeXMm: text("nudge_x_mm").notNull().default("0"),
  nudgeYMm: text("nudge_y_mm").notNull().default("0"),
});

export const labelQueue = sqliteTable("label_queue", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  itemId: integer("item_id").notNull().references(() => items.id),
  kind: text("kind").notNull(),
  addedAt: text("added_at").notNull(),
});

export const lookups = sqliteTable(
  "lookups",
  {
    kind: text("kind").notNull(),
    code: text("code").notNull(),
    label: text("label").notNull(),
    notForLoan: integer("not_for_loan").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.kind, table.code] })],
);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const revisions = sqliteTable("revisions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  action: text("action").notNull(),
  source: text("source").notNull(),
  actor: text("actor").notNull().default(""),
  at: text("at").notNull(),
  note: text("note").notNull().default(""),
  before: text("before").notNull().default(""),
  after: text("after").notNull().default(""),
  batchId: text("batch_id"),
});

export const patronIdentities = sqliteTable("patron_identities", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  patronId: integer("patron_id").notNull().references(() => patrons.id),
  provider: text("provider").notNull(),
  subject: text("subject").notNull(),
  email: text("email").notNull().default(""),
  createdAt: text("created_at").notNull(),
});

export const sessions = sqliteTable("sessions", {
  idHash: text("id_hash").primaryKey(),
  email: text("email").notNull().default(""),
  patronId: integer("patron_id"),
  staffRole: text("staff_role"),
  csrfToken: text("csrf_token").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
  oauthState: text("oauth_state"),
  oauthVerifier: text("oauth_verifier"),
});

export const loginTokens = sqliteTable("login_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  email: text("email").notNull(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
});

export const usageDays = sqliteTable(
  "usage_days",
  {
    day: text("day").notNull(),
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    count: integer("count").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.day, table.kind, table.label] })],
);

export const localUses = sqliteTable("local_uses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  itemId: integer("item_id").notNull().references(() => items.id),
  at: text("at").notNull(),
  actorType: text("actor_type").notNull(),
});

export const topicSuggestions = sqliteTable("topic_suggestions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  recordId: integer("record_id").notNull().references(() => records.id),
  heading: text("heading").notNull(),
  source: text("source").notNull(),
  confidence: text("confidence").notNull().default(""),
  status: text("status").notNull().default("pending"),
  createdAt: text("created_at").notNull(),
});

export const pushSubscriptions = sqliteTable("push_subscriptions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  patronId: integer("patron_id").notNull().references(() => patrons.id),
  endpoint: text("endpoint").notNull(),
  keys: text("keys").notNull(),
  userAgent: text("user_agent").notNull().default(""),
  createdAt: text("created_at").notNull(),
  lastSuccessAt: text("last_success_at"),
});

export const aiUsage = sqliteTable(
  "ai_usage",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    month: text("month").notNull(),
    actor: text("actor").notNull().default(""),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costUsd: real("cost_usd").notNull().default(0),
    costNzd: real("cost_nzd").notNull().default(0),
  },
  (table) => [index("ai_usage_month").on(table.month)],
);
