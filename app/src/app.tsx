import bwipjs from "bwip-js/browser";
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { exchangeGoogleCode, type GoogleProfile } from "./auth/google.ts";
import { buildGoogleAuthorizeUrl, newToken, pkceChallenge, safeEqual, sha256 } from "./auth/tokens.ts";
import { lcShapeWarning, lcSortKey, spineLines } from "./domain/call-number.ts";
import { nextItemBarcode } from "./domain/items.ts";
import { isDeepSearch, reachedFromSite } from "./domain/search-query.ts";
import { isRetiredKohaSearch, kohaTarget } from "./domain/koha-urls.ts";
import { holdStatusText, holdsToCsv, organizeStaffHolds, queuePosition } from "./domain/holds.ts";
import { LABEL_LAYOUT_SETTING, labelsFor, parseLabelLayout, resolveTemplate, toZpl, type LabelData, type LabelKind } from "./domain/labels.ts";
import { labelSheet } from "./web/label-sheet.ts";
import {
  authorClusterGroups,
  authorStringClusters,
  proposeTitleCleanup,
  replaceTitle245,
  titleNeedsCleanup,
} from "./domain/cleanup.ts";
import {
  cleanImportedMarc,
  copySourceSchema,
  createRateLimiter,
  defaultCopySources,
  formatCopyRevisionSource,
  normaliseCopyQuery,
  parseCopySources,
  type CopySource,
} from "./domain/copy-cataloguing.ts";
import { contentSecurityPolicy, cursorPartyScript, cursorPartyTag } from "./domain/cursor-party.ts";
import { analyticsToken, build008, nearDuplicateGroups, nearHeadingMatches, staffMayUseBranch, usageEvent, weeklySummary } from "./domain/finish.ts";
import { imprintToDraftForm, queryFromExtraction, type ImprintDraftForm, type PhotoSlot } from "./domain/imprint.ts";
import { duplicateWarning, extractRecord, linkExactHeadings, marcFromLines, marcFromQuickForm, marcRecordSchema, marcToLines, normaliseHeading, overlayMarc, type MarcRecord } from "./domain/marc.ts";
import { googleNameFill, loanIdsToAnonymise, nextCardNumber, patronPhotoKey, registrationIsApproved } from "./domain/patrons.ts";
import {
  bylineAuthorLinks,
  contributorsFromMarc,
  marcContributorFallback,
  recordDetailExtras,
  safeRecordFrom,
  titleFieldsFromMarc,
} from "./domain/record-opac.ts";
import { safeLocalPath } from "./domain/local-path.ts";
import { displayAuthor, displayTitle } from "./domain/text.ts";
import type { Database } from "./db/database.ts";
import { identity, theme, insertItem, insertRecord, loadTemplate, revisionStatement, setting, updateRecord } from "./db/queries.ts";
import { withLibraryIdentity, libraryName, libraryTheme } from "./lib/brand.ts";
import { themeAccent, themeOnAccent } from "./domain/theme.ts";
import {
  cancelHold,
  checkinBarcode,
  checkoutBarcode,
  openLoansForCheckin,
  placeHold,
  recordHoldQueue,
  renewLoan,
  setItemLost,
  staffCancelHold,
  staffHoldsReport,
} from "./services/circulation.ts";
import { forgivingSearch, recentlyAdded, recentlyReturned, recordPage, searchRecords, type SearchResult, type Widened } from "./services/search.ts";
import { shelfAlong, shelfAround } from "./services/shelf.ts";
import { ShelfBooks, ShelfSection } from "./web/shelf.tsx";
import { flashRedirect, takeFlash } from "./web/flash.ts";
import { isHtmx, renderDesk, renderDeskError } from "./web/htmx.ts";
import { csrfField, Layout } from "./web/layout.tsx";
import { PrivacyPage } from "./web/privacy.tsx";
import { StaffOverduesPage } from "./web/overdues.tsx";
import { organizeOverdues, overduesToCsv } from "./domain/overdues.ts";
import { staffOverdues } from "./services/overdues.ts";
import { type Mailer, signInMessage } from "./services/mail.ts";
import {
  absoluteUrl,
  catalogueDescription,
  DEFAULT_SOCIAL_IMAGE,
  homeDescription,
  homeTitle,
  recordDescription,
  SITE_SOCIAL_IMAGE_KEY,
  SITE_SOCIAL_IMAGE_PATH,
  SocialHead,
  type SocialImage,
} from "./web/seo.tsx";
import { staffShell } from "./web/staff-context.ts";
import { driveCopyStatus, LAST_BACKUP_KEY, saveBackup } from "./jobs/backup.ts";
import { previewNotices } from "./jobs/notices.ts";
import { calendarDate, formatDate } from "./domain/clock.ts";
import { COVER_ACCEPT, COVER_IMAGE_TYPES } from "./domain/images.ts";
import { holdReadyEmail, noticesAllowed } from "./domain/notices.ts";
import { renderEmailBody } from "./domain/email-templates.ts";
import { findLcCallNumber } from "./services/call-number-lookup.ts";
import {
  coverIsbnKey,
  coverRecordKey,
  fetchCoverForRecord,
  fetchGoogleBooksCoverById,
  fetchOpenLibraryCoverById,
  suggestGoogleBooksCovers,
  suggestOpenLibraryCovers,
} from "./services/covers.ts";
import { extractFromImprintPhotos, loadVisionConfig, monthlyVisionSpend } from "./services/imprint-extract.ts";
import { registerFinish } from "./routes/finish.tsx";
import { BACKUPS_PATH, DRIVE_STATE, finishDriveConnection, registerBackups } from "./routes/backups.tsx";
import { driveConnection } from "./services/google-drive.ts";
import { registerLabelSettings } from "./routes/label-settings.tsx";
import { registerPatronMerge } from "./routes/patron-merge.tsx";
import { fetchGooglePicture } from "./services/patron-photo.ts";
import { searchCatalogueSources, testCatalogueSource } from "./services/sru.ts";
import { AddRecordPage, CandidateList, CopySourcesPage, type SourceTestOutcome } from "./web/add-record.tsx";
import type { ObjectBucket, StoredObject } from "./storage.ts";
import { branchOptions, loadCodeLabels, lookupOptions } from "./services/lookups.ts";
import {
  AccountPage,
  AppHomePage,
  AuthPage,
  BrowsePage,
  ConfirmPage,
  DeskCheckinPage,
  DeskCheckoutPage,
  LendAnywayForm,
  DeskCheckoutWorkspace,
  ErrorPage,
  HomePage,
  ShowSearchPage,
  MessagePage,
  PatronEditPage,
  PatronListPage,
  PatronSuggestList,
  NoticesToggle,
  PhoneCircToggle,
  RecordPage,
  RegisterPage,
  RegisterStartPage,
  StaffHome,
  StaffHoldsReportPage,
  type DeskHold,
  type DeskPatron,
  type PatronFields,
  type SearchState,
  B_SUBCLASSES,
  LC_CLASSES,
} from "./web/pages.tsx";

function searchStateHref(state: SearchState): string {
  const params = new URLSearchParams();
  if (state.q) params.set("q", state.q);
  if (state.sort && state.sort !== "relevance") params.set("sort", state.sort);
  if (state.branch) params.set("branch", state.branch);
  if (state.type) params.set("type", state.type);
  if (state.collection) params.set("collection", state.collection);
  if (state.decade) params.set("decade", state.decade);
  if (state.lcc) params.set("lcc", state.lcc);
  if (state.au) params.set("au", state.au);
  if (state.su) params.set("su", state.su);
  if (state.available) params.set("available", state.available);
  if (state.offset) params.set("offset", String(state.offset));
  const qs = params.toString();
  return qs ? `/?${qs}` : "/";
}

export type AppOptions = {
  now?: () => Date;
  googleClientId?: string;
  googleClientSecret?: string;
  googleExchange?: (input: { code: string; verifier: string; redirectUri: string }) => Promise<GoogleProfile | null>;
  fetch?: typeof fetch;
  bootstrapAdminEmail?: string;
  secureCookies?: boolean;
  bucket?: ObjectBucket;
  /** Treat requests with no user agent as bots. Browsers always send one; the Worker turns this on. */
  missingUserAgentIsBot?: boolean;
  /** Dev sign-in shortcuts on loopback hosts. Defaults to on; the deployed Worker passes false. */
  allowDevSignIn?: boolean;
  /** Outgoing email (sign-in links). Without it the email sign-in form is hidden. */
  mail?: Mailer;
  /** Vision API key (Wrangler secret) for title-page photo extraction. */
  visionApiKey?: string;
  /** Cloudflare AI Gateway base URL for vision calls. */
  aiGatewayUrl?: string;
  /** Optional Cloudflare AI Gateway auth token. */
  aiGatewayToken?: string;
  /**
   * SEO-5: the one public hostname. Requests to any other public hostname (an old trial domain) are
   * redirected here with the same path and query. Loopback and workers.dev hosts are left alone.
   */
  canonicalHost?: string;
};

type SessionRow = {
  id_hash: string;
  email: string;
  patron_id: number | null;
  staff_role: string | null;
  csrf_token: string;
  expires_at: string;
  oauth_state: string | null;
  oauth_verifier: string | null;
};

async function linkGoogleProfile(
  db: Database,
  profile: GoogleProfile,
  sessionHash: string,
  now: Date,
  storage: { bucket?: ObjectBucket; fetch?: typeof fetch },
): Promise<string | null> { // "register" | "desk" | path
  const existing = await db.get<{ patron_id: number }>(
    "select patron_id from patron_identities where provider = 'google' and subject = ?",
    [profile.sub],
  );
  const patrons = await db.all<{ id: number }>("select id from patrons where lower(email) = ?", [profile.email]);
  const staff = await db.get<{ role: string }>("select role from staff_users where email = ? and active = 1", [profile.email]);
  const patronId = existing?.patron_id ?? (patrons.length === 1 ? patrons[0]!.id : null);
  if (patronId == null && !staff) return patrons.length === 0 ? "register" : "desk";
  const hours = staff ? 12 : 24 * 30;
  const expires = new Date(now.getTime() + hours * 60 * 60 * 1000);
  const statements = [];
  if (!existing && patronId != null) {
    statements.push({
      sql: "insert into patron_identities (patron_id, provider, subject, email, created_at) values (?, 'google', ?, ?, ?)",
      params: [patronId, profile.sub, profile.email, now.toISOString()],
    });
  }
  statements.push({
    sql: "update sessions set email = ?, patron_id = ?, staff_role = ?, expires_at = ? where id_hash = ?",
    params: [profile.email, patronId, staff?.role ?? null, expires.toISOString(), sessionHash],
  });
  if (patronId != null) {
    const current = await db.get<{ surname: string; first_name: string; anonymised_at: string | null }>(
      "select surname, first_name, anonymised_at from patrons where id = ?",
      [patronId],
    );
    if (current && current.anonymised_at == null) {
      const names = googleNameFill(current, profile);
      if (names.surname !== current.surname || names.first_name !== current.first_name) {
        statements.push({
          sql: "update patrons set surname = ?, first_name = ? where id = ? and anonymised_at is null",
          params: [names.surname, names.first_name, patronId],
        });
      }
    }
  }
  await db.batch(statements);
  if (patronId != null && storage.bucket && profile.picture) {
    await storeGooglePhoto(db, storage.bucket, patronId, profile.picture, storage.fetch);
  }
  return staff ? "/staff" : "/account";
}

async function storeGooglePhoto(db: Database, bucket: ObjectBucket, patronId: number, picture: string, fetchImpl?: typeof fetch): Promise<void> {
  try {
    const photo = await fetchGooglePicture(picture, fetchImpl);
    if (!photo) return;
    const key = patronPhotoKey(patronId);
    await bucket.put(key, photo.bytes, { httpMetadata: { contentType: photo.contentType } });
    await db.run("update patrons set photo_key = ? where id = ? and anonymised_at is null", [key, patronId]);
  } catch {
    // Sign-in still stands when the photo cannot be stored.
  }
}

async function resolvePatron(db: Database, raw: string): Promise<{ id: number | null; matchCount: number }> {
  const query = raw.trim();
  if (!query) return { id: null, matchCount: 0 };
  if (/^\d+$/.test(query)) {
    const byId = await db.get<{ id: number }>("select id from patrons where id = ? and anonymised_at is null", [Number(query)]);
    if (byId) return { id: byId.id, matchCount: 1 };
  }
  const byCard = await db.get<{ id: number }>(
    "select coalesce(merged_into, id) as id from patrons where card_number = ? and (anonymised_at is null or merged_into is not null)",
    [query],
  );
  if (byCard) return { id: byCard.id, matchCount: 1 };
  const lowered = query.toLowerCase();
  const byEmail = await db.all<{ id: number }>("select id from patrons where lower(email) = ? and anonymised_at is null", [lowered]);
  if (byEmail.length === 1) return { id: byEmail[0]!.id, matchCount: 1 };
  if (byEmail.length > 1) return { id: null, matchCount: byEmail.length };
  const like = `%${lowered}%`;
  const byName = await db.all<{ id: number }>(
    `select id from patrons where anonymised_at is null and (
       lower(surname) = ? or lower(first_name) = ? or lower(preferred_name) = ?
       or lower(first_name || ' ' || surname) = ? or lower(surname || ', ' || first_name) = ?
       or lower(surname) like ? or lower(first_name) like ? or lower(preferred_name) like ?
       or lower(email) like ? or card_number like ?
     ) limit 8`,
    [lowered, lowered, lowered, lowered, lowered, like, like, like, like, `%${query}%`],
  );
  if (byName.length === 1) return { id: byName[0]!.id, matchCount: 1 };
  return { id: null, matchCount: byName.length };
}

async function deskPatronCard(db: Database, patronId: number, today: Date = new Date()): Promise<DeskPatron | null> {
  const patron = await db.get<{
    id: number;
    surname: string;
    first_name: string;
    preferred_name: string;
    card_number: string;
    category: string;
    photo_key: string | null;
    expiry: string | null;
    restricted_until: string | null;
    restriction_note: string;
  }>(
    `select id, surname, first_name, preferred_name, card_number, category, photo_key, expiry, restricted_until, restriction_note
     from patrons where id = ? and anonymised_at is null`,
    [patronId],
  );
  if (!patron) return null;
  const onLoan = await db.get<{ n: number }>("select count(*) as n from loans where patron_id = ? and returned_at is null", [patronId]);
  const overdue = await db.get<{ n: number }>(
    "select count(*) as n from loans where patron_id = ? and returned_at is null and due_at < ?",
    [patronId, new Date().toISOString()],
  );
  const categories = await lookupOptions(db, "patron_category");
  const categoryLabel = categories.find((row) => row.code === patron.category)?.label ?? patron.category;
  // CIRC-13: holds waiting on the shelf for this borrower (with the copy to lend), then the ones still queued.
  const zone = (await identity(db)).zone;
  const branches = await branchOptions(db);
  const branchLabel = (code: string) => branches.find((branch) => branch.code === code)?.label ?? code;
  const holdRows = await db.all<{
    id: number;
    record_id: number;
    title: string;
    author: string;
    status: "queued" | "waiting";
    pickup_branch: string;
    expires_at: string | null;
    barcode: string | null;
    call_number: string | null;
  }>(
    `select h.id, h.record_id, r.title, r.author, h.status, h.pickup_branch, h.expires_at, i.barcode, i.call_number
     from holds h join records r on r.id = h.record_id left join items i on i.id = h.item_id
     where h.patron_id = ? and h.status in ('queued', 'waiting')
     order by case h.status when 'waiting' then 0 else 1 end, h.waiting_since, h.placed_at, h.id`,
    [patronId],
  );
  const holds: DeskHold[] = [];
  for (const hold of holdRows) {
    const ready = hold.status === "waiting";
    const position = ready ? null : queuePosition(await recordHoldQueue(db, hold.record_id), hold.id);
    holds.push({
      id: hold.id,
      recordId: hold.record_id,
      title: displayTitle(hold.title) || "Untitled",
      author: hold.author ? displayAuthor(hold.author) : "",
      ready,
      barcode: ready ? (hold.barcode ?? undefined) : undefined,
      callNumber: ready ? (hold.call_number ?? undefined) : undefined,
      statusText: holdStatusText({
        status: hold.status,
        position,
        pickup: branchLabel(hold.pickup_branch),
        expires: hold.expires_at ? formatDate(hold.expires_at, zone, today) : undefined,
      }),
    });
  }
  return {
    id: patron.id,
    name: patron.preferred_name || [patron.first_name, patron.surname].filter(Boolean).join(" ") || patron.card_number,
    card: patron.card_number,
    category: categoryLabel,
    photo: Boolean(patron.photo_key),
    expiry: patron.expiry ?? undefined,
    restrictedUntil: patron.restricted_until ?? undefined,
    restrictionNote: patron.restriction_note || undefined,
    onLoan: onLoan?.n ?? 0,
    overdue: overdue?.n ?? 0,
    holds,
  };
}

const PHOTO_TYPES = COVER_IMAGE_TYPES;
/** SEO-6: link-preview images must be JPEG or PNG; not every preview service reads WebP or AVIF. */
const SOCIAL_IMAGE_TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/png"]);

async function photoResponse(bucket: ObjectBucket | undefined, key: string | null | undefined): Promise<Response> {
  if (!bucket || !key) return new Response("No profile image.", { status: 404 });
  const object = await bucket.get(key);
  const contentType = object?.httpMetadata?.contentType ?? "";
  if (!object || !PHOTO_TYPES.has(contentType)) return new Response("No profile image.", { status: 404 });
  return new Response(await object.arrayBuffer(), {
    headers: { "content-type": contentType, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" },
  });
}

async function imageResponse(object: StoredObject): Promise<Response> {
  const contentType = object.httpMetadata?.contentType ?? "";
  if (!COVER_IMAGE_TYPES.has(contentType)) return new Response("No cover.", { status: 404 });
  const bytes = await object.arrayBuffer();
  // UX-112: empty bodies must 404 so img onerror fires (never a blank 200).
  if (bytes.byteLength === 0) return new Response("No cover.", { status: 404 });
  return new Response(bytes, {
    headers: { "content-type": contentType, "cache-control": "public, max-age=86400" },
  });
}

type Vars = {
  csrf: string;
  email: string;
  patronId: number | null;
  staffRole: string | null;
  sessionHash: string;
  /** Writes the anonymous session row if it has not been stored yet; call before any update to it. */
  persistSession: () => Promise<void>;
  /** Stores the session if needed, then moves it to a fresh token and cookie; call when a session gains privileges. */
  rotateSession: () => Promise<void>;
  form: Record<string, string>;
  files: Record<string, { bytes: Uint8Array; type: string }>;
  /** Set on a page that shouldn't count as a page view. */
  uncounted?: boolean;
};

const COOKIE = "session";

function parseMarc(raw: string): MarcRecord | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const record = value as MarcRecord;
    if (typeof record.leader !== "string" || !Array.isArray(record.fields)) return null;
    return record;
  } catch {
    return null;
  }
}

function emptyPatron(category: string): PatronFields & { anonymised_at: string | null } {
  return {
    surname: "",
    first_name: "",
    preferred_name: "",
    category,
    email: "",
    phone: "",
    expiry: "",
    staff_note: "",
    restriction_note: "",
    restricted_until: "",
    phone_circ_enabled: 0,
    anonymised_at: null,
    photo_key: null,
  };
}

function patronInput(form: Record<string, string>): PatronFields {
  return {
    surname: z.string().max(200).parse(form.surname ?? ""),
    first_name: z.string().max(200).parse(form.first_name ?? ""),
    preferred_name: z.string().max(200).parse(form.preferred_name ?? ""),
    category: z.string().min(1).max(20).parse(form.category),
    email: z.string().max(200).parse((form.email ?? "").toLowerCase()),
    phone: z.string().max(40).parse(form.phone ?? ""),
    expiry: z.string().max(40).parse(form.expiry ?? ""),
    staff_note: z.string().max(2000).parse(form.staff_note ?? ""),
    restriction_note: z.string().max(500).parse(form.restriction_note ?? ""),
    restricted_until: z.string().max(40).parse(form.restricted_until ?? ""),
    phone_circ_enabled: form.phone_circ_enabled === "1" ? 1 : 0,
  };
}

async function patronCategories(db: Database) {
  return db.all<{ code: string; label: string }>(
    "select code, label from lookups where kind = 'patron_category' order by label",
  );
}

async function loadPatron(db: Database, id: number) {
  return db.get<PatronFields & { id: number; card_number: string; anonymised_at: string | null; photo_key: string | null; merged_into: number | null }>(
    `select id, card_number, surname, first_name, preferred_name, category, email, phone,
            coalesce(expiry, '') as expiry, staff_note, restriction_note, coalesce(restricted_until, '') as restricted_until,
            phone_circ_enabled, notices_enabled, anonymised_at, photo_key, status, merged_into
     from patrons where id = ?`,
    [id],
  );
}

async function patronLoans(db: Database, id: number) {
  return db.all<{ title: string; barcode: string; due_at: string; returned_at: string | null }>(
    `select r.title, i.barcode, l.due_at, l.returned_at
     from loans l join items i on i.id = l.item_id join records r on r.id = i.record_id
     where l.patron_id = ? order by l.due_at desc`,
    [id],
  );
}

export function createApp(db: Database, options: AppOptions = {}) {
  const app = new Hono<{ Variables: Vars }>();

  /** SEO-6: a stored cover is one the record has itself, or one cached for any of its ISBNs (as /covers/record/:id serves). */
  async function recordHasStoredCover(recordId: number, isbnsJson: string): Promise<boolean> {
    if (!options.bucket) return false;
    if (await options.bucket.get(coverRecordKey(recordId))) return true;
    for (const isbn of JSON.parse(isbnsJson) as string[]) {
      if (await options.bucket.get(coverIsbnKey(isbn))) return true;
    }
    return false;
  }

  /** SEO-6: the staff-uploaded preview image if there is one, otherwise the generated default. */
  async function siteSocialImage(origin: string): Promise<SocialImage> {
    const alt = libraryName();
    if (options.bucket && (await options.bucket.get(SITE_SOCIAL_IMAGE_KEY))) {
      return { url: absoluteUrl(origin, SITE_SOCIAL_IMAGE_PATH), alt, wide: true };
    }
    return { url: absoluteUrl(origin, DEFAULT_SOCIAL_IMAGE.path), alt, wide: true, width: DEFAULT_SOCIAL_IMAGE.width, height: DEFAULT_SOCIAL_IMAGE.height };
  }

  const canonicalHost = options.canonicalHost?.trim().toLowerCase();
  if (canonicalHost) {
    app.use("*", async (c, next) => {
      const url = new URL(c.req.url);
      const host = url.hostname.toLowerCase();
      if (host === canonicalHost || !isPublicHost(host)) return next();
      url.hostname = canonicalHost;
      url.protocol = "https:";
      url.port = "";
      const method = c.req.method;
      return c.redirect(url.toString(), method === "GET" || method === "HEAD" ? 301 : 308);
    });
  }
  // KOHA-8: registered before anything that reads the database, so crawlers on old filter links cost nothing.
  app.use("*", async (c, next) => {
    const url = new URL(c.req.url);
    if (!isRetiredKohaSearch(url.pathname, url.searchParams)) return next();
    c.header("Cache-Control", "public, max-age=86400");
    c.header("X-Robots-Tag", "noindex");
    return c.html(
      '<!doctype html><html lang="en"><meta charset="utf-8"><title>Search link retired</title><p>That search link came from the old catalogue and no longer works. <a href="/">Search the catalogue</a></p></html>',
      410,
    );
  });
  const now = () => options.now?.() ?? new Date();
  const drive = options.googleClientId && options.googleClientSecret
    ? { clientId: options.googleClientId, clientSecret: options.googleClientSecret, fetch: options.fetch }
    : undefined;
  const copySearchLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 });

  async function resolveDefaultBranch(
    c: Context<{ Variables: Vars }>,
    branches: { code: string; label: string }[],
  ): Promise<string> {
    const valid = new Set(branches.map((b) => b.code));
    const remembered = getCookie(c, "record_branch");
    if (remembered && valid.has(remembered)) return remembered;
    const staffBranch = await db.get<{ branch_code: string | null }>(
      "select branch_code from staff_users where email = ?",
      [c.get("email")],
    );
    if (staffBranch?.branch_code && valid.has(staffBranch.branch_code)) return staffBranch.branch_code;
    const main = (await setting(db, "main_branch")) ?? "";
    if (main && valid.has(main)) return main;
    return branches[0]?.code ?? "";
  }

  /**
   * ACCT-5: what a signed-in borrower needs to reserve from a results list or record page:
   * the pickup branch to offer first (their last pickup branch, else the main branch) and
   * which of these records they already have a queued or waiting hold on.
   */
  async function reserveContext(
    c: Context<{ Variables: Vars }>,
    patronId: number,
    recordIds: number[],
  ): Promise<{ pickup: string; held: Set<number> }> {
    const branches = await branchOptions(db);
    const valid = new Set(branches.map((b) => b.code));
    const last = await db.get<{ pickup_branch: string }>(
      "select pickup_branch from holds where patron_id = ? order by placed_at desc, id desc limit 1",
      [patronId],
    );
    const pickup = last?.pickup_branch && valid.has(last.pickup_branch) ? last.pickup_branch : await resolveDefaultBranch(c, branches);
    const held = new Set<number>();
    if (recordIds.length > 0) {
      const rows = await db.all<{ record_id: number }>(
        `select distinct record_id from holds where patron_id = ? and status in ('queued', 'waiting')
         and record_id in (${recordIds.map(() => "?").join(", ")})`,
        [patronId, ...recordIds],
      );
      for (const row of rows) held.add(row.record_id);
    }
    return { pickup, held };
  }

  async function visionStatusSummary() {
    const config = await loadVisionConfig(db, { gatewayUrl: options.aiGatewayUrl });
    const spend = await monthlyVisionSpend(db, now());
    return {
      configured: Boolean(options.visionApiKey?.trim()),
      capReached: config.monthlyCapNzd > 0 && spend.totalNzd >= config.monthlyCapNzd,
      spentNzd: spend.totalNzd,
      capNzd: config.monthlyCapNzd,
      model: config.model,
    };
  }

  async function renderAddRecord(
    c: Context<{ Variables: Vars }>,
    overrides: Partial<{
      path: string;
      query: string;
      authorQuery: string;
      yearQuery: string;
      searched: boolean;
      outcomes: Awaited<ReturnType<typeof searchCatalogueSources>>["outcomes"];
      candidates: Awaited<ReturnType<typeof searchCatalogueSources>>["candidates"];
      searchError: string;
      photoError: string;
      photoMatchedCatalog: boolean;
      draft: ImprintDraftForm | null;
      blankValues: Record<string, string>;
      blankError: string;
    }> = {},
  ) {
    const branches = await branchOptions(db);
    const itemTypes = await lookupOptions(db, "item_type");
    const collections = await lookupOptions(db, "collection");
    const barcodes = await db.all<{ barcode: string }>("select barcode from items");
    const nextBarcode = nextItemBarcode(barcodes.map((row) => row.barcode), now().getUTCFullYear());
    const defaultBranch = await resolveDefaultBranch(c, branches);
    const visionStatus = await visionStatusSummary();
    return (
      <AddRecordPage
        csrf={c.get("csrf")}
        path={overrides.path ?? c.req.path}
        staffEmail={c.get("email")}
        isAdmin={c.get("staffRole") === "admin"}
        query={overrides.query ?? ""}
        authorQuery={overrides.authorQuery ?? ""}
        yearQuery={overrides.yearQuery ?? ""}
        searched={overrides.searched ?? false}
        outcomes={overrides.outcomes ?? []}
        candidates={overrides.candidates ?? []}
        searchError={overrides.searchError}
        photoError={overrides.photoError}
        photoMatchedCatalog={overrides.photoMatchedCatalog}
        draft={overrides.draft ?? null}
        visionStatus={visionStatus}
        nextBarcode={nextBarcode}
        branches={branches}
        defaultBranch={defaultBranch}
        itemTypes={itemTypes}
        collections={collections}
        blankValues={overrides.blankValues}
        blankError={overrides.blankError}
      />
    );
  }

  app.use("*", async (c, next) => {
    const library = await identity(db);
    const look = await theme(db);
    if (options.bootstrapAdminEmail) {
      const existing = await db.get<{ n: number }>("select count(*) as n from staff_users");
      if ((existing?.n ?? 0) === 0) {
        await db.run("insert into staff_users (email, name, role, active) values (?, ?, 'admin', 1)", [
          options.bootstrapAdminEmail.toLowerCase(),
          "Admin",
        ]);
      }
    }
    return withLibraryIdentity(library.name, library.shortName, () => next(), look);
  });

  app.use("*", async (c, next) => {
    const raw = getCookie(c, COOKIE);
    let session = raw
      ? await db.get<SessionRow>("select * from sessions where id_hash = ? and expires_at > ?", [
          await sha256(raw),
          now().toISOString(),
        ])
      : undefined;
    // Anonymous visitors get a cookie but no database row until something needs one (sign-in, OAuth).
    // Their CSRF token is derived from the secret cookie, so forms still verify without a stored row.
    let pending: SessionRow | null = null;
    if (!session) {
      const issued = raw && /^[A-Za-z0-9_-]{20,200}$/.test(raw) ? raw : newToken();
      const created = now();
      pending = {
        id_hash: await sha256(issued),
        email: "",
        patron_id: null,
        staff_role: null,
        csrf_token: await sha256(`csrf:${issued}`),
        expires_at: new Date(created.getTime() + 12 * 60 * 60 * 1000).toISOString(),
        oauth_state: null,
        oauth_verifier: null,
      };
      session = pending;
      if (issued !== raw) {
        setCookie(c, COOKIE, issued, { httpOnly: true, sameSite: "Lax", path: "/", secure: options.secureCookies ?? false });
      }
    }
    const createdAt = now().toISOString();
    c.set("persistSession", async () => {
      if (!pending) return;
      const row = pending;
      pending = null;
      await db.run(
        "insert or replace into sessions (id_hash, email, csrf_token, expires_at, created_at) values (?, '', ?, ?, ?)",
        [row.id_hash, row.csrf_token, row.expires_at, createdAt],
      );
    });
    c.set("rotateSession", async () => {
      await c.get("persistSession")();
      const fresh = newToken();
      const freshHash = await sha256(fresh);
      const freshCsrf = newToken();
      await db.run("update sessions set id_hash = ?, csrf_token = ? where id_hash = ?", [
        freshHash,
        freshCsrf,
        c.get("sessionHash"),
      ]);
      setCookie(c, COOKIE, fresh, { httpOnly: true, sameSite: "Lax", path: "/", secure: options.secureCookies ?? false });
      c.set("sessionHash", freshHash);
      c.set("csrf", freshCsrf);
    });
    c.set("csrf", session.csrf_token);
    c.set("email", session.email);
    c.set("patronId", session.patron_id);
    c.set("staffRole", session.staff_role);
    c.set("sessionHash", session.id_hash);
    c.set("form", {});
    c.set("files", {});
    await next();
  });

  app.use("*", async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    const parsed = await c.req.parseBody().catch(() => ({}));
    const form: Record<string, string> = {};
    const files: Record<string, { bytes: Uint8Array; type: string }> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") form[key] = value;
      else if (value && typeof value === "object" && "arrayBuffer" in value) {
        const file = value as { arrayBuffer: () => Promise<ArrayBuffer>; type?: string };
        files[key] = { bytes: new Uint8Array(await file.arrayBuffer()), type: file.type || "application/octet-stream" };
      }
    }
    c.set("form", form);
    c.set("files", files);
    const token = c.req.header("x-csrf-token") || form.csrf || "";
    if (!safeEqual(token, c.get("csrf"))) {
      return c.html(
        <ErrorPage
          title="Form expired"
          message="The form token did not match. Reload the page and try again."
          action={{ href: c.req.path, label: "Reload" }}
        />,
        403,
      );
    }
    return next();
  });

  app.use("*", async (c, next) => {
    const kioskToken = getCookie(c, "kiosk");
    if (kioskToken) {
      const device = await db.get<{ revoked_at: string | null }>(
        "select revoked_at from kiosk_devices where token_hash = ?",
        [await sha256(kioskToken)],
      );
      if (device && !device.revoked_at) {
        const path = c.req.path;
        const allowed =
          path.startsWith("/kiosk") ||
          path.startsWith("/covers/") ||
          path.startsWith("/fonts/") ||
          path === "/site.css" ||
          path === "/house-tokens.css" ||
          path === "/house-components.css" ||
          path === "/manifest.webmanifest" ||
          path === "/theme/header-image" ||
          path === "/sw.js" ||
          path === "/scan.js" ||
          path === "/scan-detector.js" ||
          path === "/pwa.js" ||
          path === "/kiosk.js" ||
          path === "/a2hs.js" ||
          path === "/app-qr.svg" ||
          path.startsWith("/vendor/");
        if (!allowed) {
          const record = /^\/records\/(\d+)$/.exec(path);
          if (record) return c.redirect(`/kiosk/records/${record[1]}`);
          return c.redirect("/kiosk");
        }
      }
    }
    const path = c.req.path;
    if (path === "/staff" || path.startsWith("/staff/")) {
      if (!c.get("staffRole")) {
        const raw = path.includes("/photo") || path.endsWith(".zpl") || c.req.query("format") === "csv";
        if (raw) return c.text("Staff sign-in required.", 401);
        const next = `${path}${c.req.url.includes("?") ? `?${c.req.url.split("?")[1]}` : ""}`;
        return c.redirect(`/auth?next=${encodeURIComponent(next)}`);
      }
    }
    await next();
    const type = c.res.headers.get("content-type") ?? "";
    const publicHtml =
      type.includes("text/html") &&
      c.req.method === "GET" &&
      c.res.status === 200 &&
      !isHtmx(c) &&
      !path.startsWith("/staff") &&
      !path.startsWith("/account") &&
      !path.startsWith("/auth") &&
      !path.startsWith("/kiosk");
    if (publicHtml && !c.get("uncounted") && !isLikelyBot(c.req.header("user-agent"), options.missingUserAgentIsBot)) {
      const event = usageEvent({ kind: "pageview", label: "site" });
      await db.run(
        `insert into usage_days (day, kind, label, count) values (?, ?, ?, 1)
         on conflict(day, kind, label) do update set count = count + 1`,
        [now().toISOString().slice(0, 10), event.kind, event.label],
      ).catch(() => undefined);
    }
    const token = type.includes("text/html") ? await setting(db, "analytics_token") : null;
    const beacon = analyticsToken(token);
    // BRAND-7: cursor party only on public pages, never on staff, account, sign-in or kiosk screens.
    const party = publicHtml ? cursorPartyScript(await setting(db, "cursor_party_url")) : null;
    // SCAN-1: ZXing WASM needs wasm-unsafe-eval; Safari ≤15 also needs unsafe-eval. blob: for decode helpers.
    c.header("Content-Security-Policy", contentSecurityPolicy({ analytics: Boolean(beacon), cursorParty: party }));
    if ((!beacon && !party) || !type.includes("text/html")) return;
    let html = await c.res.text();
    if (beacon) {
      html = html.replace("</head>", `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"${beacon}"}'></script></head>`);
    }
    if (party) html = html.replace("</body>", `${cursorPartyTag(party)}</body>`);
    c.res = new Response(html, {
      status: c.res.status,
      headers: c.res.headers,
    });
  });

  app.get("/", async (c) => {
    const advanced = ["ti", "isbn", "cn"].flatMap((name) => {
      const value = (c.req.query(name) ?? "").trim();
      return value ? [`${name}:${value}`] : [];
    });
    const query = z.string().max(200).catch("").parse([c.req.query("q") ?? "", ...advanced].filter((part) => part.trim()).join(" "));
    const decade = (c.req.query("decade") ?? "").replace(/0s$/, "").slice(0, 3);
    const au = (c.req.query("au") ?? "").trim() || undefined;
    const su = (c.req.query("su") ?? "").trim() || undefined;
    const offset = Math.max(0, Number(c.req.query("offset") || "0") || 0);
    const state = {
      q: query,
      sort: c.req.query("sort") || undefined,
      branch: c.req.query("branch") || undefined,
      type: c.req.query("type") || undefined,
      collection: c.req.query("collection") || undefined,
      decade: /^\d{3}$/.test(decade) ? decade : undefined,
      lcc: c.req.query("lcc") || undefined,
      au,
      su,
      available: c.req.query("available") === "1" ? "1" : undefined,
      offset,
    };
    const bot = isLikelyBot(c.req.header("user-agent"), options.missingUserAgentIsBot);
    // Facet counts scan every matching item; past a few filters they only feed crawlers walking the link graph.
    const activeFilters = [state.branch, state.type, state.collection, state.decade, state.lcc, state.available, au, su].filter(Boolean).length;
    const filtering = Boolean(
      query ||
        state.branch ||
        state.type ||
        state.collection ||
        state.decade ||
        state.lcc ||
        state.available ||
        au ||
        su ||
        (state.sort && state.sort !== "relevance"),
    );
    // OPAC-13: crawlers posing as browsers walk every combination of filters, and each one scans the catalogue.
    const visitor = bot || Boolean(c.req.header("user-agent"));
    const cold = visitor && !isHtmx(c) && c.get("patronId") == null && c.get("staffRole") == null && !reachedFromSite(c.req.header("sec-fetch-site"), c.req.query("show"));
    if (cold && isDeepSearch({ query, filters: activeFilters, offset })) {
      c.set("uncounted", true);
      return c.html(<ShowSearchPage state={state} />);
    }
    // The unfiltered home page shows no results list or filters, so it skips the search and its counts.
    const search = bot ? searchRecords : forgivingSearch;
    const result: Omit<SearchResult, "parsed"> & { parsed?: SearchResult["parsed"]; widened?: Widened } = !filtering ? NO_RESULTS : await search(db, query, {
      facets: !bot && !cold && activeFilters <= MAX_FACETED_FILTERS,
      branch: state.branch,
      itemType: state.type,
      collection: state.collection,
      decade: state.decade,
      available: state.available === "1",
      lcc: state.lcc && /^[A-Za-z]{1,3}$/.test(state.lcc) ? state.lcc : undefined,
      sort: state.sort,
      author: au,
      subject: su,
      offset,
      limit: 50,
    });
    if ((result.parsed?.kind === "isbn" || result.parsed?.kind === "barcode") && result.hits.length === 1 && offset === 0) {
      return c.redirect(`/records/${result.hits[0]!.id}`);
    }
    if (query && offset === 0 && !bot && !cold) {
      const event = usageEvent({ kind: result.hits.length === 0 || result.widened ? "zero" : "search", label: query });
      if (event.label) {
        await db.run(
          `insert into usage_days (day, kind, label, count) values (?, ?, ?, 1)
           on conflict(day, kind, label) do update set count = count + 1`,
          [now().toISOString().slice(0, 10), event.kind, event.label],
        );
      }
    }
    const labels = await loadCodeLabels(db);
    const browse = await browseCounts(db, now());
    const countMap = new Map(Object.entries(browse.classes));
    const bMap = new Map(Object.entries(browse.b));
    const patron = c.get("patronId")
      ? await db.get<{ preferred_name: string; first_name: string }>("select preferred_name, first_name from patrons where id = ?", [c.get("patronId")])
      : null;
    const clearBase = { q: query, sort: state.sort };
    const selected = [
      state.branch ? { name: "Branch", value: labels.branches.get(state.branch) ?? state.branch, clearHref: searchStateHref({ ...state, branch: undefined, offset: 0 }) } : null,
      state.type ? { name: "Type", value: labels.itemTypes.get(state.type) ?? state.type, clearHref: searchStateHref({ ...state, type: undefined, offset: 0 }) } : null,
      state.collection ? { name: "Collection", value: labels.collections.get(state.collection) ?? state.collection, clearHref: searchStateHref({ ...state, collection: undefined, offset: 0 }) } : null,
      state.decade ? { name: "Decade", value: `${state.decade}0s`, clearHref: searchStateHref({ ...state, decade: undefined, offset: 0 }) } : null,
      state.lcc ? { name: "Class", value: state.lcc, clearHref: searchStateHref({ ...state, lcc: undefined, offset: 0 }) } : null,
      au ? { name: "Author", value: au, clearHref: searchStateHref({ ...state, au: undefined, offset: 0 }) } : null,
      su ? { name: "Subject", value: su, clearHref: searchStateHref({ ...state, su: undefined, offset: 0 }) } : null,
      state.available ? { name: "Availability", value: "Available now", clearHref: searchStateHref({ ...clearBase }) } : null,
    ].filter(Boolean) as { name: string; value: string; clearHref: string }[];
    const hours = (await setting(db, "opening_hours")) ?? "";
    const address = (await setting(db, "library_address")) ?? "";
    const openingLine = [hours, address].filter(Boolean).join(" · ");
    const newest = filtering ? [] : await recentlyAdded(db, 8);
    const returned = filtering ? [] : await recentlyReturned(db, 8);
    const origin = new URL(c.req.url).origin;
    const here = new URL(c.req.url);
    const reserve = c.get("patronId") != null
      ? { ...(await reserveContext(c, c.get("patronId")!, result.hits.map((hit) => hit.id))), returnTo: here.pathname + here.search }
      : undefined;
    const homeProps = {
      query,
      searching: filtering,
      hits: result.hits,
      facets: result.facets,
      total: result.total,
      widened: result.widened,
      contactEmail: filtering && result.hits.length === 0 ? ((await setting(db, "contact_email")) ?? undefined) : undefined,
      offset,
      offerFilters: cold && !bot,
      state,
      selected,
      staff: c.get("staffRole") != null,
      csrf: c.get("csrf"),
      signedInName: patron?.preferred_name || patron?.first_name || undefined,
      reserve,
      flash: isHtmx(c) ? undefined : takeFlash(c),
      branchLabels: labels.branches,
      collectionLabels: labels.collections,
      itemTypeLabels: labels.itemTypes,
      sort: c.req.query("sort") ?? "relevance",
      openingLine: openingLine || undefined,
      welcome: filtering ? undefined : ((await setting(db, "home_welcome")) ?? undefined),
      newTitles: newest,
      returnedTitles: returned,
      classCounts: LC_CLASSES.map((row) => ({
        letter: row.letter,
        name: row.name,
        count: countMap.get(row.letter) ?? 0,
      })),
      bSubclasses: B_SUBCLASSES.map((row) => ({
        code: row.letter,
        name: row.name,
        count: bMap.get(row.letter) ?? 0,
      })),
      searchReturnTo: filtering ? searchStateHref(state) : undefined,
      head: (
        <SocialHead
          title={filtering ? "Catalogue" : homeTitle()}
          description={filtering ? catalogueDescription() : homeDescription({ titles: browse.titles, custom: await setting(db, "site_description") })}
          url={absoluteUrl(origin, c.req.path + (c.req.url.includes("?") ? `?${c.req.url.split("?")[1]}` : ""))}
          type="website"
          image={await siteSocialImage(origin)}
        />
      ),
    };
    if (isHtmx(c)) {
      return c.html(<HomePage {...homeProps} liveFragment />);
    }
    return c.html(<HomePage {...homeProps} />);
  });

  app.get("/browse/:letter", async (c) => {
    const letter = c.req.param("letter").toUpperCase();
    const rows = letter === "B"
      ? await Promise.all(
          B_SUBCLASSES.map(async (row) => {
            const count = await db.get<{ n: number }>(
              "select count(*) as n from records where lc_class like ?",
              [`${row.letter}%`],
            );
            return { ...row, count: count?.n ?? 0 };
          }),
        )
      : [];
    return c.html(<BrowsePage letter={letter} rows={rows} staff={c.get("staffRole") != null} />);
  });

  app.get("/records/:id", async (c) => {
    const page = await recordPage(db, Number(c.req.param("id")));
    if (!page) {
      return c.html(
        <ErrorPage title="Not found" message="No record matched that address. Search the catalogue." action={{ href: "/", label: "Search" }} />,
        404,
      );
    }
    const labels = await loadCodeLabels(db);
    const branches = await branchOptions(db);
    const patron = c.get("patronId")
      ? await db.get<{ preferred_name: string; first_name: string }>("select preferred_name, first_name from patrons where id = ?", [c.get("patronId")])
      : null;
    const origin = new URL(c.req.url).origin;
    const hasCover = await recordHasStoredCover(page.record.id, page.record.isbns);
    const reserve = c.get("patronId") != null ? await reserveContext(c, c.get("patronId")!, [page.record.id]) : undefined;
    const library = await identity(db);
    const marc = JSON.parse(page.record.marc) as MarcRecord;
    const { titleProper, subtitle } = titleFieldsFromMarc(marc);
    const contributors = contributorsFromMarc(marc);
    const contributorList = contributors.length > 0 ? contributors : marcContributorFallback(page.record.author);
    const byline = bylineAuthorLinks(contributorList);
    const extras = recordDetailExtras(marc);
    const catalogueFrom = safeRecordFrom(c.req.query("from"));
    const pageTitle = displayTitle(titleProper || page.record.title) || page.record.title;
    return c.html(
      <RecordPage
        record={page.record}
        titleProper={titleProper}
        subtitle={subtitle}
        bylineLinks={byline.links}
        bylineSuffix={byline.suffix}
        bylineRoles={byline.roleSegments}
        detailAuthors={byline.detailAuthors}
        pages={extras.pages}
        language={extras.language}
        catalogueFrom={catalogueFrom}
        timeZone={library.zone}
        holdings={page.holdings}
        csrf={c.get("csrf")}
        staff={c.get("staffRole") != null}
        signedIn={c.get("patronId") != null}
        signedInName={patron?.preferred_name || patron?.first_name || undefined}
        branchLabels={labels.branches}
        collectionLabels={labels.collections}
        branches={branches}
        defaultPickup={reserve?.pickup}
        alreadyHolding={reserve?.held.has(page.record.id) ?? false}
        shelf={page.holdings.some((holding) => holding.callNumber.trim() !== "")}
        holdMessage={takeFlash(c)}
        head={
          <SocialHead
            title={pageTitle}
            description={recordDescription({
              ...page.record,
              subtitle,
              subjects: JSON.parse(page.record.subjects) as string[],
            })}
            url={absoluteUrl(origin, `/records/${page.record.id}`)}
            type="book"
            image={
              hasCover
                ? { url: absoluteUrl(origin, `/covers/record/${page.record.id}`), alt: `Cover of ${pageTitle}`, wide: false }
                : await siteSocialImage(origin)
            }
          />
        }
      />,
    );
  });

  // OPAC-14: a fragment for /shelf.js. Opened any other way it goes to the record, before reading any books.
  app.get("/records/:id{[0-9]+}/shelf", async (c) => {
    const id = Number(c.req.param("id"));
    if (!c.req.header("x-shelf")) return c.redirect(`/records/${id}`);
    c.set("uncounted", true);
    c.header("Cache-Control", "private, max-age=600");
    c.header("Vary", "X-Shelf");
    c.header("X-Robots-Tag", "noindex");
    for (const direction of ["before", "after"] as const) {
      const copy = c.req.query(direction);
      if (copy === undefined) continue;
      if (!/^\d{1,12}$/.test(copy)) return c.body(null, 400);
      return c.html(<ShelfBooks run={await shelfAlong(db, id, direction, Number(copy))} />);
    }
    const shelf = await shelfAround(db, id);
    return shelf ? c.html(<ShelfSection shelf={shelf} />) : c.body(null, 204);
  });

  app.get("/bib/:id", async (c) => {
    const row = await db.get<{ id: number }>("select id from records where koha_biblionumber = ?", [
      Number(c.req.param("id")),
    ]);
    if (!row) return c.html(<ErrorPage title="Not found" message="No record matched that address. Search the catalogue." action={{ href: "/", label: "Search" }} />, 404);
    return c.redirect(`/records/${row.id}`, 301);
  });

  // KOHA-4: every old Koha OPAC and staff URL lands somewhere useful, permanently.
  app.get("/cgi-bin/koha/*", async (c) => {
    const url = new URL(c.req.url);
    const target = kohaTarget(url.pathname.slice("/cgi-bin/koha/".length), url.searchParams);
    if (target.kind === "path") return c.redirect(target.to, 301);
    if (!target.staff) return c.redirect(`/bib/${target.biblionumber}`, 301);
    const row = await db.get<{ id: number }>("select id from records where koha_biblionumber = ?", [target.biblionumber]);
    return c.redirect(row ? `/staff/records/${row.id}` : "/staff", 301);
  });

  app.get("/isbn/:isbn", async (c) => {
    const result = await searchRecords(db, c.req.param("isbn"), {});
    if (result.hits[0]) return c.redirect(`/records/${result.hits[0].id}`);
    return c.html(<ErrorPage title="Not found" message="No record for that ISBN." action={{ href: "/", label: "Search" }} />, 404);
  });

  app.post("/records/:id/holds", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.redirect("/auth");
    const pickup = z.string().min(1).max(20).parse(c.get("form").pickup);
    const result = await placeHold(db, {
      recordId: Number(c.req.param("id")),
      patronId,
      pickupBranch: pickup,
      actor: c.get("email"),
      now: now(),
    });
    if (!result.ok) return c.html(<MessagePage title="Hold" message={result.message} />, 400);
    // ACCT-5: a hold placed from search results returns to the same results.
    const next = z.string().max(2000).optional().parse(c.get("form").next) ?? "";
    const back = safeLocalPath(next) ?? `/records/${c.req.param("id")}`;
    const branchName = (await branchOptions(db)).find((b) => b.code === pickup)?.label ?? pickup;
    return flashRedirect(c, back, `Reserved for pickup at ${branchName} · you are ${result.position} in the queue.`);
  });

  /**
   * Dev shortcuts (staff sign-in without a password, sign-in links shown on screen) need both:
   * the app allows them (the deployed Worker does not unless ALLOW_DEV_SIGN_IN=1), and the request
   * URL's own hostname is loopback. Query strings and forwarded headers are never trusted here.
   */
  function isLocalRequest(c: Context): boolean {
    if (options.allowDevSignIn === false) return false;
    return isLoopbackHost(new URL(c.req.url).hostname);
  }

  app.get("/auth", (c) => {
    return c.html(
      <AuthPage
        csrf={c.get("csrf")}
        googleConfigured={Boolean(options.googleClientId)}
        mailConfigured={Boolean(options.mail)}
        devMode={isLocalRequest(c)}
        next={c.req.query("next") ?? ""}
      />,
    );
  });

  app.get("/auth/dev", async (c) => {
    if (!isLocalRequest(c)) return c.text("Not available.", 404);
    let staff = await db.get<{ email: string; role: string }>(
      "select email, role from staff_users where active = 1 limit 1",
    );
    if (!staff) {
      staff = { email: "admin@example.org.nz", role: "admin" };
      await db.run("insert into staff_users (email, name, role, active) values (?, 'Admin', 'admin', 1)", [
        staff.email,
      ]);
    }
    const expires = new Date(now().getTime() + 12 * 60 * 60 * 1000);
    await c.get("rotateSession")();
    await db.run(
      "update sessions set email = ?, patron_id = null, staff_role = ?, expires_at = ? where id_hash = ?",
      [staff.email, staff.role, expires.toISOString(), c.get("sessionHash")],
    );
    return c.redirect(safeLocalPath(c.req.query("next")) ?? "/staff/reports/holds");
  });

  /**
   * Emails a one-time link that proves the person reads that address. Addresses the library doesn't know get one
   * only when they are registering (ACCT-3). The reply is the same whether or not a link was sent.
   */
  async function sendSignInLink(c: Context<{ Variables: Vars }>, email: string, opts: { next?: string; registering?: boolean }) {
    const isLocal = isLocalRequest(c);
    const title = opts.registering ? "Register" : "Sign in";
    if (!isLocal && !options.mail) {
      return c.html(<MessagePage title={title} message={`Email ${opts.registering ? "registration" : "sign-in"} isn't available yet. ${opts.registering ? "Register" : "Sign in"} with Google, or ask at the desk.`} action={{ href: "/auth", label: "Back" }} />);
    }
    const minutes = 30;
    const issuedAt = now();
    const known = await db.get<{ n: number }>(
      `select (select count(*) from patrons where lower(email) = ? and anonymised_at is null and status != 'anonymised')
            + (select count(*) from staff_users where lower(email) = ? and active = 1) as n`,
      [email, email],
    );
    // At most one link every two minutes per address.
    const recent = await db.get<{ n: number }>(
      "select count(*) as n from login_tokens where email = ? and used_at is null and expires_at > ?",
      [email, new Date(issuedAt.getTime() + (minutes - 2) * 60 * 1000).toISOString()],
    );
    let allowed = (known?.n ?? 0) > 0;
    if (!allowed && opts.registering) {
      // Registration can email strangers, so cap how many links are live at once across everyone.
      const live = await db.get<{ n: number }>("select count(*) as n from login_tokens where expires_at > ?", [issuedAt.toISOString()]);
      allowed = (live?.n ?? 0) < MAX_LIVE_LINKS_FOR_NEW_ADDRESSES;
    }
    const nextParam = opts.next ? `?next=${encodeURIComponent(opts.next)}` : "";
    let token: string | null = null;
    if (isLocal || (allowed && (recent?.n ?? 0) === 0)) {
      token = newToken();
      await db.run("insert into login_tokens (token_hash, email, expires_at) values (?, ?, ?)", [
        await sha256(token),
        email,
        new Date(issuedAt.getTime() + minutes * 60 * 1000).toISOString(),
      ]);
    }
    if (isLocal) {
      return c.html(
        <MessagePage
          title="Check your email"
          message="Local development mode: Click the button below to complete sign-in directly."
          action={{ href: `/auth/link/${token}${nextParam}`, label: "Complete sign-in" }}
        />,
      );
    }
    if (token && options.mail) {
      const link = `${new URL(c.req.url).origin}/auth/link/${token}${nextParam}`;
      const replyTo = (await setting(db, "contact_email")) || undefined;
      const result = await options.mail(signInMessage({ to: email, link, libraryName: libraryName(), minutes, replyTo }, await loadTemplate(db, "sign_in")));
      if (!result.ok) console.error("sign-in email failed", result.error);
    }
    const message = opts.registering
      ? `We've sent a link to that address. Open it to carry on. It works for ${minutes} minutes. Check your spam folder if it hasn't arrived after a few minutes, then try again or ask at the desk.`
      : `If that address belongs to a borrower or staff member, a sign-in link is on its way. It works for ${minutes} minutes. Check your spam folder if it hasn't arrived after a few minutes.`;
    return c.html(<MessagePage title="Check your email" message={message} />);
  }

  app.post("/auth/email", async (c) => {
    const parsed = z.string().trim().email().safeParse(c.get("form").email);
    if (!parsed.success) {
      return c.html(<ErrorPage title="Sign in" message="That doesn't look like an email address." action={{ href: "/auth", label: "Try again" }} />, 400);
    }
    return sendSignInLink(c, parsed.data.toLowerCase(), { next: safeLocalPath(c.get("form").next) });
  });

  app.get("/auth/link/:token", async (c) => {
    const row = await db.get<{ email: string }>(
      "select email from login_tokens where token_hash = ? and used_at is null and expires_at > ?",
      [await sha256(c.req.param("token")), now().toISOString()],
    );
    if (!row) {
      return c.html(
        <ErrorPage title="Sign in" message="That link has expired." action={{ href: "/auth", label: "Sign in again" }} />,
        400,
      );
    }
    await db.run("update login_tokens set used_at = ? where token_hash = ?", [now().toISOString(), await sha256(c.req.param("token"))]);
    const patron = await db.get<{ id: number }>("select id from patrons where lower(email) = ?", [row.email]);
    const staff = await db.get<{ role: string }>("select role from staff_users where email = ? and active = 1", [row.email]);
    const hours = staff ? 12 : 24 * 30;
    const expires = new Date(now().getTime() + hours * 60 * 60 * 1000);
    await c.get("rotateSession")();
    await db.run(
      "update sessions set email = ?, patron_id = ?, staff_role = ?, expires_at = ? where id_hash = ?",
      [row.email, patron?.id ?? null, staff?.role ?? null, expires.toISOString(), c.get("sessionHash")],
    );
    // ACCT-3: the address is confirmed but belongs to nobody yet, so carry on registering.
    if (!patron && !staff) return c.redirect("/register");
    const next = safeLocalPath(c.req.query("next"));
    if (next) return c.redirect(next);
    return c.redirect(staff ? "/staff" : "/account");
  });

  app.get("/auth/google", async (c) => {
    if (!options.googleClientId) {
      return c.html(
        <ErrorPage title="Sign in" message="Google sign-in is not configured." action={{ href: "/auth", label: "Back" }} />,
        404,
      );
    }
    const state = newToken();
    const verifier = newToken();
    await c.get("persistSession")();
    await db.run("update sessions set oauth_state = ?, oauth_verifier = ? where id_hash = ?", [
      state,
      verifier,
      c.get("sessionHash"),
    ]);
    const redirectUri = new URL("/auth/google/callback", c.req.url).toString();
    return c.redirect(buildGoogleAuthorizeUrl({
      clientId: options.googleClientId,
      redirectUri,
      state,
      codeChallenge: await pkceChallenge(verifier),
    }));
  });

  app.get("/auth/google/callback", async (c) => {
    const code = c.req.query("code") ?? "";
    const state = c.req.query("state") ?? "";
    const pending = await db.get<{ oauth_state: string | null; oauth_verifier: string | null }>(
      "select oauth_state, oauth_verifier from sessions where id_hash = ?",
      [c.get("sessionHash")],
    );
    if (!code && state.startsWith(DRIVE_STATE)) return flashRedirect(c, BACKUPS_PATH, "Google Drive was not connected.");
    if (!code || !pending?.oauth_state || !pending.oauth_verifier || !safeEqual(state, pending.oauth_state)) {
      return c.html(<ErrorPage title="Sign in" message="That Google sign-in could not be confirmed. Start again from the sign-in page." action={{ href: "/auth", label: "Sign in" }} />, 400);
    }
    const redirectUri = new URL("/auth/google/callback", c.req.url).toString();
    if (state.startsWith(DRIVE_STATE)) {
      // REP-10: only an admin can start this, so only an admin can finish it.
      await db.run("update sessions set oauth_state = null, oauth_verifier = null where id_hash = ?", [c.get("sessionHash")]);
      if (!drive || c.get("staffRole") !== "admin") return c.html(<ErrorPage title="Backups" message="An admin has to do that." action={{ href: "/auth", label: "Sign in" }} />, 403);
      return finishDriveConnection(c, db, drive, { code, verifier: pending.oauth_verifier, redirectUri });
    }
    const exchange = options.googleExchange ?? (options.googleClientId && options.googleClientSecret
      ? (input: { code: string; verifier: string; redirectUri: string }) => exchangeGoogleCode({
          ...input,
          clientId: options.googleClientId!,
          clientSecret: options.googleClientSecret!,
          now: now(),
        })
      : null);
    const profile = exchange ? await exchange({ code, verifier: pending.oauth_verifier, redirectUri }) : null;
    await db.run("update sessions set oauth_state = null, oauth_verifier = null where id_hash = ?", [c.get("sessionHash")]);
    if (!profile) return c.html(<ErrorPage title="Sign in" message="Google did not confirm that sign-in. Start again from the sign-in page." action={{ href: "/auth", label: "Sign in" }} />, 400);
    await c.get("rotateSession")();
    const signedIn = await linkGoogleProfile(db, profile, c.get("sessionHash"), now(), { bucket: options.bucket, fetch: options.fetch });
    if (signedIn === "register") {
      await db.run("update sessions set email = ? where id_hash = ?", [profile.email, c.get("sessionHash")]);
      const params = new URLSearchParams({ given: profile.givenName, family: profile.familyName });
      return c.html(
        <MessagePage
          title="Sign in"
          message="Please ask at the desk."
          action={{ href: `/register?${params.toString()}`, label: "Register instead" }}
        />,
      );
    }
    if (signedIn === "desk" || !signedIn) return c.html(<MessagePage title="Sign in" message="Please ask at the desk." />);
    return c.redirect(signedIn);
  });

  app.get("/account", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.redirect("/auth");
    const zone = (await identity(db)).zone;
    const today = now();
    const branches = await branchOptions(db);
    const branchLabel = (code: string) => branches.find((branch) => branch.code === code)?.label ?? code;
    const loanRows = await db.all<{ id: number; record_id: number; title: string; author: string; due_at: string; barcode: string }>(
      `select l.id, r.id as record_id, r.title, r.author, l.due_at, i.barcode
       from loans l join items i on i.id = l.item_id join records r on r.id = i.record_id
       where l.patron_id = ? and l.returned_at is null order by l.due_at`,
      [patronId],
    );
    const loans = loanRows.map((loan) => ({
      id: loan.id,
      recordId: loan.record_id,
      title: displayTitle(loan.title) || "Untitled",
      author: loan.author ? displayAuthor(loan.author) : "",
      barcode: loan.barcode,
      dueAt: loan.due_at,
      due: formatDate(loan.due_at, zone, today),
      overdue: loan.due_at < today.toISOString(),
    }));
    const historyRows = await db.all<{ title: string; author: string; returned_at: string }>(
      `select r.title, r.author, l.returned_at as returned_at
       from loans l join items i on i.id = l.item_id join records r on r.id = i.record_id
       where l.patron_id = ? and l.returned_at is not null order by l.returned_at desc limit 50`,
      [patronId],
    );
    const history = historyRows.map((loan) => ({
      title: displayTitle(loan.title) || "Untitled",
      author: loan.author ? displayAuthor(loan.author) : "",
      returnedAt: loan.returned_at,
      returned: formatDate(loan.returned_at, zone, today),
    }));
    const holdRows = await db.all<{
      id: number;
      title: string;
      author: string;
      status: "queued" | "waiting";
      record_id: number;
      pickup_branch: string;
      expires_at: string | null;
    }>(
      `select h.id, r.title, r.author, h.status, h.record_id, h.pickup_branch, h.expires_at
       from holds h join records r on r.id = h.record_id
       where h.patron_id = ? and h.status in ('queued', 'waiting')
       order by case h.status when 'waiting' then 0 else 1 end, h.placed_at`,
      [patronId],
    );
    const holds = [];
    for (const hold of holdRows) {
      const position = hold.status === "queued" ? queuePosition(await recordHoldQueue(db, hold.record_id), hold.id) : null;
      holds.push({
        id: hold.id,
        recordId: hold.record_id,
        title: displayTitle(hold.title) || "Untitled",
        author: hold.author ? displayAuthor(hold.author) : "",
        ready: hold.status === "waiting",
        statusText: holdStatusText({
          status: hold.status,
          position,
          pickup: branchLabel(hold.pickup_branch),
          expires: hold.expires_at ? formatDate(hold.expires_at, zone, today) : undefined,
        }),
      });
    }
    const patron = await db.get<{
      photo_key: string | null;
      preferred_name: string;
      first_name: string;
      phone: string;
      email: string;
      phone_circ_enabled: number;
      category: string;
    }>(
      "select photo_key, preferred_name, first_name, phone, email, phone_circ_enabled, category from patrons where id = ?",
      [patronId],
    );
    const categories = await db.all<{ code: string; label: string }>(
      "select code, label from lookups where kind = 'patron_category'",
    );
    const categoryLabel = categories.find((row) => row.code === patron?.category)?.label ?? patron?.category ?? "";
    const signedInName = patron?.preferred_name || patron?.first_name || undefined;
    return c.html(
      <AccountPage
        csrf={c.get("csrf")}
        staff={c.get("staffRole") != null}
        photo={Boolean(patron?.photo_key)}
        loans={loans}
        history={history}
        holds={holds}
        contact={{
          preferred_name: patron?.preferred_name ?? "",
          first_name: patron?.first_name ?? "",
          phone: patron?.phone ?? "",
          email: patron?.email ?? "",
          category: categoryLabel,
        }}
        phoneCirc={patron?.phone_circ_enabled === 1}
        overdue={loans.filter((loan) => loan.overdue).length}
        openingHours={(await setting(db, "opening_hours")) ?? ""}
        signedInName={signedInName}
        flash={takeFlash(c)}
      />,
    );
  });

  app.post("/account/loans/:id/renew", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.redirect("/auth");
    const result = await renewLoan(db, { loanId: Number(c.req.param("id")), actor: c.get("email"), now: now(), patronId });
    if (!result.ok) return c.html(<MessagePage title="Renew" message={result.message} />, 400);
    return c.redirect("/account");
  });

  app.post("/app/checkout", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) {
      return c.html(
        <ErrorPage title="Sign in" message="Sign in required." action={{ href: "/auth?next=/app", label: "Sign in" }} />,
        401,
      );
    }
    const barcode = z.string().min(1).parse(c.get("form").barcode);
    const result = await checkoutBarcode(db, { patronId, barcode, channel: "phone", actor: c.get("email"), now: now() });
    if (!result.ok) return c.html(<MessagePage title="Check out" message={result.message} />, 400);
    return flashRedirect(c, "/account", `Due ${result.dueAt.slice(0, 10)}.`);
  });

  app.get("/account/photo", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.text("Sign in required.", 401);
    const patron = await db.get<{ photo_key: string | null }>("select photo_key from patrons where id = ? and anonymised_at is null", [patronId]);
    return photoResponse(options.bucket, patron?.photo_key);
  });

  app.get("/staff", async (c) => {
    const pending = await db.get<{ n: number }>("select count(*) as n from patrons where status = 'pending'");
    const failed = await db.get<{ n: number }>("select count(*) as n from notices where status = 'failed'");
    const onLoan = await db.get<{ n: number }>("select count(*) as n from loans where returned_at is null");
    const overdue = await db.get<{ n: number }>("select count(*) as n from loans where returned_at is null and due_at < ?", [now().toISOString()]);
    const holdsWaiting = await db.get<{ n: number }>("select count(*) as n from holds where status = 'waiting'");
    const since = new Date(now().getTime() - 7 * 86_400_000).toISOString();
    const revisions = await db.all<{ action: string; entity_type: string; at: string; actor: string }>(
      "select action, entity_type, at, actor from revisions where at >= ?",
      [since],
    );
    const summary = weeklySummary(revisions.map((row) => ({ action: row.action, entityType: row.entity_type, at: row.at, actor: row.actor })), since);
    const mine = summary.find((row) => row.actor === c.get("email")) ?? summary[0];
    const lastBackup = await setting(db, LAST_BACKUP_KEY);
    // REP-9: "none yet" is a warning too, so a job that never works doesn't go unnoticed.
    const backupLate = now().getTime() - new Date(lastBackup ?? 0).getTime() > 2 * 86_400_000;
    const driveCopy = (await driveConnection(db)) ? await driveCopyStatus(db) : null;
    const attention = [
      driveCopy?.error ? { href: BACKUPS_PATH, label: "The last backup was not copied to Google Drive" } : null,
      options.bucket && backupLate ? { href: "#backup", label: lastBackup ? "No backup for more than two days" : "No backup saved yet" } : null,
      (pending?.n ?? 0) > 0 ? { href: "/staff/patrons?status=pending", label: `${pending?.n} registration waiting` } : null,
      (overdue?.n ?? 0) > 0 ? { href: "/staff/reports/overdues", label: `${overdue?.n} overdue` } : null,
      (holdsWaiting?.n ?? 0) > 0 ? { href: "/staff/reports/holds", label: `${holdsWaiting?.n} hold waiting` } : null,
      (failed?.n ?? 0) > 0 ? { href: "/staff/notices", label: `${failed?.n} notice failed` } : null,
    ].filter(Boolean) as { href: string; label: string }[];
    const staffBranch = await db.get<{ branch_code: string | null; name: string | null }>(
      `select s.branch_code, b.name from staff_users s left join branches b on b.code = s.branch_code where s.email = ?`,
      [c.get("email")],
    );
    return c.html(
      <StaffHome
        csrf={c.get("csrf")}
        path="/staff"
        staffEmail={c.get("email")}
        isAdmin={c.get("staffRole") === "admin"}
        branchName={staffBranch?.name || undefined}
        counts={{
          onLoan: onLoan?.n ?? 0,
          overdue: overdue?.n ?? 0,
          holdsWaiting: holdsWaiting?.n ?? 0,
          registrations: pending?.n ?? 0,
          failedNotices: failed?.n ?? 0,
        }}
        attention={attention}
        lastBackup={lastBackup ? formatDate(lastBackup, (await setting(db, "timezone")) ?? "UTC", now()) : undefined}
        summary={mine ? `${mine.actor}: ${mine.added} added, ${mine.edited} edited, ${mine.deleted} deleted this week` : ""}
      />,
    );
  });

  // PAT-6: registered before /staff/patrons/:id so /staff/patrons/duplicates is not read as an id.
  registerPatronMerge(app as unknown as Parameters<typeof registerPatronMerge>[0], db, now, { bucket: options.bucket });

  app.get("/staff/patrons", async (c) => {
    const query = (c.req.query("q") ?? "").trim();
    const status = c.req.query("status") === "pending" ? "pending" : "";
    if (query) {
      // PAT-6: a merged borrower's old card number still finds the borrower it was merged into.
      const exact = await db.get<{ id: number }>(
        "select coalesce(merged_into, id) as id from patrons where card_number = ? and (anonymised_at is null or merged_into is not null)",
        [query],
      );
      if (exact) return c.redirect(`/staff/patrons/${exact.id}`);
    }
    const like = `%${query.toLowerCase()}%`;
    const patrons = await db.all<{ id: number; card_number: string; surname: string; first_name: string; preferred_name: string; email: string; category: string; photo_key: string | null }>(
      query
        ? `select id, card_number, surname, first_name, preferred_name, email, category, photo_key from patrons
           where anonymised_at is null and (lower(surname) like ? or lower(first_name) like ? or lower(preferred_name) like ? or lower(email) like ? or card_number = ?)
           order by lower(surname), lower(first_name), id limit 50`
        : `select id, card_number, surname, first_name, preferred_name, email, category, photo_key from patrons
           where anonymised_at is null ${status ? "and status = 'pending'" : ""} order by lower(surname), lower(first_name), id limit 50`,
      query ? [like, like, like, like, query] : [],
    );
    const shell = staffShell(c, "/staff/patrons");
    return c.html(
      <PatronListPage
        query={query}
        patrons={patrons}
        path={shell.path}
        csrf={c.get("csrf")}
        staffEmail={shell.staffEmail}
      />,
    );
  });

  app.get("/staff/patrons/suggest", async (c) => {
    const q = (c.req.query("patron") ?? c.req.query("q") ?? "").trim();
    if (q.length < 2) return c.html(<PatronSuggestList rows={[]} csrf={c.get("csrf")} query={q} />);
    const like = `%${q.toLowerCase()}%`;
    const rows = await db.all<{
      id: number;
      card_number: string;
      surname: string;
      first_name: string;
      preferred_name: string;
      email: string;
      category: string;
      photo_key: string | null;
      status: string;
    }>(
      `select id, card_number, surname, first_name, preferred_name, email, category, photo_key, status from patrons
       where anonymised_at is null and (
         lower(surname) like ? or lower(first_name) like ? or lower(preferred_name) like ?
         or lower(email) like ? or card_number like ?
       )
       order by surname, first_name limit 8`,
      [like, like, like, like, `%${q}%`],
    );
    const categories = await lookupOptions(db, "patron_category");
    const label = (code: string) => categories.find((row) => row.code === code)?.label ?? code;
    return c.html(
      <PatronSuggestList
        csrf={c.get("csrf")}
        query={q}
        rows={rows.map((row) => ({
          id: row.id,
          name: row.preferred_name || [row.first_name, row.surname].filter(Boolean).join(" ") || row.email,
          card: row.card_number,
          category: label(row.category),
          photo: Boolean(row.photo_key),
          status: row.status === "pending" ? "Pending" : undefined,
        }))}
      />,
    );
  });

  app.get("/staff/patrons/new", async (c) => {
    const categories = await patronCategories(db);
    const shell = staffShell(c, "/staff/patrons");
    return c.html(
      <PatronEditPage
        patron={emptyPatron(categories[0]?.code ?? "COMMUNITY")}
        categories={categories}
        loans={[]}
        csrf={c.get("csrf")}
        canAnonymise={false}
        path={shell.path}
        staffEmail={shell.staffEmail}
      />,
    );
  });

  app.post("/staff/patrons", async (c) => {
    const fields = patronInput(c.get("form"));
    const cards = await db.all<{ card_number: string }>("select card_number from patrons");
    const prefix = (await db.get<{ value: string }>("select value from settings where key = 'card_prefix'"))?.value ?? "C";
    const card = nextCardNumber(cards.map((row) => row.card_number), prefix);
    const result = await db.run(
      `insert into patrons (card_number, surname, first_name, preferred_name, category, email, phone, expiry, staff_note, restriction_note, restricted_until, phone_circ_enabled, status)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
      [card, fields.surname, fields.first_name, fields.preferred_name, fields.category, fields.email, fields.phone, fields.expiry || null, fields.staff_note, fields.restriction_note, fields.restricted_until || null, fields.phone_circ_enabled],
    );
    return c.redirect(`/staff/patrons/${result.lastId}`);
  });

  app.get("/staff/patrons/:id/photo", async (c) => {
    const patron = await db.get<{ photo_key: string | null }>(
      "select photo_key from patrons where id = ? and anonymised_at is null",
      [Number(c.req.param("id"))],
    );
    if (patron?.photo_key !== patronPhotoKey(Number(c.req.param("id")))) return c.text("No profile image.", 404);
    return photoResponse(options.bucket, patron.photo_key);
  });

  app.get("/staff/patrons/:id", async (c) => {
    const patron = await loadPatron(db, Number(c.req.param("id")));
    if (patron?.merged_into != null) return c.redirect(`/staff/patrons/${patron.merged_into}`);
    if (!patron) {
      return c.html(
        <ErrorPage title="Borrower" message="Borrower not found." staff action={{ href: "/staff/patrons", label: "Borrowers" }} />,
        404,
      );
    }
    const categories = await patronCategories(db);
    const loans = await patronLoans(db, patron.id);
    const open = loans.some((loan) => loan.returned_at == null);
    const shell = staffShell(c, "/staff/patrons");
    let staffAccess;
    if (c.get("staffRole") === "admin") {
      const { branchOptions } = await import("./services/lookups.ts");
      const account = patron.email
        ? (await db.get<{ role: string; branch_code: string | null; active: number }>(
            "select role, branch_code, active from staff_users where email = ?",
            [patron.email.toLowerCase()],
          )) ?? null
        : null;
      staffAccess = { account, branches: await branchOptions(db) };
    }
    return c.html(
      <PatronEditPage
        patron={patron}
        categories={categories}
        loans={loans}
        csrf={c.get("csrf")}
        canAnonymise={!open && patron.anonymised_at == null}
        path={shell.path}
        staffEmail={shell.staffEmail}
        staffAccess={staffAccess}
        noticesLibraryWide={(await setting(db, "notices_enabled")) === "1"}
        flash={takeFlash(c)}
      />,
    );
  });

  app.post("/staff/patrons/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const fields = patronInput(c.get("form"));
    const existing = await db.get<{ phone_circ_enabled: number }>("select phone_circ_enabled from patrons where id = ?", [id]);
    // Phone toggle has its own form; keep the flag when Details is saved without that checkbox.
    const phoneCirc =
      "phone_circ_enabled" in c.get("form") ? fields.phone_circ_enabled : (existing?.phone_circ_enabled ?? 0);
    await db.run(
      `update patrons set surname = ?, first_name = ?, preferred_name = ?, category = ?, email = ?, phone = ?, expiry = ?, staff_note = ?, restriction_note = ?, restricted_until = ?, phone_circ_enabled = ?
       where id = ?`,
      [fields.surname, fields.first_name, fields.preferred_name, fields.category, fields.email, fields.phone, fields.expiry || null, fields.staff_note, fields.restriction_note, fields.restricted_until || null, phoneCirc, id],
    );
    return c.redirect(`/staff/patrons/${id}`);
  });

  app.post("/staff/patrons/:id/notices", async (c) => {
    const id = Number(c.req.param("id"));
    const form = c.get("form");
    const enabled = form.notices_enabled === "1" ? 1 : 0;
    const existing = await db.get<{ notices_enabled: number; email: string }>("select notices_enabled, email from patrons where id = ?", [id]);
    if (!existing) {
      return c.html(
        <ErrorPage title="Borrower" message="Borrower not found." staff action={{ href: "/staff/patrons", label: "Borrowers" }} />,
        404,
      );
    }
    await db.run("update patrons set notices_enabled = ? where id = ?", [enabled, id]);
    if (existing.notices_enabled !== enabled) {
      await db.run(
        `insert into audit_log (at, actor_type, actor_id, action, patron_id, details) values (?, 'staff', ?, ?, ?, ?)`,
        [now().toISOString(), c.get("email"), enabled === 1 ? "notices-on" : "notices-off", id, "{}"],
      );
    }
    const libraryWide = (await setting(db, "notices_enabled")) === "1";
    if (isHtmx(c)) {
      return c.html(<NoticesToggle id={id} csrf={c.get("csrf")} enabled={enabled === 1} libraryWide={libraryWide} hasEmail={Boolean(existing.email)} saved />);
    }
    const next = form.next && form.next.startsWith("/staff/") ? form.next : `/staff/patrons/${id}`;
    return flashRedirect(c, next, enabled === 1 ? "Email notices are on for this borrower." : "Email notices are off for this borrower.");
  });

  app.post("/staff/patrons/:id/phone-circ", async (c) => {
    const id = Number(c.req.param("id"));
    const enabled = c.get("form").phone_circ_enabled === "1" ? 1 : 0;
    const existing = await db.get<{ phone_circ_enabled: number }>("select phone_circ_enabled from patrons where id = ?", [id]);
    if (!existing) {
      return c.html(
        <ErrorPage title="Borrower" message="Borrower not found." staff action={{ href: "/staff/patrons", label: "Borrowers" }} />,
        404,
      );
    }
    await db.run("update patrons set phone_circ_enabled = ? where id = ?", [enabled, id]);
    if (existing.phone_circ_enabled !== enabled) {
      await db.run(
        `insert into audit_log (at, actor_type, actor_id, action, patron_id, details) values (?, 'staff', ?, ?, ?, ?)`,
        [now().toISOString(), c.get("email"), enabled === 1 ? "phone-circ-on" : "phone-circ-off", id, "{}"],
      );
    }
    if (isHtmx(c)) {
      return c.html(<PhoneCircToggle id={id} csrf={c.get("csrf")} enabled={enabled === 1} saved />);
    }
    return flashRedirect(c, `/staff/patrons/${id}`, enabled === 1 ? "Phone borrowing is on." : "Phone borrowing is off.");
  });

  app.get("/staff/patrons/:id/anonymise/confirm", async (c) => {
    const id = Number(c.req.param("id"));
    return c.html(
      <ConfirmPage
        title="Anonymise borrower"
        message="This removes the borrower’s name, email, phone and photo. It cannot be undone."
        action={`/staff/patrons/${id}/anonymise`}
        csrf={c.get("csrf")}
        confirmLabel="Anonymise"
        staff
        path="/staff/patrons"
      />,
    );
  });

  app.post("/staff/patrons/:id/anonymise", async (c) => {
    const id = Number(c.req.param("id"));
    const open = await db.get<{ n: number }>("select count(*) as n from loans where patron_id = ? and returned_at is null", [id]);
    if ((open?.n ?? 0) > 0) return c.html(<MessagePage title="Borrower" message="This borrower still has items out." staff />, 400);
    await db.batch([
      { sql: "update patrons set surname = '', first_name = '', preferred_name = '', email = '', phone = '', staff_note = '', restriction_note = '', photo_key = null, anonymised_at = ?, status = 'anonymised' where id = ?", params: [now().toISOString(), id] },
      { sql: "delete from patron_identities where patron_id = ?", params: [id] },
    ]);
    await options.bucket?.delete(patronPhotoKey(id)).catch(() => undefined);
    return c.redirect("/staff/patrons");
  });

  async function handleCopySearchPage(c: Context<{ Variables: Vars }>, path: string) {
    const query = (c.req.query("q") ?? "").trim();
    const authorQuery = (c.req.query("author") ?? "").trim();
    const yearQuery = (c.req.query("year") ?? "").trim();
    const hasSearch = Boolean(query || authorQuery || yearQuery);
    let searched = false;
    let outcomes: Awaited<ReturnType<typeof searchCatalogueSources>>["outcomes"] = [];
    let candidates: Awaited<ReturnType<typeof searchCatalogueSources>>["candidates"] = [];

    if (hasSearch) {
      const rate = copySearchLimiter.check(c.get("email") || "staff", now().getTime());
      if (!rate.allowed) {
        return c.html(
          await renderAddRecord(c, {
            path,
            query,
            authorQuery,
            yearQuery,
            searchError: `Too many catalogue searches. Try again in ${rate.retryAfterSeconds} seconds.`,
          }),
          429,
        );
      }
      const sources = parseCopySources(await setting(db, "copy_sources"));
      const result = await searchCatalogueSources(
        { q: query, author: authorQuery, year: yearQuery },
        sources,
        { fetch: options.fetch },
      );
      searched = result.query.kind !== "empty";
      outcomes = result.outcomes;
      candidates = result.candidates;
    }

    return c.html(
      await renderAddRecord(c, {
        path,
        query,
        authorQuery,
        yearQuery,
        searched,
        outcomes,
        candidates,
      }),
    );
  }

  app.get("/staff/copy", async (c) => handleCopySearchPage(c, "/staff/records/new"));

  app.get("/staff/records/search/stream", async (c) => {
    const rate = copySearchLimiter.check(c.get("email") || "staff", now().getTime());
    if (!rate.allowed) {
      return c.text(`Too many catalogue searches. Try again in ${rate.retryAfterSeconds}s.`, 429, {
        "retry-after": String(rate.retryAfterSeconds),
      });
    }
    const q = (c.req.query("q") ?? "").trim();
    const author = (c.req.query("author") ?? "").trim();
    const year = (c.req.query("year") ?? "").trim();
    const parsedQuery = normaliseCopyQuery({ q, author, year });
    if (parsedQuery.kind === "empty") {
      return c.text("Search query required.", 400);
    }

    const sources = parseCopySources(await setting(db, "copy_sources"));
    const csrf = c.get("csrf");
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: string, data: unknown) => {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        };
        const settled: Awaited<ReturnType<typeof searchCatalogueSources>>["outcomes"] = [];
        void searchCatalogueSources(
          { q, author, year },
          sources,
          {
            fetch: options.fetch,
            onSourceResult: async (outcome, partialCandidates) => {
              settled.push(outcome);
              settled.sort((a, b) => a.source.sortOrder - b.source.sortOrder);
              send("source", {
                source: outcome.source,
                ok: outcome.ok,
                timedOut: outcome.timedOut,
                error: outcome.error,
                elapsedMs: outcome.elapsedMs,
                count: outcome.hits.length,
              });
              const html = (
                <CandidateList csrf={csrf} candidates={partialCandidates} outcomes={settled} searched />
              ).toString();
              send("update", { html, count: partialCandidates.length });
            },
          },
        )
          .then((finalResult) => {
            const html = (
              <CandidateList
                csrf={csrf}
                candidates={finalResult.candidates}
                outcomes={finalResult.outcomes}
                searched
              />
            ).toString();
            send("update", { html, count: finalResult.candidates.length });
            send("done", {
              totalCandidates: finalResult.candidates.length,
              totalSources: finalResult.outcomes.length,
              failedCount: finalResult.outcomes.filter((o) => !o.ok).length,
            });
            controller.close();
          })
          .catch((error: unknown) => {
            send("error", { message: error instanceof Error ? error.message : "Search failed." });
            controller.close();
          });
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
      },
    });
  });

  app.post("/staff/copy", async (c) => {
    const form = c.get("form");
    const rawMarc = parseMarc(form.marc ?? "");
    const validatedMarc = rawMarc ? marcRecordSchema.safeParse(rawMarc) : null;
    if (!validatedMarc || !validatedMarc.success) {
      return c.html(<ErrorPage title="Form" message="That form was not valid." staff action={{ href: "/staff", label: "Staff home" }} />, 400);
    }
    const cleaned = cleanImportedMarc(validatedMarc.data, form.sourceCode ?? "");
    const authorities = await db.all<{ id: number; heading: string; heading_norm: string }>(
      "select id, heading, heading_norm from authorities",
    );
    const marc = linkExactHeadings(cleaned, authorities.map((row) => ({ id: row.id, headingNorm: row.heading_norm })));
    const extracted = extractRecord(marc);
    const others = await db.all<{ id: number; title: string; author: string; isbns: string; lccn: string }>(
      "select id, title, author, isbns, lccn from records",
    );
    const revisionSource = formatCopyRevisionSource(form.sourceName ?? "");
    const recordId = Number(form.record || "0");
    let targetId = recordId;

    if (recordId > 0) {
      const existing = await db.get<{ marc: string }>("select marc from records where id = ?", [recordId]);
      if (!existing) return c.html(<ErrorPage title="Not found" message="Record not found." staff action={{ href: "/staff", label: "Staff home" }} />, 404);
      const local = JSON.parse(existing.marc) as MarcRecord;
      await updateRecord(db, recordId, overlayMarc(local, marc), { now: now().toISOString(), actor: c.get("email"), source: revisionSource });
    } else {
      targetId = await insertRecord(db, marc, { now: now().toISOString(), actor: c.get("email"), source: revisionSource });
    }

    const warning = [
      duplicateWarning(
        others.map((row) => ({ id: row.id, title: row.title, author: row.author, isbns: JSON.parse(row.isbns) as string[], lccn: row.lccn })),
        { id: targetId, title: extracted.title, author: extracted.author, isbns: extracted.isbns, lccn: extracted.lccn },
      ),
      extracted.callNumber ? lcShapeWarning(extracted.callNumber) : "",
      nearHeadingMatches(extracted.author, authorities.map((row) => ({ id: row.id, heading: row.heading, headingNorm: row.heading_norm })))
        .map((match) => `Near match: ${match.heading}`)
        .join(" "),
    ].filter(Boolean).join(" ");

    if (form.after === "copy") {
      return c.redirect(`/staff/records/${targetId}?addCopy=1${warning ? `&warning=${encodeURIComponent(warning)}` : ""}#add-copy`);
    }
    return c.redirect(warning ? `/staff/records/${targetId}?warning=${encodeURIComponent(warning)}` : `/staff/records/${targetId}`);
  });

  app.post("/staff/backup", async (c) => {
    if (!options.bucket) return c.html(<ErrorPage title="Backup" message="Backup storage is not configured." staff action={{ href: "/staff", label: "Staff home" }} />, 404);
    const folder = `backups/${now().toISOString().replaceAll(":", "-")}`;
    try {
      await saveBackup(db, options.bucket, folder, now());
    } catch (error) {
      const message = error instanceof Error ? error.message : "The backup failed.";
      return c.html(<MessagePage title="Backup" message={message} staff />, 500);
    }
    return flashRedirect(c, "/staff", `Saved ${folder}.`);
  });

  app.get("/staff/checkout", async (c) => {
    // "Check out to this borrower" links arrive with the borrower already chosen.
    const chosen = Number(c.req.query("patron_id") ?? "");
    const patron = Number.isInteger(chosen) && chosen > 0 ? await deskPatronCard(db, chosen, now()) : null;
    return c.html(
      <DeskCheckoutPage csrf={c.get("csrf")} path="/staff/checkout" staffEmail={c.get("email")} patron={patron} />,
    );
  });

  app.post("/staff/checkout", async (c) => {
    const form = c.get("form");
    let patronId = form.patron_id ? Number(form.patron_id) : NaN;
    let matchCount = 0;
    if (!form.patron_id) {
      const resolved = await resolvePatron(db, form.patron ?? "");
      patronId = resolved.id ?? NaN;
      matchCount = resolved.matchCount;
    }
    const page = (extra: {
      patron?: DeskPatron | null;
      rows?: { title: string; barcode: string; callNumber?: string; dueAt: string; ok: boolean; message?: string }[];
      error?: string;
      confirm?: boolean;
      matchCount?: number;
    }) => (
      <DeskCheckoutPage
        csrf={c.get("csrf")}
        path="/staff/checkout"
        staffEmail={c.get("email")}
        {...extra}
      />
    );
    if (Number.isNaN(patronId) || patronId == null) {
      const fragment = (
        <DeskCheckoutWorkspace
          csrf={c.get("csrf")}
          error={matchCount > 1 ? undefined : "No single borrower matches that name, card, or email."}
          matchCount={matchCount > 1 ? matchCount : undefined}
        />
      );
      return renderDeskError(c, fragment, page({
        error: matchCount > 1 ? undefined : "No single borrower matches that name, card, or email.",
        matchCount: matchCount > 1 ? matchCount : undefined,
      }));
    }
    const patronCard = await deskPatronCard(db, patronId, now());
    if (!form.barcode) {
      const fragment = <DeskCheckoutWorkspace csrf={c.get("csrf")} patron={patronCard} />;
      return renderDesk(c, fragment, page({ patron: patronCard }));
    }
    const barcode = z.string().min(1).parse(form.barcode);
    const limited = await db.get<{ branch_code: string | null }>("select branch_code from staff_users where email = ?", [c.get("email")]);
    const located = await db.get<{ current_branch: string; title?: string; call_number?: string }>(
      `select i.current_branch, i.call_number, r.title from items i join records r on r.id = i.record_id where i.barcode = ? collate nocase`,
      [barcode],
    );
    if (located && !staffMayUseBranch(limited?.branch_code ?? null, located.current_branch)) {
      const err = "This copy is at another branch.";
      const fragment = <DeskCheckoutWorkspace csrf={c.get("csrf")} patron={patronCard} error={err} />;
      return renderDeskError(c, fragment, page({ patron: patronCard, error: err }));
    }
    const result = await checkoutBarcode(db, {
      patronId,
      barcode,
      channel: "desk",
      actor: c.get("email"),
      now: now(),
      staffOverride: form.override === "1",
      overrideDueAt: form.due ? `${form.due}T00:00:00.000Z` : null,
      overrideReason: form.reason ?? "",
    });
    const row = {
      title: located?.title ?? barcode,
      barcode,
      callNumber: located?.call_number,
      dueAt: result.ok ? result.dueAt : "",
      ok: result.ok,
      message: result.ok ? undefined : result.message,
    };
    if (isHtmx(c)) {
      return c.html(
        <>
          <li class={row.ok ? "status good" : "status critical"}>
            {row.ok ? (
              <>✓ <cite>{row.title}</cite>{row.callNumber ? <> · <span class="call">{row.callNumber}</span></> : null} · due {row.dueAt.slice(0, 10)}</>
            ) : (
              <>✗ {row.message}{!result.ok && result.needsConfirm ? <LendAnywayForm csrf={c.get("csrf")} patronId={patronId} barcode={barcode} /> : null}</>
            )}
          </li>
          {result.ok && result.holdFilled ? <li id={`desk-hold-${result.holdFilled}`} hx-swap-oob="delete" /> : null}
        </>,
        result.ok ? 200 : 422,
      );
    }
    return c.html(
      page({
        patron: result.ok ? await deskPatronCard(db, patronId, now()) : patronCard,
        rows: [row],
        error: result.ok ? undefined : result.message,
        confirm: !result.ok && result.needsConfirm === true,
      }),
      result.ok ? 200 : 422,
    );
  });

  app.get("/staff/checkin", async (c) => {
    const branches = await branchOptions(db);
    const main = (await setting(db, "main_branch")) ?? "";
    const staffBranch = await db.get<{ branch_code: string | null }>("select branch_code from staff_users where email = ?", [c.get("email")]);
    const remembered =
      getCookie(c, "checkin_branch") ||
      staffBranch?.branch_code ||
      (branches.some((b) => b.code === main) ? main : "") ||
      branches[0]?.code ||
      "";
    return c.html(
      <DeskCheckinPage
        csrf={c.get("csrf")}
        path="/staff/checkin"
        staffEmail={c.get("email")}
        branches={branches}
        branch={remembered}
        outNow={await openLoansForCheckin(db, now())}
      />,
    );
  });

  app.post("/staff/checkin", async (c) => {
    const form = c.get("form");
    const limited = await db.get<{ branch_code: string | null }>("select branch_code from staff_users where email = ?", [c.get("email")]);
    const branches = await branchOptions(db);
    if (!staffMayUseBranch(limited?.branch_code ?? null, form.branch ?? "")) {
      const message = "This session is limited to one branch.";
      return renderDeskError(
        c,
        <p class="error" role="alert">{message}</p>,
        <MessagePage title="Check in" message={message} staff />,
      );
    }
    const branch = z.string().min(1).max(20).parse(form.branch);
    setCookie(c, "checkin_branch", branch, { path: "/", maxAge: 60 * 60 * 24 * 30, httpOnly: true });
    const typed = z.string().trim().min(1).parse(form.barcode);
    const result = await checkinBarcode(db, {
      barcode: typed,
      branch,
      actor: c.get("email"),
      now: now(),
      channel: "desk",
    });
    const action = result.ok
      ? (result.holdFor ? `Hold for ${result.holdFor}: holds shelf` : result.message.includes("transit") || result.message.includes("Send")
        ? result.message
        : "Shelve")
      : result.message;
    const barcode = result.ok ? result.barcode : typed;
    const title = await db.get<{ title: string }>(
      `select r.title from items i join records r on r.id = i.record_id where i.barcode = ? collate nocase`,
      [barcode],
    );
    const row = {
      barcode,
      borrower: result.ok ? result.borrower : undefined,
      title: title?.title,
      message: result.message,
      ok: result.ok,
      action,
    };
    if (isHtmx(c)) {
      return c.html(
        <li
          class={row.ok ? (row.action.startsWith("Hold") || row.action.startsWith("Send") ? "status warning" : "status good") : "status critical"}
          data-returned={row.ok ? row.barcode : undefined}
        >
          <span class="call">{row.barcode}</span>
          {row.title ? <> · <cite>{row.title}</cite></> : null}
          {row.borrower ? <span class="muted"> · from {row.borrower}</span> : null}
          <strong class="desk-action">{row.action}</strong>
        </li>,
        result.ok ? 200 : 422,
      );
    }
    return c.html(
      <DeskCheckinPage
        csrf={c.get("csrf")}
        path="/staff/checkin"
        staffEmail={c.get("email")}
        branches={branches}
        branch={branch}
        rows={[row]}
        outNow={await openLoansForCheckin(db, now())}
      />,
      result.ok ? 200 : 422,
    );
  });

  app.get("/staff/records/new", async (c) => handleCopySearchPage(c, "/staff/records/new"));

  app.post("/staff/records/extract", async (c) => {
    const files = c.get("files");
    const slotMap: [string, PhotoSlot][] = [
      ["photo1", "title_page"],
      ["photo2", "imprint_page"],
      ["photo3", "cover_spine"],
    ];
    const photos: { slot: PhotoSlot; bytes: Uint8Array; type: string }[] = [];
    for (const [key, slot] of slotMap) {
      const file = files[key];
      if (!file || file.bytes.byteLength === 0) continue;
      if (file.bytes.byteLength > 4 * 1024 * 1024) {
        return c.html(
          await renderAddRecord(c, {
            path: "/staff/records/new",
            photoError: "Each photograph must be under 4 MB.",
          }),
          400,
        );
      }
      if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) {
        return c.html(
          await renderAddRecord(c, {
            path: "/staff/records/new",
            photoError: "Photographs must be JPEG, PNG, or WebP.",
          }),
          400,
        );
      }
      photos.push({ slot, bytes: file.bytes, type: file.type });
    }

    const extracted = await extractFromImprintPhotos(db, {
      photos,
      actor: c.get("email"),
      now: now(),
      apiKey: options.visionApiKey,
      gatewayUrl: options.aiGatewayUrl,
      gatewayToken: options.aiGatewayToken,
      fetch: options.fetch,
    });
    if (!extracted.ok) {
      return c.html(
        await renderAddRecord(c, {
          path: "/staff/records/new",
          photoError: extracted.message,
        }),
        extracted.status === 429 ? 429 : extracted.status === 400 ? 400 : 502,
      );
    }

    const draft = imprintToDraftForm(extracted.extraction, now().toISOString());
    const autoQuery = queryFromExtraction(extracted.extraction);
    if (autoQuery) {
      const sources = parseCopySources(await setting(db, "copy_sources"));
      const search = await searchCatalogueSources(autoQuery, sources, { fetch: options.fetch });
      if (search.candidates.length > 0) {
        return c.html(
          await renderAddRecord(c, {
            path: "/staff/records/new",
            query: autoQuery.isbn || autoQuery.title || "",
            authorQuery: autoQuery.author ?? "",
            yearQuery: autoQuery.year ?? "",
            searched: true,
            outcomes: search.outcomes,
            candidates: search.candidates,
            photoMatchedCatalog: true,
            draft,
          }),
        );
      }
      return c.html(
        await renderAddRecord(c, {
          path: "/staff/records/new",
          query: autoQuery.isbn || autoQuery.title || "",
          authorQuery: autoQuery.author ?? "",
          yearQuery: autoQuery.year ?? "",
          searched: true,
          outcomes: search.outcomes,
          candidates: [],
          draft,
        }),
      );
    }

    return c.html(
      await renderAddRecord(c, {
        path: "/staff/records/new",
        draft,
      }),
    );
  });

  const extraMarcSchema = z.object({
    note588: z.string().max(400).optional(),
    statementOfResponsibility: z.string().max(400).optional(),
    contributors: z.array(z.object({ name: z.string().max(200), role: z.string().max(100).optional() })).optional(),
    lccn: z.string().max(40).optional(),
    language: z.string().max(20).optional(),
  });

  app.post("/staff/records", async (c) => {
    const form = c.get("form");
    const title = z.string().min(1).parse(form.title);
    let extra: z.infer<typeof extraMarcSchema> = {};
    if (form.extraMarc?.trim()) {
      try {
        const parsedExtra = extraMarcSchema.safeParse(JSON.parse(form.extraMarc));
        if (parsedExtra.success) extra = parsedExtra.data;
      } catch {
        // Ignore malformed optional extraMarc JSON.
      }
    }
    const subjects = (form.subjectsText ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const pubYear = (form.pubYear ?? "").trim();
    let marc = marcFromQuickForm({
      title,
      subtitle: form.subtitle ?? "",
      statementOfResponsibility: extra.statementOfResponsibility ?? "",
      author: form.author ?? "",
      contributors: extra.contributors,
      isbn: form.isbn ?? "",
      lccn: extra.lccn ?? "",
      edition: form.edition ?? "",
      place: form.place ?? "",
      publisher: form.publisher ?? "",
      pubYear,
      extent: form.extent ?? "",
      series: form.series ?? "",
      seriesNumber: form.seriesNumber ?? "",
      note: form.note ?? "",
      note588: extra.note588 ?? "",
      summary: form.summary ?? "",
      subjects,
      lcClass: form.lcClass ?? "",
      lcCutter: form.lcCutter ?? "",
      dewey: form.dewey ?? "",
    });
    if (extra.language || pubYear) {
      const f008 = build008({
        entered: now().toISOString().slice(0, 10),
        year: pubYear,
        language: extra.language || "eng",
      });
      marc = { ...marc, fields: [{ "008": f008 }, ...marc.fields] };
    }
    const authorities = await db.all<{ id: number; heading: string; heading_norm: string }>(
      "select id, heading, heading_norm from authorities",
    );
    marc = linkExactHeadings(marc, authorities.map((row) => ({ id: row.id, headingNorm: row.heading_norm })));
    const source = form.draftSource === "photo" ? "Extracted from title page photographs" : "staff edit";
    const recordId = await insertRecord(db, marc, { now: now().toISOString(), actor: c.get("email"), source });

    const branch = (form.branch ?? "").trim();
    if (branch) {
      setCookie(c, "record_branch", branch, {
        path: "/",
        maxAge: 60 * 60 * 24 * 30,
        httpOnly: true,
        sameSite: "Lax",
        secure: options.secureCookies ?? false,
      });
    }
    const callNumber = [form.lcClass ?? "", form.lcCutter ?? ""].filter(Boolean).join(" ");
    await insertItem(db, {
      recordId,
      homeBranch: branch,
      currentBranch: branch,
      barcode: form.barcode ?? "",
      callNumber,
      itemType: form.itemType || "BOOK",
      collection: form.collection ?? "",
      location: form.location ?? "",
      enumchron: form.enumchron ?? "",
      notForLoan: Number(form.notForLoan || "0"),
      now: now().toISOString(),
      actor: c.get("email"),
    });

    const extracted = extractRecord(marc);
    const others = await db.all<{ id: number; title: string; author: string; isbns: string; lccn: string }>(
      "select id, title, author, isbns, lccn from records",
    );
    const warning = [
      duplicateWarning(
        others.map((row) => ({ id: row.id, title: row.title, author: row.author, isbns: JSON.parse(row.isbns) as string[], lccn: row.lccn })),
        { id: recordId, title: extracted.title, author: extracted.author, isbns: extracted.isbns, lccn: extracted.lccn },
      ),
      extracted.callNumber ? lcShapeWarning(extracted.callNumber) : "",
    ].filter(Boolean).join(" ");

    return c.redirect(warning ? `/staff/records/${recordId}?warning=${encodeURIComponent(warning)}` : `/staff/records/${recordId}`);
  });

  app.get("/staff/sources", async (c) => {
    if (c.get("staffRole") !== "admin") {
      return c.html(<ErrorPage title="Sources" message="An admin has to do that." staff action={{ href: "/staff", label: "Staff home" }} />, 403);
    }
    const sources = parseCopySources(await setting(db, "copy_sources"));
    const editId = c.req.query("edit") ?? "";
    const editing = editId ? sources.find((s) => s.id === editId) ?? null : null;
    return c.html(
      <CopySourcesPage
        csrf={c.get("csrf")}
        staffEmail={c.get("email")}
        isAdmin
        sources={sources}
        editing={editing}
        flash={takeFlash(c)}
      />,
    );
  });

  app.post("/staff/sources", async (c) => {
    if (c.get("staffRole") !== "admin") {
      return c.html(<ErrorPage title="Sources" message="An admin has to do that." staff action={{ href: "/staff", label: "Staff home" }} />, 403);
    }
    const form = c.get("form");
    if (form.reset === "1") {
      await db.run(
        "insert into settings (key, value) values ('copy_sources', ?) on conflict(key) do update set value = excluded.value",
        [JSON.stringify(defaultCopySources)],
      );
      return flashRedirect(c, "/staff/sources", "Reset to starting catalogue sources.");
    }
    const parsed = copySourceSchema.safeParse({
      id: form.id?.trim() || undefined,
      code: form.code?.trim() || undefined,
      name: form.name ?? "",
      protocol: "sru",
      baseUrl: form.baseUrl ?? "",
      version: form.version === "1.2" ? "1.2" : "1.1",
      isbnIndex: form.isbnIndex ?? "",
      titleIndex: form.titleIndex ?? "",
      authorIndex: form.authorIndex ?? "",
      lccnIndex: form.lccnIndex ?? "",
      yearIndex: form.yearIndex ?? "",
      schema: form.schema ?? "",
      enabled: form.enabled === "1",
      sortOrder: Number(form.sortOrder || "100"),
    });
    if (!parsed.success) {
      return c.html(<ErrorPage title="Catalogue sources" message="That source configuration was not valid." staff action={{ href: "/staff/sources", label: "Back" }} />, 400);
    }
    const current = parseCopySources(await setting(db, "copy_sources"));
    const updated = current.some((s) => s.id === parsed.data.id)
      ? current.map((s) => (s.id === parsed.data.id ? parsed.data : s))
      : [...current, parsed.data];
    updated.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    await db.run(
      "insert into settings (key, value) values ('copy_sources', ?) on conflict(key) do update set value = excluded.value",
      [JSON.stringify(updated)],
    );
    return flashRedirect(c, "/staff/sources", `Saved ${parsed.data.name}.`);
  });

  app.post("/staff/sources/:id/delete", async (c) => {
    if (c.get("staffRole") !== "admin") {
      return c.html(<ErrorPage title="Sources" message="An admin has to do that." staff action={{ href: "/staff", label: "Staff home" }} />, 403);
    }
    const id = decodeURIComponent(c.req.param("id"));
    const current = parseCopySources(await setting(db, "copy_sources"));
    const next = current.filter((s) => s.id !== id);
    await db.run(
      "insert into settings (key, value) values ('copy_sources', ?) on conflict(key) do update set value = excluded.value",
      [JSON.stringify(next)],
    );
    return flashRedirect(c, "/staff/sources", "Removed catalogue source.");
  });

  app.post("/staff/sources/:id/test", async (c) => {
    if (c.get("staffRole") !== "admin") {
      return c.html(<ErrorPage title="Sources" message="An admin has to do that." staff action={{ href: "/staff", label: "Staff home" }} />, 403);
    }
    const id = decodeURIComponent(c.req.param("id"));
    const sources = parseCopySources(await setting(db, "copy_sources"));
    const source: CopySource | undefined = sources.find((s) => s.id === id);
    if (!source) {
      return c.html(<ErrorPage title="Catalogue sources" message="Source not found." staff action={{ href: "/staff/sources", label: "Back" }} />, 404);
    }
    const isbn = (c.get("form").isbn ?? "").trim() || "9780140449136";
    const result = await testCatalogueSource(source, isbn, options.fetch);
    const testResult: SourceTestOutcome = {
      sourceName: source.name,
      ok: result.ok,
      count: result.count,
      elapsedMs: result.elapsedMs,
      sampleTitle: result.sampleTitle,
      error: result.error,
    };
    return c.html(
      <CopySourcesPage
        csrf={c.get("csrf")}
        staffEmail={c.get("email")}
        isAdmin
        sources={sources}
        testResult={testResult}
      />,
    );
  });

  /** CAT-11: suggest an LC call number from Harvard Library or Open Library for a record that has none. */
  app.get("/staff/records/:id/call-number-suggestion", async (c) => {
    const record = await db.get<{ marc: string }>("select marc from records where id = ?", [Number(c.req.param("id"))]);
    if (!record) return c.html(<p class="field-hint">Record not found.</p>, 404);
    const extracted = extractRecord(JSON.parse(record.marc) as MarcRecord);
    const found = await findLcCallNumber(
      { isbns: extracted.isbns, title: extracted.title, author: extracted.author, year: extracted.pubYear },
      options.fetch ?? fetch,
    );
    if (!found) {
      return c.html(<p class="field-hint">No LC call number found at Harvard Library or Open Library. Type one in, or leave it for the Needs a call number list.</p>);
    }
    return c.html(
      <p class="field-hint call-number-suggestion" data-suggested-call-number={found.callNumber}>
        Suggested: <span class="call">{found.callNumber}</span>, from {found.source} (matched by {found.matchedBy}). Check it before saving.{" "}
        <button type="button" class="btn secondary" data-use-call-number={found.callNumber}>Use it</button>
      </p>,
    );
  });

  app.get("/staff/records/:id", async (c) => {
    const page = await recordPage(db, Number(c.req.param("id")));
    if (!page) {
      return c.html(
        <ErrorPage title="Not found" message="Record not found." staff action={{ href: "/staff", label: "Staff home" }} />,
        404,
      );
    }
    const extracted = extractRecord(JSON.parse(page.record.marc) as MarcRecord);
    const barcodes = await db.all<{ barcode: string }>("select barcode from items");
    const nextBarcode = nextItemBarcode(barcodes.map((row) => row.barcode), now().getUTCFullYear());
    const branches = await branchOptions(db);
    const itemTypes = await lookupOptions(db, "item_type");
    const collections = await lookupOptions(db, "collection");
    const defaultBranch = await resolveDefaultBranch(c, branches);
    const openAddCopy = c.req.query("addCopy") === "1";
    // LBL-12: after a copy is added, offer its labels straight away.
    const addedCopy = page.holdings.find((holding) => c.req.query("added") && holding.barcode.toLowerCase() === c.req.query("added")!.toLowerCase());
    // CAT-9 / CAT-11: the record's 050/090, else another copy's call number; if neither, look one up after the page loads.
    const copyCallNumber = page.holdings.map((holding) => holding.callNumber).find((value) => value && value.trim()) ?? "";
    const defaultCallNumber = extracted.callNumber || copyCallNumber;
    const hasCover = await recordHasStoredCover(page.record.id, page.record.isbns);
    return c.html(
      <Layout title={page.record.title} {...staffShell(c, "/staff/records")}>
        <h1>{page.record.title}</h1>
        {c.req.query("warning") ? <p class="banner">{c.req.query("warning")}</p> : null}
        {addedCopy ? (
          <p class="banner good" role="status">
            Copy {addedCopy.barcode} added. <a href={`/staff/labels?barcode=${encodeURIComponent(addedCopy.barcode)}`}>Print its labels</a>
          </p>
        ) : null}
        <p>{page.record.author}</p>
        <form class="stack" method="post" action={`/staff/records/${page.record.id}`} data-marc-form>
          {csrfField(c.get("csrf"))}
          <label class="field">MARC
            <textarea class="call marc-editor" name="marc" rows={16} data-marc-editor>{marcToLines(JSON.parse(page.record.marc) as MarcRecord)}</textarea>
          </label>
          <div class="sticky-actions">
            <button class="btn primary" type="submit">Save record</button>
            <a href={`/records/${page.record.id}`}>Catalogue page</a>
            <a href={`/staff/records/${page.record.id}/history`}>History</a>
            <span class="unsaved" data-unsaved hidden>Unsaved changes</span>
          </div>
        </form>
        <form class="record-cover-pick" method="post" action={`/staff/records/${page.record.id}/cover`} enctype="multipart/form-data">
          {csrfField(c.get("csrf"))}
          {hasCover ? (
            <img class="cover-thumb" src={`/covers/record/${page.record.id}`} alt="" />
          ) : (
            <span class="cover-thumb placeholder" aria-hidden="true" />
          )}
          <label class="field">Cover
            <input type="file" name="cover" accept={COVER_ACCEPT} data-cover-auto />
            <span class="field-hint">Choosing a file uploads it</span>
          </label>
        </form>
        {!hasCover ? (
          <p><a href={`/staff/records/${page.record.id}/cover/suggest`}>Find a cover</a></p>
        ) : null}
        <div class="danger-zone">
          <a class="btn danger" href={`/staff/records/${page.record.id}/delete/confirm`}>Delete record</a>
        </div>
        <p class="label">Copies</p>
        {page.holdings.length === 0 ? <p class="empty">No copies yet.</p> : (
          <table class="copies-table">
            <thead>
              <tr><th>Barcode</th><th>Call number</th><th>Status</th><th></th></tr>
            </thead>
            <tbody>
              {page.holdings.map((holding) => (
                <tr>
                  <td class="call">{holding.barcode}</td>
                  <td class="call">{holding.callNumber}</td>
                  <td>{holding.status.replaceAll("_", " ")}</td>
                  <td>
                    <div class="row-actions">
                      <a class="btn secondary" href={`/staff/items/${holding.id}/edit`}>Edit</a>
                      <a class="btn secondary" href={`/staff/labels?barcode=${encodeURIComponent(holding.barcode)}`}>Print labels</a>
                      <a class="btn danger" href={`/staff/items/${holding.id}/delete/confirm`}>Delete</a>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <details class="fold" id="add-copy" open={openAddCopy}>
          <summary>+ Add a copy</summary>
          <form class="stack" method="post" action={`/staff/records/${page.record.id}/items`}>
            {csrfField(c.get("csrf"))}
            <label class="field">Barcode <input class="short" name="barcode" value={nextBarcode} /></label>
            <label class="field">Call number <input class="short" name="callNumber" value={defaultCallNumber} data-call-number /></label>
            {defaultCallNumber ? null : (
              <p
                class="field-hint"
                hx-get={`/staff/records/${page.record.id}/call-number-suggestion`}
                hx-trigger="load"
                hx-swap="outerHTML"
              >
                Looking for an LC call number…
              </p>
            )}
            <label class="field">Home branch
              <select class="medium" name="branch" required>
                {branches.map((option) => (
                  <option value={option.code} selected={option.code === defaultBranch}>{option.label}</option>
                ))}
              </select>
            </label>
            <label class="field">Item type
              <select class="medium" name="itemType">
                {(itemTypes.length ? itemTypes : [{ code: "BOOK", label: "Book" }]).map((option) => (
                  <option value={option.code} selected={option.code === "BOOK"}>{option.label}</option>
                ))}
              </select>
            </label>
            <label class="field">Collection
              <select class="medium" name="collection">
                <option value="">—</option>
                {collections.map((option) => <option value={option.code}>{option.label}</option>)}
              </select>
            </label>
            <label class="field">Enumeration <input class="short" name="enumchron" /></label>
            <p class="field-hint">Volume or part, for multi-volume sets (e.g. v.2, Vol. 3 pt 1). Leave blank for single-volume books.</p>
            <label class="field inline-check">
              <input type="checkbox" name="notForLoan" value="1" />
              Not for loan
            </label>
            <button class="btn primary" type="submit">Add copy</button>
          </form>
        </details>
        <script src="/staff-record.js" />
      </Layout>,
    );
  });

  app.get("/staff/records/:id/delete/confirm", async (c) => {
    const id = Number(c.req.param("id"));
    return c.html(
      <ConfirmPage
        title="Delete record"
        message="Delete this bibliographic record? Copies must be removed first."
        action={`/staff/records/${id}/delete`}
        csrf={c.get("csrf")}
        confirmLabel="Delete record"
        staff
        path="/staff/records"
      />,
    );
  });

  /** CAT-4: edit one copy (barcode, call number, branch, type, collection, enumeration, not for loan, notes). */
  type EditableItem = {
    id: number;
    record_id: number;
    barcode: string;
    call_number: string;
    home_branch: string;
    item_type: string;
    collection: string;
    enumchron: string;
    not_for_loan: number;
    public_note: string;
    staff_note: string;
  };
  const ITEM_EDIT_SQL =
    "select id, record_id, barcode, call_number, home_branch, item_type, collection, enumchron, not_for_loan, public_note, staff_note from items where id = ?";

  async function itemEditPage(c: Context, item: EditableItem, error?: string) {
    const branches = await branchOptions(db);
    const itemTypes = await lookupOptions(db, "item_type");
    const collections = await lookupOptions(db, "collection");
    const record = await db.get<{ title: string }>("select title from records where id = ?", [item.record_id]);
    return (
      <Layout title="Edit copy" {...staffShell(c, "/staff/records")}>
        <p><a href={`/staff/records/${item.record_id}`}>← {displayTitle(record?.title ?? "") || "Record"}</a></p>
        <h1>Edit copy <span class="call">{item.barcode}</span></h1>
        {error ? <p class="error" role="alert">{error}</p> : null}
        <form class="stack" method="post" action={`/staff/items/${item.id}`}>
          {csrfField(c.get("csrf"))}
          <label class="field">Barcode <input class="short" name="barcode" value={item.barcode} required autocomplete="off" /></label>
          <label class="field">Call number <input class="short" name="callNumber" value={item.call_number} /></label>
          <label class="field">Home branch
            <select class="medium" name="branch" required>
              {branches.map((option) => <option value={option.code} selected={option.code === item.home_branch}>{option.label}</option>)}
            </select>
          </label>
          <label class="field">Item type
            <select class="medium" name="itemType">
              {itemTypes.map((option) => <option value={option.code} selected={option.code === item.item_type}>{option.label}</option>)}
            </select>
          </label>
          <label class="field">Collection
            <select class="medium" name="collection">
              <option value="">—</option>
              {collections.map((option) => <option value={option.code} selected={option.code === item.collection}>{option.label}</option>)}
            </select>
          </label>
          <label class="field">Enumeration <input class="short" name="enumchron" value={item.enumchron} /></label>
          <p class="field-hint">Volume or part, for multi-volume sets (e.g. v.2, Vol. 3 pt 1). Leave blank for single-volume books.</p>
          <label class="field">Public note <input class="medium" name="publicNote" value={item.public_note} /></label>
          <label class="field">Staff note <input class="medium" name="staffNote" value={item.staff_note} /></label>
          <label class="field inline-check">
            <input type="checkbox" name="notForLoan" value="1" checked={item.not_for_loan !== 0} />
            Not for loan
          </label>
          <div class="row-actions">
            <button class="btn primary" type="submit">Save copy</button>
            <a class="btn secondary" href={`/staff/records/${item.record_id}`}>Cancel</a>
          </div>
        </form>
      </Layout>
    );
  }

  app.get("/staff/items/:id{[0-9]+}/edit", async (c) => {
    const item = await db.get<EditableItem>(ITEM_EDIT_SQL, [Number(c.req.param("id"))]);
    if (!item) return c.html(<ErrorPage title="Not found" message="Copy not found." staff action={{ href: "/staff", label: "Staff home" }} />, 404);
    return c.html(await itemEditPage(c, item));
  });

  app.post("/staff/items/:id{[0-9]+}", async (c) => {
    const id = Number(c.req.param("id"));
    const before = await db.get<EditableItem>(ITEM_EDIT_SQL, [id]);
    if (!before) return c.html(<ErrorPage title="Not found" message="Copy not found." staff action={{ href: "/staff", label: "Staff home" }} />, 404);
    const form = c.get("form");
    const after: EditableItem = {
      ...before,
      barcode: (form.barcode ?? "").trim(),
      call_number: (form.callNumber ?? "").replace(/\s+/g, " ").trim(),
      home_branch: z.string().min(1).max(20).parse(form.branch),
      item_type: form.itemType || before.item_type,
      collection: form.collection ?? "",
      enumchron: (form.enumchron ?? "").trim(),
      not_for_loan: form.notForLoan ? (before.not_for_loan !== 0 ? before.not_for_loan : 1) : 0,
      public_note: (form.publicNote ?? "").trim(),
      staff_note: (form.staffNote ?? "").trim(),
    };
    if (!after.barcode) return c.html(await itemEditPage(c, after, "Barcode is required."), 422);
    const clash = await db.get<{ id: number; record_id: number }>(
      "select id, record_id from items where barcode = ? collate nocase and id != ?",
      [after.barcode, id],
    );
    if (clash) {
      return c.html(await itemEditPage(c, after, `Barcode ${after.barcode} is already used by another copy (record ${clash.record_id}).`), 422);
    }
    const keys = ["barcode", "call_number", "home_branch", "item_type", "collection", "enumchron", "not_for_loan", "public_note", "staff_note"] as const;
    const changed = keys.filter((key) => after[key] !== before[key]);
    if (changed.length === 0) return flashRedirect(c, `/staff/records/${before.record_id}`, "No changes to save.");
    const pick = (row: EditableItem) => JSON.stringify(Object.fromEntries(changed.map((key) => [key, row[key]])));
    await db.batch([
      {
        sql: `update items set barcode = ?, call_number = ?, call_number_sort = ?, home_branch = ?, item_type = ?, collection = ?,
                enumchron = ?, not_for_loan = ?, public_note = ?, staff_note = ? where id = ?`,
        params: [
          after.barcode, after.call_number, lcSortKey(after.call_number), after.home_branch, after.item_type, after.collection,
          after.enumchron, after.not_for_loan, after.public_note, after.staff_note, id,
        ],
      },
      revisionStatement("items", String(id), "edit", "staff edit", c.get("email"), now().toISOString(), pick(before), pick(after)),
    ]);
    const note = changed.includes("barcode") ? ` Barcode ${before.barcode} is now ${after.barcode}; reprint its label if needed.` : "";
    return flashRedirect(c, `/staff/records/${before.record_id}`, `Copy saved.${note}`);
  });

  app.get("/staff/items/:id/delete/confirm", async (c) => {
    const id = Number(c.req.param("id"));
    const item = await db.get<{ record_id: number; barcode: string }>("select record_id, barcode from items where id = ?", [id]);
    return c.html(
      <ConfirmPage
        title="Delete copy"
        message={`Delete copy ${item?.barcode ?? id}?`}
        action={`/staff/items/${id}/delete`}
        csrf={c.get("csrf")}
        confirmLabel="Delete copy"
        staff
        path="/staff/records"
      />,
    );
  });

  app.post("/staff/records/:id/items", async (c) => {
    const recordId = Number(c.req.param("id"));
    const record = await db.get<{ id: number }>("select id from records where id = ?", [recordId]);
    if (!record) return c.html(<ErrorPage title="Not found" message="Record not found." staff action={{ href: "/staff", label: "Staff home" }} />, 404);
    const barcodes = await db.all<{ barcode: string }>("select barcode from items");
    const typed = (c.get("form").barcode ?? "").trim();
    const barcode = typed || nextItemBarcode(barcodes.map((row) => row.barcode), now().getUTCFullYear());
    const branch = z.string().min(1).max(20).parse(c.get("form").branch);
    setCookie(c, "record_branch", branch, {
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
      httpOnly: true,
      sameSite: "Lax",
      secure: options.secureCookies ?? false,
    });
    await insertItem(db, {
      recordId,
      homeBranch: branch,
      currentBranch: branch,
      barcode,
      callNumber: c.get("form").callNumber ?? "",
      itemType: c.get("form").itemType || "BOOK",
      collection: c.get("form").collection ?? "",
      location: c.get("form").location ?? "",
      enumchron: c.get("form").enumchron ?? "",
      notForLoan: Number(c.get("form").notForLoan || "0"),
      now: now().toISOString(),
      actor: c.get("email"),
    });
    return c.redirect(`/staff/records/${recordId}?added=${encodeURIComponent(barcode)}`);
  });

  app.post("/staff/records/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const existing = await db.get<{ marc: string }>("select marc from records where id = ?", [id]);
    if (!existing) return c.html(<ErrorPage title="Not found" message="Record not found." staff action={{ href: "/staff", label: "Staff home" }} />, 404);
    const parsed = marcFromLines(c.get("form").marc ?? "");
    if (!parsed.ok) return c.html(<MessagePage title="Record" message={parsed.error} staff />, 400);
    const authorities = await db.all<{ id: number; heading: string; heading_norm: string }>("select id, heading, heading_norm from authorities");
    const marc = linkExactHeadings(parsed.record, authorities.map((row) => ({ id: row.id, headingNorm: row.heading_norm })));
    await updateRecord(db, id, marc, { now: now().toISOString(), actor: c.get("email"), source: "staff edit" });
    const extracted = extractRecord(marc);
    const others = await db.all<{ id: number; title: string; author: string; isbns: string }>("select id, title, author, isbns from records");
    const warning = [
      duplicateWarning(
        others.map((row) => ({ id: row.id, title: row.title, author: row.author, isbns: JSON.parse(row.isbns) as string[] })),
        { id, title: extracted.title, author: extracted.author, isbns: extracted.isbns },
      ),
      extracted.callNumber ? lcShapeWarning(extracted.callNumber) : "",
      nearHeadingMatches(extracted.author, authorities.map((row) => ({ id: row.id, heading: row.heading, headingNorm: row.heading_norm })))
        .map((match) => `Near match: ${match.heading}`)
        .join(" "),
    ].filter(Boolean).join(" ");
    return c.redirect(warning ? `/staff/records/${id}?warning=${encodeURIComponent(warning)}` : `/staff/records/${id}`);
  });

  app.post("/staff/records/:id/delete", async (c) => {
    const id = Number(c.req.param("id"));
    const items = await db.get<{ n: number }>("select count(*) as n from items where record_id = ?", [id]);
    if ((items?.n ?? 0) > 0) return c.html(<MessagePage title="Record" message="A record with copies cannot be deleted." staff />, 400);
    const existing = await db.get<{ marc: string }>("select marc from records where id = ?", [id]);
    await db.batch([
      revisionStatement("records", String(id), "delete", "staff edit", c.get("email"), now().toISOString(), existing?.marc ?? "", ""),
      { sql: "delete from holds where record_id = ?", params: [id] },
      { sql: "delete from record_authorities where record_id = ?", params: [id] },
      { sql: "insert into records_fts (records_fts, rowid) values ('delete', ?)", params: [id] },
      { sql: "delete from records where id = ?", params: [id] },
    ]);
    await options.bucket?.delete(coverRecordKey(id)).catch(() => undefined);
    return c.redirect("/staff");
  });

  app.post("/staff/items/:id/delete", async (c) => {
    const id = Number(c.req.param("id"));
    const open = await db.get<{ n: number }>("select count(*) as n from loans where item_id = ? and returned_at is null", [id]);
    if ((open?.n ?? 0) > 0) return c.html(<MessagePage title="Copy" message="A copy on loan cannot be deleted." staff />, 400);
    const item = await db.get<{ record_id: number; barcode: string }>("select record_id, barcode from items where id = ?", [id]);
    if (!item) return c.html(<ErrorPage title="Not found" message="Copy not found." staff action={{ href: "/staff", label: "Staff home" }} />, 404);
    await db.batch([
      revisionStatement("items", String(id), "delete", "staff edit", c.get("email"), now().toISOString(), item.barcode, ""),
      { sql: "delete from items where id = ?", params: [id] },
    ]);
    return c.redirect(`/staff/records/${item.record_id}`);
  });

  app.post("/staff/records/:id/cover", async (c) => {
    const id = Number(c.req.param("id"));
    const file = c.get("files").cover;
    const type = file?.type.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!file || !COVER_IMAGE_TYPES.has(type) || file.bytes.byteLength === 0 || file.bytes.byteLength > 1_000_000) {
      return c.html(<MessagePage title="Cover" message="Choose a JPEG, PNG, WebP, AVIF or GIF under 1 MB." staff />, 400);
    }
    if (!options.bucket) return c.html(<ErrorPage title="Cover" message="Cover storage is not configured." staff action={{ href: "/staff", label: "Staff home" }} />, 404);
    await options.bucket.put(coverRecordKey(id), file.bytes, { httpMetadata: { contentType: type } });
    const next = c.get("form").next === "/staff/covers" ? "/staff/covers" : `/staff/records/${id}`;
    return c.redirect(next);
  });

  app.get("/staff/covers/gb/:volumeId", async (c) => {
    const image = await fetchGoogleBooksCoverById(c.req.param("volumeId"), options.fetch);
    if (!image) return c.text("No cover.", 404);
    return new Response(image.bytes, {
      headers: { "content-type": image.contentType, "cache-control": "public, max-age=86400" },
    });
  });

  app.get("/staff/covers/ol/:coverId", async (c) => {
    const coverId = Number(c.req.param("coverId"));
    const image = await fetchOpenLibraryCoverById(coverId, options.fetch);
    if (!image) return c.text("No cover.", 404);
    return new Response(image.bytes, {
      headers: { "content-type": image.contentType, "cache-control": "public, max-age=86400" },
    });
  });

  app.get("/staff/records/:id/cover/suggest", async (c) => {
    const id = Number(c.req.param("id"));
    const record = await db.get<{ title: string; author: string }>("select title, author from records where id = ?", [id]);
    if (!record) {
      return c.html(<ErrorPage title="Cover" message="Record not found." staff action={{ href: "/staff/covers", label: "Needs a cover" }} />, 404);
    }
    const googleApiKey = (await setting(db, "google_books_api_key")) ?? undefined;
    const [openLibrary, google] = await Promise.all([
      suggestOpenLibraryCovers(record.title, record.author, options.fetch, 3),
      suggestGoogleBooksCovers(record.title, record.author, { googleApiKey, fetchImpl: options.fetch, limit: 3 }),
    ]);
    const suggestions = [
      ...google.map((row) => ({ ...row, source: "Google Books", src: `/staff/covers/gb/${encodeURIComponent(row.volumeId)}`, field: "googleId", value: row.volumeId })),
      ...openLibrary.map((row) => ({ ...row, source: "Open Library", src: `/staff/covers/ol/${row.coverId}`, field: "coverId", value: String(row.coverId) })),
    ];
    const next = c.req.query("next") === "covers" ? "/staff/covers" : `/staff/records/${id}`;
    return c.html(
      <Layout title="Find a cover" {...staffShell(c, "/staff/covers")}>
        <h1>Find a cover</h1>
        <p class="muted"><cite class="work">{displayTitle(record.title) || "Untitled"}</cite>{record.author ? <> · {record.author}</> : null}</p>
        {suggestions.length === 0 ? <p class="empty">No Google Books or Open Library covers matched.</p> : (
          <ul class="cover-suggestions">
            {suggestions.map((row) => (
              <li>
                <img class="cover-thumb" src={row.src} alt="" />
                <div>
                  <p>{row.title}{row.author ? <> · {row.author}</> : null}</p>
                  <p class="muted">{row.source}</p>
                  <form method="post" action={`/staff/records/${id}/cover/suggest`}>
                    {csrfField(c.get("csrf"))}
                    <input type="hidden" name={row.field} value={row.value} />
                    <input type="hidden" name="next" value={next} />
                    <button class="btn primary" type="submit">Use this</button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p><a href={next}>Back</a></p>
      </Layout>,
    );
  });

  app.post("/staff/records/:id/cover/suggest", async (c) => {
    const id = Number(c.req.param("id"));
    const pick = z.union([
      z.object({ googleId: z.string().regex(/^[A-Za-z0-9_-]{6,24}$/) }),
      z.object({ coverId: z.coerce.number().int().positive() }),
    ]).safeParse(c.get("form"));
    if (!pick.success) {
      return c.html(<MessagePage title="Cover" message="That suggested cover could not be fetched." staff />, 400);
    }
    if (!options.bucket) {
      return c.html(<ErrorPage title="Cover" message="Cover storage is not configured." staff action={{ href: "/staff", label: "Staff home" }} />, 404);
    }
    const image = "googleId" in pick.data
      ? await fetchGoogleBooksCoverById(pick.data.googleId, options.fetch)
      : await fetchOpenLibraryCoverById(pick.data.coverId, options.fetch);
    if (!image) {
      return c.html(<MessagePage title="Cover" message="That suggested cover could not be fetched." staff />, 400);
    }
    await options.bucket.put(coverRecordKey(id), image.bytes, { httpMetadata: { contentType: image.contentType } });
    const next = c.get("form").next === "/staff/covers" ? "/staff/covers" : `/staff/records/${id}`;
    return flashRedirect(c, next, "Cover saved.");
  });

  app.get("/staff/covers", async (c) => {
    const page = Math.max(1, Number(c.req.query("page") ?? "1") || 1);
    const pageSize = 25;
    const noIsbnTotal = await db.get<{ n: number }>(
      `select count(*) as n from records where isbns = '[]' or isbns = '' or isbns is null`,
    );
    const noIsbnRows = await db.all<{ id: number; title: string; author: string; pub_year: string }>(
      `select id, title, author, pub_year from records
       where isbns = '[]' or isbns = '' or isbns is null
       order by id desc limit ? offset ?`,
      [pageSize, (page - 1) * pageSize],
    );
    const candidates: { id: number; title: string; author: string; pub_year: string }[] = [];
    if (options.bucket) {
      for (const row of noIsbnRows) {
        const existing = await options.bucket.get(coverRecordKey(row.id));
        if (!existing) candidates.push(row);
      }
    } else {
      candidates.push(...noIsbnRows);
    }
    return c.html(
      <Layout title="Needs a cover" {...staffShell(c, "/staff/covers")} flash={takeFlash(c)}>
        <h1>Needs a cover</h1>
        <p class="muted">{noIsbnTotal?.n ?? 0} records with no ISBN · showing those without a staff cover</p>
        {candidates.length === 0 ? <p class="empty">No covers needed on this page.</p> : (
          <ul class="cover-worklist hits">
            {candidates.map((row) => (
              <li class="with-cover">
                <span class="cover-thumb placeholder" aria-hidden="true" />
                <div>
                  <a class="title" href={`/staff/records/${row.id}`}>{displayTitle(row.title) || "Untitled"}</a>
                  <p class="muted">{row.author}{row.pub_year ? ` · ${row.pub_year}` : ""}</p>
                  <form class="record-cover-pick" method="post" action={`/staff/records/${row.id}/cover`} enctype="multipart/form-data">
                    {csrfField(c.get("csrf"))}
                    <input type="hidden" name="next" value="/staff/covers" />
                    <label class="field">Upload
                      <input type="file" name="cover" accept={COVER_ACCEPT} data-cover-auto />
                    </label>
                  </form>
                  <p><a href={`/staff/records/${row.id}/cover/suggest?next=covers`}>Find a cover</a></p>
                </div>
              </li>
            ))}
          </ul>
        )}
        {page > 1 ? <p><a href={`/staff/covers?page=${page - 1}`}>Previous</a></p> : null}
        {(noIsbnTotal?.n ?? 0) > page * pageSize ? <p><a href={`/staff/covers?page=${page + 1}`}>Next</a></p> : null}
      </Layout>,
    );
  });

  app.get("/covers/record/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const record = await db.get<{ title: string; author: string; isbns: string }>("select title, author, isbns from records where id = ?", [id]);
    if (!record) return c.text("Record not found.", 404);
    // UX-12: no generated text covers — fall through to the HTML receipt fallback.
    if (!options.bucket) return c.text("No cover.", 404);
    const uploaded = await options.bucket.get(coverRecordKey(id));
    if (uploaded) return imageResponse(uploaded);
    const isbns = JSON.parse(record.isbns) as string[];
    for (const isbn of isbns) {
      const cached = await options.bucket.get(coverIsbnKey(isbn));
      if (cached) return imageResponse(cached);
    }
    if (c.req.query("fetch") === "1") {
      const googleApiKey = (await setting(db, "google_books_api_key")) ?? undefined;
      const fetched = await fetchCoverForRecord({
        isbns,
        title: record.title,
        author: record.author,
        googleApiKey,
        fetchImpl: options.fetch,
      });
      if (fetched) {
        if (fetched.via === "isbn" && fetched.isbn) {
          await options.bucket.put(coverIsbnKey(fetched.isbn), fetched.cover.bytes, {
            httpMetadata: { contentType: fetched.cover.contentType },
          });
        } else {
          await options.bucket.put(coverRecordKey(id), fetched.cover.bytes, {
            httpMetadata: { contentType: fetched.cover.contentType },
          });
        }
        return new Response(fetched.cover.bytes, {
          headers: { "content-type": fetched.cover.contentType, "cache-control": "public, max-age=86400" },
        });
      }
    }
    return c.text("No cover.", 404);
  });

  app.get("/staff/authorities", async (c) => {
    const q = (c.req.query("q") ?? "").trim();
    const rows = await db.all<{ id: number; heading: string; type: string; n: number }>(
      q
        ? `select a.id, a.heading, a.type, count(r.record_id) as n
           from authorities a left join record_authorities r on r.authority_id = a.id
           where a.heading like ? and a.type in ('personal', 'corporate')
           group by a.id order by a.heading limit 200`
        : `select a.id, a.heading, a.type, count(r.record_id) as n
           from authorities a left join record_authorities r on r.authority_id = a.id
           where a.type in ('personal', 'corporate')
           group by a.id order by n desc, a.heading limit 200`,
      q ? [`%${q}%`] : [],
    );
    const exactDupes = nearDuplicateGroups(rows);
    const clusters = authorClusterGroups(rows);
    const authorRows = await db.all<{ author: string }>("select distinct author from records where trim(author) != '' order by author limit 2000");
    const stringClusters = authorStringClusters(authorRows.map((row) => row.author));
    const byId = new Map(rows.map((row) => [row.id, row]));
    return c.html(
      <Layout title="Authorities" {...staffShell(c, "/staff/authorities")}>
        <h1>Authorities</h1>
        <p class="muted">Merge near-duplicate names so the catalogue facet shows one heading. Subjects stay on Topics.</p>
        <p><a href="/staff/cleanup">Catalogue clean-up</a> · <a href="/staff/authorities/import">Import a heading</a></p>
        <form class="search" action="/staff/authorities" method="get" role="search">
          <label class="visually-hidden" for="auth-q">Find a heading</label>
          <input id="auth-q" type="search" name="q" value={q} placeholder="Search headings" />
          <button class="btn secondary" type="submit">Search</button>
        </form>
        <form class="stack" method="post" action="/staff/authorities/merge">
          {csrfField(c.get("csrf"))}
          <p class="label">Merge two headings</p>
          <label class="field">Keep (winner id)
            <input class="short" name="winner" type="number" required />
          </label>
          <label class="field">Merge away (loser id)
            <input class="short" name="loser" type="number" required />
          </label>
          <button class="btn primary" type="submit">Merge</button>
        </form>
        {clusters.length > 0 ? (
          <>
            <p class="label">Near duplicates</p>
            <ul class="squares">
              {clusters.map((group) => (
                <li>
                  <span class="muted">{group.key}</span>
                  <ul>
                    {group.ids.map((id, index) => {
                      const row = byId.get(id);
                      return (
                        <li>
                          #{id} {row?.heading ?? group.headings[index]} ({row?.n ?? 0})
                        </li>
                      );
                    })}
                  </ul>
                  {group.ids.length >= 2 ? (
                    <form class="inline-form" method="post" action="/staff/authorities/merge">
                      {csrfField(c.get("csrf"))}
                      <input type="hidden" name="winner" value={String(group.ids[0])} />
                      <input type="hidden" name="loser" value={String(group.ids[1])} />
                      <button class="btn secondary" type="submit">
                        Merge into #{group.ids[0]}
                      </button>
                    </form>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {exactDupes.length > 0 ? (
          <p class="muted">Exact normalised matches: {exactDupes.map((group) => group.headingNorm).join(", ")}</p>
        ) : null}
        {stringClusters.length > 0 ? (
          <>
            <p class="label">Author strings on records</p>
            <ul class="squares">
              {stringClusters.slice(0, 20).map((group) => (
                <li>
                  <span class="muted">{group.key}</span>
                  {group.values.map((value) => (
                    <div>{value}</div>
                  ))}
                  <form class="stack" method="post" action="/staff/authorities/harmonise-author">
                    {csrfField(c.get("csrf"))}
                    <input type="hidden" name="from" value={group.values[1]!} />
                    <label class="field">Rewrite to
                      <select class="medium" name="to">
                        {group.values.map((value) => (
                          <option value={value}>{value}</option>
                        ))}
                      </select>
                    </label>
                    <button class="btn secondary" type="submit">Rewrite second form</button>
                  </form>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <form class="stack" method="post" action="/staff/authorities">
          {csrfField(c.get("csrf"))}
          <p class="label">Add</p>
          <label class="field">Heading <span class="required-note">Required</span>
            <input class="medium" name="heading" required />
          </label>
          <label class="field">Type
            <select class="medium" name="type">
              <option value="personal">Personal name</option>
              <option value="corporate">Corporate name</option>
              <option value="subject">Subject</option>
            </select>
          </label>
          <button class="btn primary" type="submit">Add</button>
        </form>
        {rows.length === 0 ? <p class="empty">No name authorities yet.</p> : (
          <ul class="squares">
            {rows.map((row) => (
              <li>
                <span class="call">#{row.id}</span> {row.heading}{" "}
                <span class="muted">{row.type} · {row.n}</span>
              </li>
            ))}
          </ul>
        )}
      </Layout>,
    );
  });

  app.post("/staff/authorities/harmonise-author", async (c) => {
    const from = z.string().min(1).max(500).parse(c.get("form").from);
    const to = z.string().min(1).max(500).parse(c.get("form").to);
    if (from === to) return c.redirect("/staff/authorities");
    const rows = await db.all<{ id: number; marc: string }>("select id, marc from records where author = ?", [from]);
    for (const row of rows) {
      const marc = JSON.parse(row.marc) as MarcRecord;
      const fields = marc.fields.map((field) => {
        const tag = Object.keys(field)[0] ?? "";
        if (tag !== "100" && tag !== "700") return field;
        const data = field[tag] as { ind1: string; ind2: string; subfields: Record<string, string>[] };
        const subfields = data.subfields.map((sub) => ("a" in sub && sub.a === from ? { a: to } : sub));
        return { [tag]: { ...data, subfields } };
      });
      await updateRecord(db, row.id, { ...marc, fields }, { now: now().toISOString(), actor: c.get("email"), source: "authority relink" });
    }
    const next = c.get("form").next;
    const dest = next === "/staff/cleanup" || next === "/staff/authorities" ? next : "/staff/authorities";
    return flashRedirect(c, dest, `Rewrote ${rows.length} records to ${to}.`);
  });

  app.post("/staff/authorities", async (c) => {
    const heading = z.string().min(1).max(500).parse(c.get("form").heading);
    const type = z.enum(["personal", "corporate", "subject"]).parse(c.get("form").type);
    const tag = type === "subject" ? "650" : type === "corporate" ? "110" : "100";
    const marc = { leader: "00000nz  a2200000n  4500", fields: [{ [tag]: { ind1: " ", ind2: " ", subfields: [{ a: heading }] } }] };
    await db.run(
      "insert into authorities (type, heading, heading_norm, marc) values (?, ?, ?, ?)",
      [type, heading, normaliseHeading(heading), JSON.stringify(marc)],
    );
    return c.redirect("/staff/authorities");
  });

  app.get("/staff/cleanup", async (c) => {
    const rows = await db.all<{ id: number; title: string; marc: string }>(
      "select id, title, marc from records where title != '' order by id desc limit 400",
    );
    const queue = rows.flatMap((row) => {
      try {
        const marc = JSON.parse(row.marc) as MarcRecord;
        if (!titleNeedsCleanup(marc)) return [];
        const proposal = proposeTitleCleanup(marc);
        if (!proposal) return [];
        return [{ id: row.id, current: proposal.current, proposed: proposal.proposed, applyTitle: proposal.applyTitle }];
      } catch {
        return [];
      }
    }).slice(0, 40);
    const authorityRows = await db.all<{ id: number; heading: string; type: string; n: number }>(
      `select a.id, a.heading, a.type, count(r.record_id) as n
       from authorities a left join record_authorities r on r.authority_id = a.id
       where a.type in ('personal', 'corporate')
       group by a.id order by n desc, a.heading limit 400`,
    );
    const clusters = authorClusterGroups(authorityRows);
    const byId = new Map(authorityRows.map((row) => [row.id, row]));
    const authorRows = await db.all<{ author: string }>("select distinct author from records where trim(author) != '' order by author limit 2000");
    const stringClusters = authorStringClusters(authorRows.map((row) => row.author)).slice(0, 20);
    return c.html(
      <Layout title="Catalogue clean-up" {...staffShell(c, "/staff/cleanup")} flash={takeFlash(c)}>
        <h1>Catalogue clean-up</h1>
        <p class="muted">
          Confirm each suggestion. Full heading import and browse stay on{" "}
          <a href="/staff/authorities">Authorities</a>.
        </p>

        <p class="label">Titles</p>
        <p class="muted">Duplicated subtitles and stray punctuation. Catalogue case stays; nothing changes until you apply it.</p>
        {queue.length === 0 ? <p class="empty">No title issues found in the latest scan.</p> : (
          <ul class="cleanup-queue hits">
            {queue.map((row) => (
              <li>
                <div>
                  <a href={`/staff/records/${row.id}`}><cite class="work">{row.current}</cite></a>
                  <p class="muted">Will become: <mark class="cleanup-diff">{row.proposed}</mark></p>
                  <form class="stack" method="post" action={`/staff/cleanup/titles/${row.id}`}>
                    {csrfField(c.get("csrf"))}
                    <input type="hidden" name="title" value={row.applyTitle} />
                    <button class="btn primary" type="submit">Apply</button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        )}

        <p class="label">Authors</p>
        <p class="muted">Near-duplicate names and mismatched author strings. Merge only after you check the winner.</p>
        {clusters.length === 0 && stringClusters.length === 0 ? (
          <p class="empty">No author merges suggested right now.</p>
        ) : null}
        {clusters.length > 0 ? (
          <ul class="cleanup-queue hits">
            {clusters.map((group) => (
              <li>
                <div>
                  <p class="muted">{group.key}</p>
                  <ul class="squares">
                    {group.ids.map((id, index) => {
                      const row = byId.get(id);
                      return (
                        <li>
                          #{id} {row?.heading ?? group.headings[index]} ({row?.n ?? 0})
                        </li>
                      );
                    })}
                  </ul>
                  {group.ids.length >= 2 ? (
                    <form class="stack" method="post" action="/staff/authorities/merge">
                      {csrfField(c.get("csrf"))}
                      <input type="hidden" name="next" value="/staff/cleanup" />
                      <input type="hidden" name="winner" value={String(group.ids[0])} />
                      <input type="hidden" name="loser" value={String(group.ids[1])} />
                      <button class="btn secondary" type="submit">
                        Merge into #{group.ids[0]}
                      </button>
                    </form>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        {stringClusters.length > 0 ? (
          <ul class="cleanup-queue hits">
            {stringClusters.map((group) => (
              <li>
                <div>
                  <p class="muted">Record author strings · {group.key}</p>
                  {group.values.map((value) => (
                    <div>{value}</div>
                  ))}
                  <form class="stack" method="post" action="/staff/authorities/harmonise-author">
                    {csrfField(c.get("csrf"))}
                    <input type="hidden" name="next" value="/staff/cleanup" />
                    <input type="hidden" name="from" value={group.values[1]!} />
                    <label class="field">Rewrite to
                      <select class="medium" name="to">
                        {group.values.map((value) => (
                          <option value={value}>{value}</option>
                        ))}
                      </select>
                    </label>
                    <button class="btn secondary" type="submit">Rewrite</button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </Layout>,
    );
  });

  app.post("/staff/cleanup/titles/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const title = z.string().min(1).max(500).parse(c.get("form").title);
    const row = await db.get<{ marc: string }>("select marc from records where id = ?", [id]);
    if (!row) {
      return c.html(
        <ErrorPage title="Clean-up" message="Record not found." staff action={{ href: "/staff/cleanup", label: "Clean-up" }} />,
        404,
      );
    }
    const marc = JSON.parse(row.marc) as MarcRecord;
    await updateRecord(db, id, replaceTitle245(marc, title), {
      now: now().toISOString(),
      actor: c.get("email"),
      source: "staff edit",
    });
    return flashRedirect(c, "/staff/cleanup", "Title updated.");
  });

  app.get("/staff/reports/loans", async (c) => {
    const rows = await db.all<{ barcode: string; due_at: string; card_number: string }>(
      `select i.barcode, l.due_at, p.card_number
       from loans l join items i on i.id = l.item_id join patrons p on p.id = l.patron_id
       where l.returned_at is null order by l.due_at`,
    );
    if (c.req.query("format") === "csv") {
      const csv = ["barcode,due_at,card_number", ...rows.map((row) => `${row.barcode},${row.due_at},${row.card_number}`)].join("\n");
      return c.text(csv, 200, { "content-type": "text/csv; charset=utf-8" });
    }
    return c.html(
      <Layout title="Current loans" {...staffShell(c)}>
        <h1>Current loans</h1>
        <p><a href="/staff/reports/loans?format=csv">Download CSV</a></p>
        <ul>{rows.map((row) => <li class="call">{row.barcode} due {row.due_at.slice(0, 10)}</li>)}</ul>
      </Layout>,
    );
  });

  app.get("/staff/items/away", async (c) => {
    const rows = await db.all<{ id: number; barcode: string; home_branch: string; current_branch: string }>(
      "select id, barcode, home_branch, current_branch from items where home_branch != current_branch order by barcode",
    );
    return c.html(
      <Layout title="Away from home" {...staffShell(c)}>
        <h1>Items away from home</h1>
        <ul>
          {rows.map((row) => (
            <li>
              <span class="call">{row.barcode}</span> {row.current_branch} (home {row.home_branch})
              <form method="post" action={`/staff/items/${row.id}/home`}>
                {csrfField(c.get("csrf"))}
                <button type="submit">Mark moved home</button>
              </form>
            </li>
          ))}
        </ul>
      </Layout>,
    );
  });

  app.post("/staff/items/:id/home", async (c) => {
    await db.run("update items set current_branch = home_branch where id = ?", [Number(c.req.param("id"))]);
    return c.redirect("/staff/items/away");
  });

  app.get("/app-qr.svg", async (c) => {
    const target = new URL("/app", c.req.url).toString();
    const svg = bwipjs.toSVG({
      bcid: "qrcode",
      text: target,
      scale: 3,
      includetext: false,
      backgroundcolor: "FFFFFF",
      barcolor: "1A1A18",
    });
    return c.body(svg, 200, {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "public, max-age=3600",
    });
  });

  app.get("/manifest.webmanifest", async (c) => {
    const library = await identity(db);
    const origin = new URL(c.req.url).origin;
    return c.json({
      id: "/",
      name: library.name,
      short_name: library.shortName,
      start_url: "/app",
      display: "standalone",
      background_color: "#F6F5F1",
      theme_color: themeAccent(libraryTheme()),
      icons: [
        { src: `${origin}/icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
        { src: `${origin}/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
        { src: `${origin}/icon-maskable-512.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    });
  });

  app.get(SITE_SOCIAL_IMAGE_PATH, async (c) => {
    const stored = options.bucket ? await options.bucket.get(SITE_SOCIAL_IMAGE_KEY) : null;
    if (!stored) return c.redirect(DEFAULT_SOCIAL_IMAGE.path, 302);
    const response = await imageResponse(stored);
    // Short cache so a replaced image shows up in new previews within the hour.
    if (response.ok) response.headers.set("cache-control", "public, max-age=3600");
    return response;
  });

  app.post("/staff/settings/social-image", async (c) => {
    if (!options.bucket) {
      return c.html(<ErrorPage title="Link preview image" message="Image storage is not configured." staff action={{ href: "/staff/settings", label: "Settings" }} />, 404);
    }
    if (c.get("form").remove === "1") {
      await options.bucket.delete(SITE_SOCIAL_IMAGE_KEY);
      return flashRedirect(c, "/staff/settings", "Link preview image removed. Previews use the default image.");
    }
    const file = c.get("files").image;
    const type = file?.type.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!file || !SOCIAL_IMAGE_TYPES.has(type) || file.bytes.byteLength === 0 || file.bytes.byteLength > 5_000_000) {
      return c.html(<MessagePage title="Link preview image" message="Choose a JPEG or PNG under 5 MB." staff />, 400);
    }
    await options.bucket.put(SITE_SOCIAL_IMAGE_KEY, file.bytes, { httpMetadata: { contentType: type } });
    return flashRedirect(c, "/staff/settings", "Link preview image saved.");
  });

  app.get("/favicon.svg", async (c) => {
    const library = await identity(db);
    const initials = library.shortName
      .split(/\s+/)
      .map((part) => part[0] ?? "")
      .join("")
      .slice(0, 2)
      .toUpperCase() || "L";
    const look = libraryTheme();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img"><rect width="64" height="64" fill="${themeAccent(look)}"/><text x="32" y="40" text-anchor="middle" font-family="system-ui,sans-serif" font-size="28" font-weight="700" fill="${themeOnAccent(look)}">${initials}</text></svg>`;
    return c.body(svg, 200, {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "public, max-age=86400",
    });
  });

  app.get("/privacy", async (c) => {
    const yearsRaw = await setting(db, "retention_years");
    const years = yearsRaw == null || yearsRaw.trim() === "" ? null : Number(yearsRaw);
    return c.html(
      <PrivacyPage
        contactEmail={(await setting(db, "contact_email")) ?? ""}
        address={(await setting(db, "library_address")) ?? ""}
        retentionYears={years != null && Number.isFinite(years) && years > 0 ? years : null}
      />,
    );
  });

  app.get("/robots.txt", (c) => {
    const url = new URL(c.req.url);
    if (!isPublicHost(url.hostname)) {
      return c.text("User-agent: *\nDisallow: /\n", 200, { "content-type": "text/plain; charset=utf-8" });
    }
    const body = [
      "User-agent: *",
      "Allow: /$",
      "Allow: /records/",
      "Allow: /privacy",
      "Allow: /browse/",
      // Search and filter URLs form an endless link graph; records are listed in the sitemap instead.
      "Disallow: /*?",
      "Disallow: /records/*/shelf",
      "Disallow: /search",
      "Disallow: /staff",
      "Disallow: /account",
      "Disallow: /auth",
      "Disallow: /kiosk",
      "Disallow: /app",
      "Disallow: /register",
      `Sitemap: ${url.origin}/sitemap.xml`,
      "",
    ].join("\n");
    return c.text(body, 200, { "content-type": "text/plain; charset=utf-8" });
  });

  app.get("/sitemap.xml", async (c) => {
    const origin = new URL(c.req.url).origin;
    const rows = await db.all<{ id: number; updated_at: string; created_at: string }>(
      "select id, updated_at, created_at from records order by id limit 50000",
    );
    const urls = [
      `<url><loc>${origin}/</loc></url>`,
      ...rows.map((row) => {
        const lastmod = (row.updated_at || row.created_at || "").slice(0, 10);
        return `<url><loc>${origin}/records/${row.id}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`;
      }),
    ];
    return c.body(
      `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join("")}</urlset>`,
      200,
      { "content-type": "application/xml; charset=utf-8" },
    );
  });

  app.get("/register", async (c) => {
    if (c.get("patronId") != null) return c.redirect("/account");
    // ACCT-3: the details form opens only once the address is confirmed, by Google or by an emailed link.
    if (!c.get("email")) {
      return c.html(
        <RegisterStartPage
          csrf={c.get("csrf")}
          googleConfigured={Boolean(options.googleClientId)}
          mailConfigured={Boolean(options.mail) || isLocalRequest(c)}
        />,
      );
    }
    const categories = await patronCategories(db);
    return c.html(
      <RegisterPage
        csrf={c.get("csrf")}
        email={c.get("email")}
        surname={c.req.query("family") ?? ""}
        firstName={c.req.query("given") ?? ""}
        categories={categories}
      />,
    );
  });

  app.post("/register/email", async (c) => {
    if (c.get("patronId") != null) return c.redirect("/account");
    const parsed = z.string().trim().email().max(254).safeParse(c.get("form").email);
    if (!parsed.success) {
      return c.html(<ErrorPage title="Register" message="That doesn't look like an email address." action={{ href: "/register", label: "Try again" }} />, 400);
    }
    return sendSignInLink(c, parsed.data.toLowerCase(), { registering: true });
  });

  app.post("/register", async (c) => {
    if (c.get("patronId") != null) return c.redirect("/account");
    // Only a confirmed address can register: anyone can type someone else's.
    const email = c.get("email");
    if (!email) return c.redirect("/register");
    const form = c.get("form");
    if (form.agree !== "1") return c.html(<MessagePage title="Register" message="Please agree to the library terms." />, 400);
    if (z.string().email().parse(form.email).toLowerCase() !== email) return c.html(<ErrorPage title="Register" message="That form was not valid." action={{ href: "/register", label: "Back" }} />, 400);
    const taken = await db.get<{ n: number }>("select count(*) as n from patrons where lower(email) = ? and anonymised_at is null", [email]);
    if ((taken?.n ?? 0) > 0) return c.html(<MessagePage title="Register" message="The library already has a borrower with that email address. Please ask at the desk." />, 409);
    const surname = z.string().min(1).max(200).parse(form.surname);
    const firstName = z.string().max(200).parse(form.first_name ?? "");
    const phone = z.string().min(1).max(40).parse(form.phone);
    const category = z.string().min(1).max(20).parse(form.category);
    const known = await db.get<{ code: string }>("select code from lookups where kind = 'patron_category' and code = ?", [category]);
    if (!known) return c.html(<ErrorPage title="Register" message="That category is not available." action={{ href: "/register", label: "Back" }} />, 400);
    const domains = ((await setting(db, "auto_approve_domains")) ?? "").split(",").filter(Boolean);
    const status = registrationIsApproved(email, domains) ? "active" : "pending";
    const cards = await db.all<{ card_number: string }>("select card_number from patrons");
    const prefix = (await setting(db, "card_prefix")) ?? "C";
    const card = nextCardNumber(cards.map((row) => row.card_number), prefix);
    const result = await db.run(
      `insert into patrons (card_number, surname, first_name, category, email, phone, status)
       values (?, ?, ?, ?, ?, ?, ?)`,
      [card, surname, firstName, category, email, phone, status],
    );
    const hours = 24 * 30;
    const expires = new Date(now().getTime() + hours * 60 * 60 * 1000);
    await c.get("rotateSession")();
    await db.run(
      "update sessions set email = ?, patron_id = ?, expires_at = ? where id_hash = ?",
      [email, result.lastId, expires.toISOString(), c.get("sessionHash")],
    );
    const message = status === "active"
      ? "You can borrow."
      : "Thanks. Staff will approve your registration, usually within a working day. We’ll email you.";
    return c.html(
      <MessagePage
        title="Register"
        message={message}
        action={{ href: status === "active" ? "/account" : "/", label: status === "active" ? "My account" : "Back to the catalogue" }}
      />,
    );
  });

  app.post("/auth/sign-out", async (c) => {
    const email = c.get("email");
    if (email) await db.run("delete from sessions where email = ?", [email]);
    await db.run("delete from sessions where id_hash = ?", [c.get("sessionHash")]);
    setCookie(c, COOKIE, "", { httpOnly: true, sameSite: "Lax", path: "/", maxAge: 0, secure: options.secureCookies ?? false });
    return c.redirect("/");
  });

  app.post("/account", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.redirect("/auth");
    const preferred = z.string().max(200).parse(c.get("form").preferred_name ?? "");
    const phone = z.string().max(40).parse(c.get("form").phone ?? "");
    await db.run("update patrons set preferred_name = ?, phone = ? where id = ? and anonymised_at is null", [preferred, phone, patronId]);
    return c.redirect("/account");
  });

  app.post("/account/holds/:id/cancel", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.redirect("/auth");
    await cancelHold(db, { holdId: Number(c.req.param("id")), patronId, actor: c.get("email"), now: now() });
    return c.redirect("/account");
  });

  app.post("/staff/patrons/:id/approve", async (c) => {
    await db.run("update patrons set status = 'active' where id = ? and status = 'pending'", [Number(c.req.param("id"))]);
    return c.redirect(`/staff/patrons/${c.req.param("id")}`);
  });

  app.post("/staff/patrons/:id/unlink", async (c) => {
    await db.run("delete from patron_identities where patron_id = ? and provider = 'google'", [Number(c.req.param("id"))]);
    return c.redirect(`/staff/patrons/${c.req.param("id")}`);
  });

  app.post("/staff/retention", async (c) => {
    const yearsRaw = await setting(db, "retention_years");
    const years = yearsRaw == null || yearsRaw === "" ? null : Number(yearsRaw);
    const loans = await db.all<{ id: number; returned_at: string | null }>(
      "select id, returned_at from loans where patron_id is not null and returned_at is not null limit 200",
    );
    const ids = loanIdsToAnonymise(loans.map((loan) => ({ id: loan.id, returnedAt: loan.returned_at })), now(), years);
    if (ids.length > 0) {
      await db.batch(ids.map((id) => ({ sql: "update loans set patron_id = null where id = ?", params: [id] })));
    }
    return flashRedirect(c, "/staff", years == null ? "Borrowing history is kept." : `Cleared ${ids.length} old loans.`);
  });

  app.get("/staff/calendar", async (c) => {
    const days = await db.all<{ date: string; reason: string }>("select date, reason from closed_days order by date");
    return c.html(
      <Layout title="Closed days" {...staffShell(c)}>
        <h1>Closed days</h1>
        <form class="stack" method="post" action="/staff/calendar">
          {csrfField(c.get("csrf"))}
          <label class="field">Date <span class="required-note">Required</span>
            <input class="short" type="date" name="date" required />
          </label>
          <label class="field">Reason
            <input class="medium" name="reason" />
          </label>
          <button class="btn primary" type="submit">Add</button>
        </form>
        {days.length === 0 ? <p class="empty">No closed days.</p> : <ul class="squares">{days.map((day) => <li>{day.date} {day.reason}</li>)}</ul>}
      </Layout>,
    );
  });

  app.post("/staff/calendar", async (c) => {
    const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(c.get("form").date);
    const reason = z.string().max(200).parse(c.get("form").reason ?? "");
    await db.run("insert into closed_days (date, reason) values (?, ?) on conflict(date) do update set reason = excluded.reason", [date, reason]);
    return c.redirect("/staff/calendar");
  });

  app.get("/staff/rules", async (c) => {
    const rules = await db.all<{ id: number; patron_category: string; item_type: string; loan_days: number; renewals: number; max_loans: number | null }>(
      "select id, patron_category, item_type, loan_days, renewals, max_loans from loan_rules order by id",
    );
    return c.html(
      <Layout title="Loan rules" {...staffShell(c, "/staff/rules")}>
        <h1>Loan rules</h1>
        {rules.length === 0 ? <p class="empty">No loan rules yet.</p> : (
          <table class="loan-rules">
            <thead>
              <tr><th>Borrower category</th><th>Item type</th><th>Loan days</th><th>Renewals</th><th>Max loans</th><th></th></tr>
            </thead>
            <tbody>
              {rules.map((rule) => (
                <tr>
                  <td>{rule.patron_category === "*" ? "Any" : rule.patron_category}</td>
                  <td>{rule.item_type === "*" ? "Any" : rule.item_type}</td>
                  <td colspan={4}>
                    <form class="loan-rule-form" method="post" action={`/staff/rules/${rule.id}`}>
                      {csrfField(c.get("csrf"))}
                      <label class="field">
                        <span class="visually-hidden">Loan days</span>
                        <input class="short" name="loan_days" value={String(rule.loan_days)} aria-label="Loan days" style="width:6rem" />
                      </label>
                      <label class="field">
                        <span class="visually-hidden">Renewals</span>
                        <input class="short" name="renewals" value={String(rule.renewals)} aria-label="Renewals" style="width:6rem" />
                      </label>
                      <label class="field">
                        <span class="visually-hidden">Max loans</span>
                        <input class="short" name="max_loans" value={rule.max_loans == null ? "" : String(rule.max_loans)} aria-label="Max loans" style="width:6rem" />
                      </label>
                      <button class="btn secondary" type="submit">Save</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p><a class="btn secondary" href="/staff/rules?add=1">Add a rule</a></p>
      </Layout>,
    );
  });

  app.post("/staff/rules/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const form = c.get("form");
    const existing = await db.get<{ loan_days: number; renewals: number; max_loans: number | null }>(
      "select loan_days, renewals, max_loans from loan_rules where id = ?",
      [id],
    );
    const days = form.loan_days != null && form.loan_days !== ""
      ? z.coerce.number().int().min(0).max(365).parse(form.loan_days)
      : existing?.loan_days ?? 0;
    const renewals = form.renewals != null && form.renewals !== ""
      ? z.coerce.number().int().min(0).max(20).parse(form.renewals)
      : existing?.renewals ?? 0;
    const maxRaw = form.max_loans;
    const maxLoans = maxRaw === undefined
      ? existing?.max_loans ?? null
      : maxRaw.trim() === ""
        ? null
        : z.coerce.number().int().min(0).max(200).parse(maxRaw);
    await db.run(
      "update loan_rules set loan_days = ?, renewals = ?, max_loans = ? where id = ?",
      [days, renewals, maxLoans, id],
    );
    return flashRedirect(c, "/staff/rules", `Saved · loan days ${days}, renewals ${renewals}`);
  });

  app.get("/staff/branches", async (c) => {
    const branches = await db.all<{ code: string; name: string; address: string }>("select code, name, address from branches order by code");
    return c.html(
      <Layout title="Branches" {...staffShell(c)}>
        <h1>Branches</h1>
        <form class="stack" method="post" action="/staff/branches">
          {csrfField(c.get("csrf"))}
          <label class="field">Code <span class="required-note">Required</span>
            <input class="short" name="code" required maxlength={20} />
          </label>
          <label class="field">Name <span class="required-note">Required</span>
            <input class="medium" name="name" required />
          </label>
          <label class="field">Address
            <input class="medium" name="address" />
          </label>
          <button class="btn primary" type="submit">Add</button>
        </form>
        {branches.length === 0 ? <p class="empty">No branches yet.</p> : (
          <ul class="squares">{branches.map((branch) => <li><span class="call">{branch.code}</span> {branch.name}</li>)}</ul>
        )}
      </Layout>,
    );
  });

  app.post("/staff/branches", async (c) => {
    const code = z.string().min(1).max(20).parse(c.get("form").code);
    const name = z.string().min(1).max(200).parse(c.get("form").name);
    const address = z.string().max(500).parse(c.get("form").address ?? "");
    await db.run(
      "insert into branches (code, name, address) values (?, ?, ?) on conflict(code) do update set name = excluded.name, address = excluded.address",
      [code, name, address],
    );
    return c.redirect("/staff/branches");
  });

  app.get("/staff/audit", async (c) => {
    const actor = c.req.query("actor") ?? "";
    const action = c.req.query("action") ?? "";
    const from = c.req.query("from") ?? "";
    const where = ["1 = 1"];
    const params: string[] = [];
    if (actor) {
      where.push("actor_id = ?");
      params.push(actor);
    }
    if (action) {
      where.push("action = ?");
      params.push(action);
    }
    if (from) {
      where.push("at >= ?");
      params.push(from);
    }
    const rows = await db.all<{ at: string; actor_type: string; action: string; actor_id: string }>(
      `select at, actor_type, action, actor_id from audit_log where ${where.join(" and ")} order by id desc limit 50`,
      params,
    );
    return c.html(
      <Layout title="Audit log" {...staffShell(c)}>
        <h1>Audit log</h1>
        <ul>{rows.map((row) => <li>{row.at.slice(0, 16)} {row.actor_type} {row.action} {row.actor_id}</li>)}</ul>
      </Layout>,
    );
  });

  app.get("/staff/reports/overdues", async (c) => {
    const branch = c.req.query("branch") ?? "";
    const at = now();
    const loans = await staffOverdues(db, at, branch ? { branch } : undefined);
    if (c.req.query("format") === "csv") {
      return c.text(overduesToCsv(loans, at), 200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="overdues-${at.toISOString().slice(0, 10)}.csv"`,
      });
    }
    const library = await identity(db);
    return c.html(
      <StaffOverduesPage
        data={organizeOverdues(loans, at)}
        branches={await branchOptions(db)}
        selectedBranch={branch}
        timeZone={library.zone}
        now={at}
        shell={staffShell(c, "/staff/reports/overdues")}
      />,
    );
  });

  app.get("/staff/holds", (c) => c.redirect("/staff/reports/holds", 302));

  app.get("/staff/reports/holds", async (c) => {
    const branch = c.req.query("branch") ?? "";
    const holds = await staffHoldsReport(db, branch ? { branch } : undefined);
    if (c.req.query("format") === "csv") {
      return c.text(holdsToCsv(holds), 200, {
        "content-type": "text/csv; charset=utf-8",
      });
    }
    const branches = await branchOptions(db);
    const library = await identity(db);
    const shell = staffShell(c, "/staff/reports/holds");
    const data = organizeStaffHolds(holds);
    const sentRows = await db.all<{ patron_id: number; at: string }>(
      "select patron_id, max(sent_at) as at from notices where kind = 'hold_ready' and status = 'sent' group by patron_id",
    );
    const emailed = Object.fromEntries(sentRows.map((row) => [row.patron_id, row.at]));
    return c.html(
      <StaffHoldsReportPage
        data={data}
        emailed={emailed}
        branches={branches}
        selectedBranch={branch}
        timeZone={library.zone}
        now={now()}
        csrf={c.get("csrf")}
        path={shell.path}
        staffEmail={shell.staffEmail}
        isAdmin={shell.isAdmin}
        flash={shell.flash}
      />,
    );
  });

  app.post("/staff/holds/:id/cancel", async (c) => {
    const id = Number(c.req.param("id"));
    const ok = await staffCancelHold(db, {
      holdId: id,
      actor: c.get("email"),
      now: now(),
    });
    if (!ok) {
      return c.html(<MessagePage title="Hold" message="Hold could not be cancelled or was not found." staff />, 404);
    }
    return flashRedirect(c, "/staff/reports/holds", "Hold cancelled.");
  });

  /**
   * NOTE-6 / NOTE-7: one "ready to pick up" email per borrower, listing every hold waiting for them,
   * and whether it may go out. Used by the preview and the send.
   */
  async function holdEmailDraft(patronId: number) {
    const patron = await db.get<{ id: number; first_name: string; preferred_name: string; surname: string; email: string; notices_enabled: number }>(
      "select id, first_name, preferred_name, surname, email, notices_enabled from patrons where id = ?",
      [patronId],
    );
    if (!patron) return null;
    const holds = await db.all<{ id: number; pickup_branch: string; expires_at: string | null; waiting_since: string | null; title: string; author: string }>(
      `select h.id, h.pickup_branch, h.expires_at, h.waiting_since, r.title, r.author
       from holds h join records r on r.id = h.record_id
       where h.patron_id = ? and h.status = 'waiting'
       order by h.waiting_since, h.id`,
      [patronId],
    );
    const who = `${patron.preferred_name || patron.first_name} ${patron.surname}`.trim();
    const library = await identity(db);
    const branches = await branchOptions(db);
    const contactEmail = (await setting(db, "contact_email")) ?? "";
    const message = holdReadyEmail({
      firstName: patron.preferred_name || patron.first_name,
      items: holds.map((hold) => ({
        title: displayTitle(hold.title) || hold.title,
        author: hold.author ?? "",
        pickupBranch: branches.find((b) => b.code === hold.pickup_branch)?.label ?? hold.pickup_branch,
        expires: hold.expires_at ? formatDate(hold.expires_at, library.zone, now()) : undefined,
      })),
      libraryName: libraryName(),
      address: (await setting(db, "library_address")) ?? "",
    }, await loadTemplate(db, "hold_ready"));
    const libraryWide = (await setting(db, "notices_enabled")) === "1";
    const switchedOff = !noticesAllowed(libraryWide, patron.notices_enabled);
    const blocked =
      holds.length === 0
        ? `${who} has nothing waiting for pickup, so there is nothing to tell them yet.`
        : !patron.email
          ? `No email address on file for ${who}.`
          : !options.mail
            ? "Email is not set up on this server, so nothing can be sent."
            : switchedOff
              ? `Notices are off for everyone in Settings, and not switched on for ${who}.`
              : null;
    return { patron, holds, who, message, replyTo: contactEmail || undefined, libraryWide, switchedOff, blocked };
  }

  // Older links went to one hold; the email is now per borrower.
  app.get("/staff/holds/:id{[0-9]+}/email", async (c) => {
    const hold = await db.get<{ patron_id: number }>("select patron_id from holds where id = ?", [Number(c.req.param("id"))]);
    if (!hold) return c.html(<MessagePage title="Hold" message="That hold was not found." staff />, 404);
    const branch = c.req.query("branch");
    return c.redirect(`/staff/patrons/${hold.patron_id}/holds-email${branch ? `?branch=${encodeURIComponent(branch)}` : ""}`);
  });

  app.get("/staff/patrons/:id{[0-9]+}/holds-email", async (c) => {
    const patronId = Number(c.req.param("id"));
    const draft = await holdEmailDraft(patronId);
    if (!draft) return c.html(<MessagePage title="Hold email" message="Borrower not found." staff />, 404);
    const branch = c.req.query("branch") ?? "";
    const back = `/staff/reports/holds${branch ? `?branch=${encodeURIComponent(branch)}` : ""}`;
    const self = `/staff/patrons/${patronId}/holds-email${branch ? `?branch=${encodeURIComponent(branch)}` : ""}`;
    const lastSent = await db.get<{ at: string | null }>(
      "select max(sent_at) as at from notices where patron_id = ? and kind = 'hold_ready' and status = 'sent'",
      [patronId],
    );
    const sentSinceWaiting = Boolean(lastSent?.at && draft.holds.every((hold) => (hold.waiting_since ?? "") <= lastSent.at!));
    const library = await identity(db);
    const shell = staffShell(c, "/staff/reports/holds");
    const count = draft.holds.length;
    return c.html(
      <Layout title="Hold email" {...shell}>
        <p><a href={back}>← Holds</a></p>
        <h1>Hold email</h1>
        <p class="muted">
          {draft.blocked
            ? `This is what ${draft.who} would receive.`
            : `One email to ${draft.who} about ${count === 1 ? "the 1 book" : `all ${count} books`} waiting for them. You can change the words for this email before sending.`}
        </p>
        {draft.blocked ? (
          <>
            <dl class="email-preview-head">
              <dt>To</dt><dd>{draft.patron.email || "—"}</dd>
              {draft.replyTo ? <><dt>Reply to</dt><dd>{draft.replyTo}</dd></> : null}
              <dt>Subject</dt><dd>{draft.message.subject}</dd>
            </dl>
            <div class="email-preview" dangerouslySetInnerHTML={{ __html: draft.message.html }} />
          </>
        ) : null}
        {lastSent?.at ? <p class="muted">Last emailed about holds {formatDate(lastSent.at, library.zone, now())}.</p> : null}
        {draft.blocked ? <p class="banner" role="status">{draft.blocked}</p> : null}
        {draft.switchedOff && draft.patron.email && count > 0 ? (
          <NoticesToggle
            id={draft.patron.id}
            csrf={c.get("csrf")}
            enabled={false}
            libraryWide={draft.libraryWide}
            hasEmail
            next={self}
          />
        ) : null}
        {draft.blocked ? null : (
          <form class="stack email-compose" method="post" action={`/staff/patrons/${patronId}/holds-email`}>
            {csrfField(c.get("csrf"))}
            <input type="hidden" name="branch" value={branch} />
            <dl class="email-preview-head">
              <dt>To</dt><dd>{draft.patron.email}</dd>
              {draft.replyTo ? <><dt>Reply to</dt><dd>{draft.replyTo}</dd></> : null}
            </dl>
            <label class="field">Subject
              <input class="medium" name="subject" value={draft.message.subject} required maxlength={200} />
            </label>
            <label class="field">Message
              <textarea class="email-preview" name="body" rows={14} required maxlength={4000}>{draft.message.source}</textarea>
            </label>
            <details class="fold">
              <summary>How it looks</summary>
              <div class="email-preview" dangerouslySetInnerHTML={{ __html: draft.message.html }} />
            </details>
            <p class="field-hint">Changes here are for this email only. <a href="/staff/notices/templates#hold_ready">Edit the template</a> to change it for every hold email.</p>
            <div class="row-actions">
              <button class="btn primary" type="submit">{sentSinceWaiting ? "Send again" : "Send"}</button>
              <a class="btn secondary" href={back}>Back to Holds</a>
            </div>
          </form>
        )}
        {draft.blocked ? <p><a class="btn secondary" href={back}>Back to Holds</a></p> : null}
      </Layout>,
    );
  });

  app.post("/staff/patrons/:id{[0-9]+}/holds-email", async (c) => {
    const form = c.get("form");
    const back = `/staff/reports/holds${form.branch ? `?branch=${encodeURIComponent(form.branch)}` : ""}`;
    const draft = await holdEmailDraft(Number(c.req.param("id")));
    if (!draft) return c.html(<MessagePage title="Hold email" message="Borrower not found." staff />, 404);
    if (draft.blocked) return flashRedirect(c, back, `${draft.blocked} Nothing was sent.`);
    // NOTE-8: staff may have changed the words for this one email on the preview.
    const subject = z.string().trim().max(200).parse(form.subject ?? "").replace(/\s+/g, " ") || draft.message.subject;
    const source = z.string().max(4000).parse(form.body ?? "").replace(/\r\n/g, "\n").trim() || draft.message.source;
    const { text, html } = renderEmailBody(source);
    const result = await options.mail!({ to: draft.patron.email, subject, text, html, replyTo: draft.replyTo });
    await db.run(
      "insert into notices (patron_id, kind, body, sent_at, status, error) values (?, 'hold_ready', ?, ?, ?, ?)",
      [draft.patron.id, text, now().toISOString(), result.ok ? "sent" : "failed", result.error ?? ""],
    );
    const books = draft.holds.length === 1 ? "1 book" : `${draft.holds.length} books`;
    return flashRedirect(c, back, result.ok ? `Emailed ${draft.who} about ${books}.` : `The email to ${draft.who} failed: ${result.error ?? "unknown error"}`);
  });

  app.get("/staff/notices", async (c) => {
    const messages = await previewNotices(db, now());
    return c.html(
      <Layout title="Notices" {...staffShell(c)}>
        <h1>Notice preview</h1>
        <p>These are the notices the daily run would send. Mail is not sent from this page.</p>
        <ul>{messages.map((message) => <li>{message.subject}: {message.text}</li>)}</ul>
        {messages.length === 0 ? <p>Nothing to send.</p> : null}
      </Layout>,
    );
  });

  /** LBL-1, LBL-2: the data a copy's labels print, for each barcode found (case-insensitive, CIRC-11), in the order given. */
  async function labelDataFor(barcodes: string[]): Promise<{ found: LabelData[]; missing: string[]; noCallNumber: string[] }> {
    const library = await identity(db);
    // LBL-2: labels use the short label_address, falling back to the full postal address.
    const address = ((await setting(db, "label_address")) ?? "").trim() || ((await setting(db, "library_address")) ?? "");
    const found: LabelData[] = [];
    const missing: string[] = [];
    const noCallNumber: string[] = [];
    for (const barcode of barcodes) {
      const item = await db.get<{ barcode: string; call_number: string; home_branch: string; title: string }>(
        `select i.barcode, i.call_number, i.home_branch, r.title
         from items i join records r on r.id = i.record_id where i.barcode = ? collate nocase`,
        [barcode],
      );
      if (!item) {
        missing.push(barcode);
        continue;
      }
      if (!item.call_number.trim()) noCallNumber.push(item.barcode);
      found.push({
        libraryName: library.name,
        libraryShortName: library.shortName,
        address,
        barcode: item.barcode,
        callNumber: item.call_number,
        spineLines: spineLines(item.call_number),
        branchCode: item.home_branch,
        title: item.title,
      });
    }
    return { found, missing, noCallNumber };
  }

  /** Barcodes from ?barcode=a&barcode=b, or several typed into one box separated by spaces or commas. */
  function labelQuery(c: Context): { barcodes: string[]; kind: LabelKind; start: number } {
    const barcodes = [...new Set((c.req.queries("barcode") ?? []).flatMap((value) => value.split(/[\s,]+/)).map((value) => value.trim()).filter(Boolean))].slice(0, 100);
    const kind = z.enum(["both", "spine", "ownership"]).catch("both").parse(c.req.query("kind"));
    const start = z.coerce.number().int().min(1).max(4).catch(1).parse(c.req.query("start"));
    return { barcodes, kind, start };
  }

  app.get("/staff/labels", async (c) => {
    const query = labelQuery(c);
    const { found, missing, noCallNumber } = await labelDataFor(query.barcodes);
    // LBL-3: the templates saved in Settings → Label templates, or the starting ones.
    const layout = parseLabelLayout(await setting(db, LABEL_LAYOUT_SETTING));
    const labels = found.flatMap((data) => labelsFor(query.kind, layout).map((template) => resolveTemplate(template, data)));
    const { html: sheet, pageWidthMm: pageWidth, pageHeightMm } = labelSheet(labels, query.start - 1);
    const recent = await db.all<{ barcode: string; call_number: string; title: string; record_id: number; date_acquired: string | null; labelled_at: string | null }>(
      `select i.barcode, i.call_number, r.title, r.id as record_id, i.date_acquired, i.labelled_at
       from items i join records r on r.id = i.record_id order by i.id desc limit 25`,
    );
    const chosen = new Set(found.map((data) => data.barcode.toLowerCase()));
    const zone = (await identity(db)).zone;
    const here = `${c.req.path}${c.req.url.includes("?") ? `?${c.req.url.split("?")[1]}` : ""}`;
    const unlabelledShown = found.length
      ? await db.all<{ barcode: string }>(
          `select barcode from items where labelled_at is null and barcode collate nocase in (${found.map(() => "?").join(", ")})`,
          found.map((data) => data.barcode),
        )
      : [];
    return c.html(
      <Layout title="Labels" {...staffShell(c)} flash={takeFlash(c)}>
        <h1>Labels</h1>
        {/* LBL-4: the Labelled buttons submit this form (form="labelled-form"), since they sit inside the GET form below. */}
        <form id="labelled-form" method="post" action="/staff/labels/labelled">
          {csrfField(c.get("csrf"))}
          <input type="hidden" name="back" value={here} />
        </form>
        <form method="get" action="/staff/labels">
          <div class="labels-layout">
            <div class="labels-pick">
              <p class="label">Recently added copies</p>
              {recent.length === 0 ? <p class="empty">No copies yet.</p> : (
                <div class="labels-table">
                  <table class="copies-table label-pick">
                    <thead>
                      <tr><th></th><th>Barcode</th><th class="nowrap">Call number</th><th>Title</th><th>Added</th><th>Labelled</th></tr>
                    </thead>
                    <tbody>
                      {recent.map((row) => (
                        <tr>
                          <td><input type="checkbox" name="barcode" value={row.barcode} id={`pick-${row.barcode}`} checked={chosen.has(row.barcode.toLowerCase())} aria-label={`Print labels for ${row.barcode}`} /></td>
                          <td class="call nowrap"><label for={`pick-${row.barcode}`}>{row.barcode}</label></td>
                          <td class="call nowrap">{row.call_number}</td>
                          <td><a href={`/staff/records/${row.record_id}`}><i>{row.title}</i></a></td>
                          <td class="nowrap">{row.date_acquired ?? ""}</td>
                          <td class="nowrap labelled-cell">
                            {row.labelled_at ? (
                              <>
                                <span>{row.labelled_at.length > 10 ? calendarDate(new Date(row.labelled_at), zone) : row.labelled_at}</span>{" "}
                                <button class="btn link" type="submit" form="labelled-form" name="unlabelled" value={row.barcode} aria-label={`Mark ${row.barcode} as not labelled`}>Undo</button>
                              </>
                            ) : (
                              <button class="btn secondary labelled-mark" type="submit" form="labelled-form" name="labelled" value={row.barcode}>Mark labelled</button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <aside class="labels-panel">
              <label class="field">Other barcodes
                <input class="medium" name="barcode" value={query.barcodes.filter((barcode) => !recent.some((row) => row.barcode.toLowerCase() === barcode.toLowerCase())).join(" ")} />
                <span class="field-hint">Separate several with spaces</span>
              </label>
              <fieldset class="field">
                <legend class="label">Print</legend>
                <label class="inline-check"><input type="radio" name="kind" value="both" checked={query.kind === "both"} /> Barcode and spine labels</label>
                <label class="inline-check"><input type="radio" name="kind" value="spine" checked={query.kind === "spine"} /> Spine labels only</label>
                <label class="inline-check"><input type="radio" name="kind" value="ownership" checked={query.kind === "ownership"} /> Barcode labels only</label>
              </fieldset>
              <label class="field">Start at label
                <select class="short" name="start">
                  {[1, 2, 3, 4].map((column) => <option value={String(column)} selected={column === query.start}>{column === 1 ? "1 (a fresh row)" : String(column)}</option>)}
                </select>
                <span class="field-hint">Counting from the left of the roll, for a row that is partly used</span>
              </label>
              <button class="btn primary" type="submit">Preview</button>
              <a class="field-hint" href="/staff/settings/labels">Change the label layout</a>
              {missing.length ? <p class="banner">Not in the catalogue: {missing.join(", ")}</p> : null}
              {noCallNumber.length && query.kind !== "ownership" ? <p class="banner">No call number yet, so the spine label will be blank apart from the library name: {noCallNumber.join(", ")}</p> : null}
              {sheet ? (
                <section class="labels-preview">
                  <p class="label">Preview</p>
                  <style>{`@page { size: ${pageWidth}mm ${pageHeightMm}mm; margin: 0; }`}</style>
                  <div class="label-sheet" dangerouslySetInnerHTML={{ __html: sheet }} />
                  <div class="row-actions">
                    <button class="btn primary" type="button" data-print-labels>Print</button>
                    {unlabelledShown.length ? (
                      <button class="btn secondary" type="submit" form="labelled-form" name="labelled" value={unlabelledShown.map((data) => data.barcode).join(" ")}>
                        Mark {unlabelledShown.length === 1 ? "this copy" : `these ${unlabelledShown.length} copies`} labelled
                      </button>
                    ) : null}
                  </div>
                  <p class="field-hint">Print to the label printer with margins set to none, scale at 100% and quality at the printer's own resolution (203 dpi for the PC42t): a higher setting prints the labels too large. Each row of the roll is one page, {pageWidth} × {pageHeightMm} mm.</p>
                  <script src="/labels.js" defer />
                </section>
              ) : null}
            </aside>
          </div>
        </form>
      </Layout>,
    );
  });

  /** LBL-4: confirm a copy's labels are on (it then shows in Recently added, OPAC-10), or undo that. */
  app.post("/staff/labels/labelled", async (c) => {
    const form = c.get("form");
    const on = (form.labelled ?? "").trim();
    const barcodes = [...new Set((on || form.unlabelled || "").split(/[\s,]+/).map((value) => value.trim()).filter(Boolean))].slice(0, 100);
    const raw = z.string().max(2000).catch("/staff/labels").parse(form.back ?? "/staff/labels");
    const back = raw.startsWith("/staff/labels") ? raw : "/staff/labels";
    if (barcodes.length === 0) return c.redirect(back);
    const stamp = now().toISOString();
    await db.batch(
      barcodes.map((barcode) =>
        on
          ? { sql: "update items set labelled_at = ? where barcode = ? collate nocase and labelled_at is null", params: [stamp, barcode] }
          : { sql: "update items set labelled_at = null where barcode = ? collate nocase", params: [barcode] },
      ),
    );
    const what = barcodes.length === 1 ? barcodes[0] : `${barcodes.length} copies`;
    return flashRedirect(c, back, on ? `${what} marked labelled: now in Recently added.` : `${what} marked not labelled: off Recently added until it is.`);
  });

  app.get("/staff/labels.zpl", async (c) => {
    const query = labelQuery(c);
    z.string().min(1).parse(query.barcodes[0]);
    const { found } = await labelDataFor(query.barcodes);
    if (found.length === 0) return c.html(<ErrorPage title="Labels" message="That barcode is not in the catalogue." staff action={{ href: "/staff/labels", label: "Back" }} />, 404);
    const layout = parseLabelLayout(await setting(db, LABEL_LAYOUT_SETTING));
    const zpl = found.flatMap((data) => labelsFor(query.kind, layout).map((template) => toZpl(resolveTemplate(template, data)))).join("\n");
    return c.text(zpl, 200, { "content-type": "text/plain; charset=utf-8" });
  });

  app.get("/staff/items/lost", (c) =>
    c.html(
      <Layout title="Lost" {...staffShell(c)} flash={takeFlash(c)}>
        <h1>Mark lost or found</h1>
        <form class="stack" method="post" action="/staff/items/lost">
          {csrfField(c.get("csrf"))}
          <label class="field">Barcode <span class="required-note">Required</span>
            <input class="short" name="barcode" required />
          </label>
          <label class="field inline-check">
            <input type="checkbox" name="lost" value="1" checked />
            Mark as lost
          </label>
          <button class="btn primary" type="submit">Save</button>
        </form>
      </Layout>,
    ),
  );

  app.post("/staff/items/lost", async (c) => {
    const result = await setItemLost(db, {
      barcode: z.string().min(1).parse(c.get("form").barcode),
      lost: c.get("form").lost === "1",
      actor: c.get("email"),
      now: now(),
    });
    if (!result.ok) return c.html(<MessagePage title="Lost" message={result.message} staff />, 400);
    const back = c.get("form").back ?? "";
    if (back.startsWith("/staff/") && !back.startsWith("//")) {
      return flashRedirect(c, back, c.get("form").lost === "1" ? `Marked ${c.get("form").barcode} lost.` : "Saved.");
    }
    return flashRedirect(c, "/staff/items/lost", "Saved.");
  });

  app.get("/app", async (c) => {
    const patronId = c.get("patronId");
    const loans = patronId == null
      ? []
      : await db.all<{ id: number; title: string; due_at: string; barcode: string }>(
          `select l.id, r.title, l.due_at, i.barcode
           from loans l join items i on i.id = l.item_id join records r on r.id = i.record_id
           where l.patron_id = ? and l.returned_at is null order by l.due_at`,
          [patronId],
        );
    const patron = patronId == null
      ? null
      : await db.get<{ preferred_name: string; first_name: string }>(
          "select preferred_name, first_name from patrons where id = ?",
          [patronId],
        );
    return c.html(
      <AppHomePage
        csrf={c.get("csrf")}
        signedIn={patronId != null}
        signedInName={patron?.preferred_name || patron?.first_name || undefined}
        staff={c.get("staffRole") != null}
        loans={loans}
      />,
    );
  });

  app.get("/staff/stocktake", async (c) => {
    const since = c.req.query("since") ?? "";
    const branch = c.req.query("branch") ?? "";
    const reference = c.req.query("reference") === "1";
    const branches = await branchOptions(db);
    const rows = since
      ? await db.all<{ barcode: string; call_number: string }>(
          `select barcode, call_number from items
           where (date_last_seen is null or date_last_seen < ?)
             and (? = '' or home_branch = ?)
             and (? = 0 or not_for_loan != 0)
           order by barcode`,
          [since, branch, branch, reference ? 1 : 0],
        )
      : [];
    return c.html(
      <Layout title="Stocktake" {...staffShell(c, "/staff/stocktake")}>
        <h1>Stocktake</h1>
        <form class="stack" method="post" action="/staff/stocktake">
          {csrfField(c.get("csrf"))}
          <label class="field">Barcode <span class="required-note">Required</span>
            <input class="short" name="barcode" required autofocus />
          </label>
          <button class="btn primary" type="submit">Seen</button>
        </form>
        <form class="stack" method="get" action="/staff/stocktake">
          <label class="field">Not seen since
            <input class="short" type="date" name="since" value={since} />
          </label>
          <label class="field">Branch
            <select class="medium" name="branch">
              <option value="">Any</option>
              {branches.map((option) => (
                <option value={option.code} selected={option.code === branch}>{option.label}</option>
              ))}
            </select>
          </label>
          <label class="field inline-check">
            <input type="checkbox" name="reference" value="1" checked={reference} />
            Reference only
          </label>
          <button class="btn secondary" type="submit">List</button>
        </form>
        {rows.length === 0 && since ? <p class="empty">Nothing unmatched.</p> : null}
        <ul class="squares">{rows.map((row) => <li class="call">{row.barcode} {row.call_number}</li>)}</ul>
      </Layout>,
    );
  });

  app.post("/staff/stocktake", async (c) => {
    const barcode = z.string().min(1).parse(c.get("form").barcode);
    const item = await db.get<{ id: number }>("select id from items where barcode = ? collate nocase", [barcode]);
    if (!item) return c.html(<MessagePage title="Stocktake" message="That barcode is not in the catalogue." staff />, 400);
    await db.run("update items set date_last_seen = ? where id = ?", [now().toISOString(), item.id]);
    return c.redirect("/staff/stocktake");
  });

  app.get("/kiosk", async (c) => {
    const query = c.req.query("q") ?? "";
    const result = query ? await forgivingSearch(db, query, {}) : { hits: [], facets: [], total: 0 };
    const rows = [
      { keys: ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"], className: "keys-row" },
      { keys: ["A", "S", "D", "F", "G", "H", "J", "K", "L"], className: "keys-row indent-half" },
      { keys: ["Z", "X", "C", "V", "B", "N", "M"], className: "keys-row indent-full" },
    ];
    return c.html(
      <Layout title="Catalogue" kiosk kicker="Kiosk">
        <div class="kiosk-split">
          <section>
            <h1>{query ? "Results" : "Find a book"}</h1>
            <form class="search" action="/kiosk" method="get" role="search">
              <label class="visually-hidden" for="kiosk-q">Search</label>
              <input id="kiosk-q" type="search" name="q" value={query} placeholder={query ? "Search" : "Touch to search the library"} />
              <button class="btn primary" type="submit">Search</button>
            </form>
            <div class="keys" aria-label="Keyboard">
              {rows.map((row) => (
                <div class={row.className}>
                  {row.keys.map((key) => <button type="button" data-key={key}>{key}</button>)}
                </div>
              ))}
              <div class="keys-row">
                <button type="button" class="wide" data-key=" ">space</button>
                <button type="button" data-key="back">⌫ Delete</button>
                <button type="button" data-key="clear">Clear</button>
              </div>
            </div>
            <ul class="hits">
              {result.hits.map((hit) => (
                <li>
                  <a href={`/kiosk/records/${hit.id}`}>{hit.title}</a>
                  <div class="muted">Find it at <span class="call">{hit.callNumber || "—"}</span>{hit.availability ? ` · ${hit.availability}` : ""}</div>
                </li>
              ))}
            </ul>
          </section>
          <section class="kiosk-qr">
            <h2>Borrow with your phone</h2>
            <p><img src="/app-qr.svg" width="200" height="200" alt="QR code for the phone app" /></p>
            <p>Point your phone's camera here</p>
          </section>
        </div>
        <script src="/kiosk.js" />
      </Layout>,
    );
  });

  app.post("/staff/holds", async (c) => {
    const resolved = await resolvePatron(db, c.get("form").patron ?? "");
    if (resolved.id == null) return c.html(<MessagePage title="Hold" message="No single borrower matches." staff />, 400);
    const result = await placeHold(db, {
      recordId: z.coerce.number().parse(c.get("form").record),
      patronId: resolved.id,
      pickupBranch: z.string().min(1).max(20).parse(c.get("form").pickup),
      actor: c.get("email"),
      now: now(),
    });
    if (!result.ok) return c.html(<MessagePage title="Hold" message={result.message} staff />, 400);
    return flashRedirect(c, "/staff/reports/holds", `Hold placed · queue position ${result.position}.`);
  });

  app.get("/kiosk/records/:id", async (c) => {
    const page = await recordPage(db, Number(c.req.param("id")));
    if (!page) return c.html(<ErrorPage title="Not found" message="No record matched." action={{ href: "/kiosk", label: "Search" }} />, 404);
    return c.html(
      <Layout title={page.record.title} kiosk>
        <h1>{page.record.title}</h1>
        <p>{page.record.author}</p>
        <table>
          <tbody>
            {page.holdings.map((holding) => (
              <tr>
                <td class="call">{holding.callNumber}</td>
                <td>{holding.location}</td>
                <td>{holding.status === "not_for_loan" ? "Reference — library use only" : holding.status.replaceAll("_", " ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p><a href="/kiosk">Back to search</a></p>
      </Layout>,
    );
  });

  registerFinish(app as unknown as Parameters<typeof registerFinish>[0], db, now, { fetch: options.fetch, secureCookies: options.secureCookies, bucket: options.bucket });
  registerBackups(app as unknown as Parameters<typeof registerBackups>[0], db, now, { bucket: options.bucket, drive });
  registerLabelSettings(app as unknown as Parameters<typeof registerLabelSettings>[0], db);

  app.onError((error, c) => {
    if (error instanceof z.ZodError) {
      return c.html(
        <ErrorPage title="Form" message="That form was not valid." action={{ href: c.req.path, label: "Back" }} />,
        400,
      );
    }
    console.error(error);
    return c.html(
      <ErrorPage title="Error" message="Something went wrong." action={{ href: "/", label: "Home" }} />,
      500,
    );
  });

  return app;
}

/** Registration emails nobody new while this many sign-in links are live (they last 30 minutes). */
export const MAX_LIVE_LINKS_FOR_NEW_ADDRESSES = 30;

/** More active filters than this and the search page skips facet counts. */
export const MAX_FACETED_FILTERS = 2;

const BOT_UA = /bot|crawl|spider|slurp|scrap|fetch|python|curl|wget|httpclient|headless|go-http|java\/|okhttp|axios|node-fetch|bytespider|gptbot|claudebot|ccbot|perplexity|amazonbot|meta-externalagent/i;

/** True for user agents that are almost certainly not a person at a browser. */
export function isLikelyBot(userAgent: string | undefined, missingIsBot = false): boolean {
  if (!userAgent?.trim()) return missingIsBot;
  return BOT_UA.test(userAgent);
}

/** True only for the loopback hostnames a developer's own machine uses. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

/** Preview and workers.dev hostnames are never meant for search engines. */
export function isPublicHost(hostname: string): boolean {
  return !hostname.endsWith(".workers.dev") && hostname !== "localhost" && hostname !== "127.0.0.1";
}

type BrowseCounts = { at: string; titles: number; classes: Record<string, number>; b: Record<string, number> };
const BROWSE_CACHE_KEY = "cache:browse_counts";
const BROWSE_CACHE_MS = 6 * 60 * 60 * 1000;

const NO_RESULTS: Omit<SearchResult, "parsed"> = { hits: [], facets: [], total: 0 };

/** LC browse and title counts scan the whole catalogue, so they are kept in settings and refreshed at most every six hours. */
async function browseCounts(db: Database, at: Date): Promise<BrowseCounts> {
  const cached = await setting(db, BROWSE_CACHE_KEY);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as BrowseCounts;
      const current = at.getTime() - new Date(parsed.at).getTime() < BROWSE_CACHE_MS;
      if (current && typeof parsed.titles === "number") return parsed;
    } catch {
      // fall through and rebuild
    }
  }
  const classRows = await db.all<{ letter: string; n: number }>(
    `select upper(substr(call_number, 1, 1)) as letter, count(distinct record_id) as n
     from items where call_number != '' group by upper(substr(call_number, 1, 1))`,
  );
  const bRows = await db.all<{ code: string; n: number }>(
    `select upper(substr(call_number, 1, 2)) as code, count(distinct record_id) as n
     from items where upper(call_number) like 'B%' group by upper(substr(call_number, 1, 2))`,
  );
  const titles = await db.get<{ n: number }>("select count(*) as n from records");
  const fresh: BrowseCounts = {
    at: at.toISOString(),
    titles: titles?.n ?? 0,
    classes: Object.fromEntries(classRows.map((row) => [row.letter, row.n])),
    b: Object.fromEntries(bRows.map((row) => [row.code, row.n])),
  };
  await db.run("insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [BROWSE_CACHE_KEY, JSON.stringify(fresh)]);
  return fresh;
}
