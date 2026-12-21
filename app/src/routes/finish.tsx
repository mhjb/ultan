import { lcSortKey } from "../domain/call-number.ts";
import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import { z } from "zod";
import { newToken, sha256 } from "../auth/tokens.ts";
import type { Database } from "../db/database.ts";
import { loadTemplate, revisionStatement, setting, updateRecord } from "../db/queries.ts";
import { ALLOWED_TAGS_HINT, TEMPLATES, templateDefinition, templateProblems } from "../domain/email-templates.ts";
import { bibtex, citationDownloadFilename, ris, type CitationSource } from "../domain/citations.ts";
import { cursorPartyScript } from "../domain/cursor-party.ts";
import {
  KOHA_CONSUMERS,
  KOHA_PATRON_COLUMNS,
  analyticsToken,
  backfillBatch,
  holdReadyText,
  kohaCodeOk,
  kohaMarc,
  kohaPatronCsv,
  nearDuplicateGroups,
  pairedRow,
  phoneReturnBranch,
  plainLanguageChanges,
  pushSubscriptionSchema,
  relinkAuthority,
  replaceLinkedHeading,
  seeFromHeadings,
  settingIsSecret,
  suggestionMayApply,
  topicQueryMatches,
  vocabularyCode,
  weeklySummary,
} from "../domain/finish.ts";
import { normaliseHeading, subfields, tagOf, type MarcRecord } from "../domain/marc.ts";
import { displayTitle } from "../domain/text.ts";
import { checkinBarcode } from "../services/circulation.ts";
import { monthlyVisionSpend } from "../services/imprint-extract.ts";
import { searchNameAuthorities } from "../services/sru.ts";
import { BarChart } from "../web/charts.tsx";
import { csrfField, Layout } from "../web/layout.tsx";
import { ErrorPage, MessagePage } from "../web/pages.tsx";
import { flashRedirect, takeFlash } from "../web/flash.ts";
import { staffShell } from "../web/staff-context.ts";
import type { ObjectBucket } from "../storage.ts";
import { HEADER_IMAGE_PATH, parseThemeColour, parseThemeFont, THEME_FONTS, themeFromSettings } from "../domain/theme.ts";

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function weekBars(rows: { week: string; n: number }[]) {
  return rows.map((row) => ({
    label: row.week.replace(/^(\d{2})(\d{2})-W/, "$2 W"),
    value: row.n,
  }));
}

type Vars = {
  csrf: string;
  email: string;
  patronId: number | null;
  staffRole: string | null;
  sessionHash: string;
  form: Record<string, string>;
  files: Record<string, { bytes: Uint8Array; type: string }>;
};

const SETTING_KEYS = [
  "library_name",
  "library_short_name",
  "main_branch",
  "contact_email",
  "library_address",
  "label_address",
  "opening_hours",
  "site_description",
  "timezone",
  "card_prefix",
  "due_soon_days",
  "overdue_days",
  "auto_approve_domains",
  "retention_years",
  "analytics_token",
  "phone_circ_open",
  "auto_lc_subjects",
  "copy_sources",
  "desk_sound",
  "notices_enabled",
  "vision_provider",
  "vision_model",
  "vision_gateway_url",
  "vision_monthly_cap_nzd",
  "vision_nzd_per_usd",
  "vision_input_usd_per_m",
  "vision_output_usd_per_m",
  "theme_colour",
  "theme_heading_font",
  "theme_body_font",
  "cursor_party_url",
] as const;

/** BRAND-7 */
const CURSOR_PARTY_INVALID = "The cursor party script must be an https address ending in .js, such as https://cursors.example.org.nz/cursors.js.";

/** BRAND-6: the band picture lives in R2 under one fixed key. */
const HEADER_IMAGE_KEY = "site/header-image";
const HEADER_IMAGE_TYPES = /^image\/(jpeg|png|webp|avif)$/i;
const HEADER_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

/** On/off settings: shown as checkboxes, stored as "1" when on and "" when off. */
const BOOLEAN_SETTINGS: ReadonlySet<string> = new Set(["notices_enabled", "phone_circ_open", "desk_sound", "auto_lc_subjects"]);

export function registerFinish(
  app: Hono<{ Variables: Vars }>,
  db: Database,
  now: () => Date,
  options: { fetch?: typeof fetch; secureCookies?: boolean; bucket?: ObjectBucket } = {},
): void {
  // BRAND-6: public, so the band picture shows on every page including the kiosk.
  app.get(HEADER_IMAGE_PATH, async (c) => {
    const object = options.bucket ? await options.bucket.get(HEADER_IMAGE_KEY) : null;
    if (!object) return c.body("No header image.", 404);
    const type = object.httpMetadata?.contentType ?? "";
    return c.body(await object.arrayBuffer(), 200, {
      "content-type": HEADER_IMAGE_TYPES.test(type) ? type : "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    });
  });

  app.get("/search", async (c) => {
    const { LC_CLASSES } = await import("../web/lc-classes.ts");
    const classCounts = await db.all<{ letter: string; n: number }>(
      `select substr(lc_class, 1, 1) as letter, count(*) as n from records where lc_class != '' group by substr(lc_class, 1, 1)`,
    );
    const countMap = new Map(classCounts.map((row) => [row.letter, row.n]));
    return c.html(
      <Layout title="Advanced search" staff={c.get("staffRole") != null} csrf={c.get("csrf")} flash={takeFlash(c)} kicker="Catalogue">
        <h1>Advanced search</h1>
        <form class="stack" action="/" method="get">
          <label class="field">Title <input class="medium" name="ti" /></label>
          <label class="field">Author <input class="medium" name="au" /></label>
          <label class="field">Subject <input class="medium" name="su" /></label>
          <label class="field">ISBN <input class="short" name="isbn" /></label>
          <label class="field">Call number <input class="short" name="cn" /></label>
          <button class="btn primary" type="submit">Search</button>
          <a href="/search">Clear</a>
        </form>
        <p class="label">Browse</p>
        <ul class="browse-classes">
          {LC_CLASSES.map((row) => (
            <li>
              <a href={row.letter === "B" ? "/browse/B" : `/?lcc=${row.letter}`}>
                <span>{row.letter} · {row.name}</span>
                <span class="count">{countMap.get(row.letter) ?? 0}</span>
              </a>
            </li>
          ))}
        </ul>
      </Layout>,
    );
  });

  app.get("/records/:id/citation.ris", async (c) => citationFile(c, db, "ris"));
  app.get("/records/:id/citation.bib", async (c) => citationFile(c, db, "bib"));

  app.get("/topics/:heading", async (c) => {
    const heading = decodeURIComponent(c.req.param("heading"));
    const rows = await db.all<{ id: number; heading: string; marc: string }>("select id, heading, marc from authorities where type = 'topical'");
    const match = rows.find((row) => topicQueryMatches(heading, row.heading, seeFromHeadings(JSON.parse(row.marc) as MarcRecord)));
    const records = match
      ? await db.all<{ id: number; title: string }>(
          `select r.id, r.title from records r
           join record_authorities a on a.record_id = r.id
           where a.authority_id = ?`,
          [match.id],
        )
      : [];
    return c.html(
      <Layout title={match?.heading ?? heading}>
        <h1>{match?.heading ?? heading}</h1>
        <ul>
          {records.map((record) => (
            <li><a href={`/records/${record.id}`}>{record.title}</a></li>
          ))}
        </ul>
        {records.length === 0 ? <p>No records use this topic yet.</p> : null}
      </Layout>,
    );
  });

  app.get("/account/scan", async (c) => {
    if (c.get("patronId") == null) return c.redirect("/auth");
    const modeRaw = (c.req.query("mode") ?? "").trim();
    const mode = modeRaw === "borrow" || modeRaw === "return" ? modeRaw : "search";
    const patronId = c.get("patronId");
    const patron = await db.get<{ extra: string; preferred_name: string; first_name: string }>(
      "select extra, preferred_name, first_name from patrons where id = ?",
      [patronId],
    );
    const returnBranch = jsonField(patron?.extra, "return_branch") || (await setting(db, "main_branch")) || "";
    const branches = mode === "return"
      ? await db.all<{ code: string; name: string }>("select code, name from branches order by name")
      : [];
    const action = mode === "borrow" ? "/app/checkout" : mode === "return" ? "/app/checkin" : "/";
    const method = mode === "search" ? "get" : "post";
    const fieldName = mode === "search" ? "q" : "barcode";
    const heading = mode === "borrow" ? "Scan to borrow" : mode === "return" ? "Scan to return" : "Scan";
    const signedInName = patron?.preferred_name || patron?.first_name || "Account";
    return c.html(
      <Layout title={heading} csrf={c.get("csrf")} app signedInName={signedInName} showStaff={c.get("staffRole") != null} kicker="App">
        <h1>{heading}</h1>
        <div class="scan-frame" id="scan-frame">
          <video id="camera" playsinline muted />
          <div class="scan-guide" aria-hidden="true" />
          <button type="button" class="btn primary" id="scan">Start camera</button>
          <button type="button" class="btn secondary scan-torch" id="torch" hidden>Torch</button>
        </div>
        <p id="scan-status" class="muted" role="status" aria-live="polite">Point at the barcode on the back of the book</p>
        <div id="scan-result" class="scan-result" hidden />
        <p><a href="#type-barcode" id="type-toggle">Can't scan? Type the barcode</a></p>
        <form method={method} action={action} id="scan-form" class="scan-type" hidden>
          {mode !== "search" ? csrfField(c.get("csrf")) : null}
          {mode === "return" ? (
            <label class="field">Where are you returning it?
              <select class="medium" name="branch" required>
                {branches.map((branch) => (
                  <option value={branch.code} selected={branch.code === returnBranch}>{branch.name}</option>
                ))}
              </select>
            </label>
          ) : null}
          <label class="field" id="type-barcode">Barcode
            <input id="code" name={fieldName} autocomplete="off" autocapitalize="characters" enterkeyhint="go" />
          </label>
          <button class="btn secondary" type="submit">Go</button>
        </form>
        <p class="scan-actions" id="scan-actions" hidden>
          <button type="button" class="btn primary" id="scan-another">Scan another</button>
          {" "}
          <a class="btn secondary" href="/account">Done</a>
        </p>
        <script src="/scan.js" />
      </Layout>,
    );
  });

  app.post("/account/push", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.html(<ErrorPage title="Sign in" message="Sign in required." action={{ href: "/auth", label: "Sign in" }} />, 401);
    const parsed = pushSubscriptionSchema.safeParse(c.get("form"));
    if (!parsed.success) return c.html(<ErrorPage title="Form" message="That form was not valid." action={{ href: "/account", label: "Back" }} />, 400);
    await db.run(
      "insert into push_subscriptions (patron_id, endpoint, keys, user_agent, created_at) values (?, ?, ?, ?, ?)",
      [patronId, parsed.data.endpoint, JSON.stringify({ p256dh: parsed.data.p256dh, auth: parsed.data.auth }), "", now().toISOString()],
    );
    return c.redirect("/account");
  });

  app.post("/app/checkin", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.html(<ErrorPage title="Sign in" message="Sign in required." action={{ href: "/auth", label: "Sign in" }} />, 401);
    const patron = await db.get<{ extra: string }>("select extra from patrons where id = ?", [patronId]);
    const last = jsonField(patron?.extra, "return_branch");
    const choice = phoneReturnBranch(c.get("form").branch ?? "", last);
    if (choice.ask || !choice.branch) {
      return c.html(<MessagePage title="Return" message="Where are you returning it?" />, 400);
    }
    const result = await checkinBarcode(db, {
      barcode: z.string().min(1).parse(c.get("form").barcode),
      branch: choice.branch,
      actor: c.get("email"),
      now: now(),
      channel: "phone",
    });
    if (!result.ok) return c.html(<MessagePage title="Return" message={result.message} />, 400);
    await db.run("update patrons set extra = json_set(extra, '$.return_branch', ?) where id = ?", [choice.branch, patronId]);
    const message = result.holdFor ? `${result.message} ${holdReadyText(choice.branch)}` : result.message;
    return flashRedirect(c, "/account", message);
  });

  app.post("/app/use", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.html(<ErrorPage title="Sign in" message="Sign in required." action={{ href: "/auth", label: "Sign in" }} />, 401);
    const item = await db.get<{ id: number }>("select id from items where barcode = ? collate nocase", [z.string().min(1).parse(c.get("form").barcode)]);
    if (!item) return c.html(<MessagePage title="In library" message="That barcode is not in the catalogue." />, 400);
    await db.batch([
      { sql: "insert into local_uses (item_id, at, actor_type) values (?, ?, 'patron phone')", params: [item.id, now().toISOString()] },
      { sql: "insert into audit_log (at, actor_type, actor_id, action, item_id, patron_id, details) values (?, 'patron phone', ?, 'local-use', ?, ?, '{}')", params: [now().toISOString(), c.get("email"), item.id, patronId] },
    ]);
    return flashRedirect(c, "/account", "Use recorded.");
  });

  app.get("/kiosk/claim", async (c) => {
    const token = c.req.query("token") ?? "";
    const row = token
      ? await db.get<{ id: number }>("select id from kiosk_devices where token_hash = ? and revoked_at is null", [await sha256(token)])
      : undefined;
    if (!row) return c.html(<ErrorPage title="Kiosk" message="This kiosk link is not valid." action={{ href: "/", label: "Home" }} />, 400);
    setCookie(c, "kiosk", token, { httpOnly: true, sameSite: "Lax", path: "/", secure: options.secureCookies ?? false, maxAge: 60 * 60 * 24 * 365 });
    return c.redirect("/kiosk");
  });

  app.get("/staff/records/:id/history", async (c) => {
    const id = c.req.param("id");
    const rows = await db.all<{ id: number; at: string; actor: string; action: string; source: string; before: string; after: string; note: string }>(
      "select id, at, actor, action, source, before, after, note from revisions where entity_type = 'records' and entity_id = ? order by id desc",
      [id],
    );
    return c.html(
      <Layout title="History" {...staffShell(c)}>
        <h1>History</h1>
        <ul>
          {rows.map((row) => {
            const lines = row.before && row.after ? plainLanguageChanges(parseMarc(row.before), parseMarc(row.after)) : [`${row.action} (${row.source})`];
            return (
              <li>
                <p>{row.at.slice(0, 16)} {row.actor} {row.action}</p>
                <ul>{lines.map((line) => <li>{line}</li>)}</ul>
                <form method="post" action={`/staff/records/${id}/restore`}>
                  {csrfField(c.get("csrf"))}
                  <input type="hidden" name="revision" value={String(row.id)} />
                  <button type="submit">Restore this version</button>
                </form>
              </li>
            );
          })}
        </ul>
      </Layout>,
    );
  });

  app.post("/staff/records/:id/restore", async (c) => {
    const id = Number(c.req.param("id"));
    const revision = await db.get<{ before: string }>(
      "select before from revisions where id = ? and entity_type = 'records' and entity_id = ?",
      [Number(c.get("form").revision), String(id)],
    );
    if (!revision?.before) return c.html(<ErrorPage title="History" message="That version has no earlier record." staff action={{ href: "/staff", label: "Staff home" }} />, 400);
    await updateRecord(db, id, parseMarc(revision.before), { now: now().toISOString(), actor: c.get("email"), source: "restore" });
    return c.redirect(`/staff/records/${id}/history`);
  });

  app.get("/staff/changes", async (c) => changesPage(c, db, false));
  app.get("/staff/changes.csv", async (c) => changesPage(c, db, true));

  app.get("/staff/call-numbers", async (c) => {
    const page = Math.max(1, Number(c.req.query("page") ?? "1") || 1);
    const pageSize = 50;
    const total = await db.get<{ n: number }>(
      `select count(*) as n from items where trim(call_number) = ''`,
    );
    const rows = await db.all<{ id: number; record_id: number; barcode: string; title: string }>(
      `select i.id, i.record_id, i.barcode, r.title
       from items i join records r on r.id = i.record_id
       where trim(i.call_number) = ''
       order by i.barcode limit ? offset ?`,
      [pageSize, (page - 1) * pageSize],
    );
    return c.html(
      <Layout title="Needs an LC call number" {...staffShell(c, "/staff/call-numbers")}>
        <h1>Needs an LC call number</h1>
        <p class="muted">{total?.n ?? 0} copies</p>
        {(rows.length === 0) ? <p class="empty">Every copy has a call number.</p> : (
          <ul class="call-number-worklist">
            {rows.map((row) => (
              <li>
                <a class="call" href={`/staff/records/${row.record_id}`}>{row.barcode}</a>
                <cite class="work">{displayTitle(row.title)}</cite>
                <form
                  class="inline-form"
                  hx-post={`/staff/items/${row.id}/call-number`}
                  hx-target="closest li"
                  hx-swap="outerHTML"
                >
                  {csrfField(c.get("csrf"))}
                  <input class="short" name="call_number" required aria-label="Call number" />
                  <button class="btn secondary" type="submit">Save</button>
                </form>
              </li>
            ))}
          </ul>
        )}
        {page > 1 ? <p><a href={`/staff/call-numbers?page=${page - 1}`}>Previous</a></p> : null}
        {(total?.n ?? 0) > page * pageSize ? <p><a href={`/staff/call-numbers?page=${page + 1}`}>Next</a></p> : null}
      </Layout>,
    );
  });

  app.post("/staff/items/:id/call-number", async (c) => {
    const id = Number(c.req.param("id"));
    const callNumber = z.string().min(1).max(80).parse(c.get("form").call_number);
    await db.run("update items set call_number = ?, call_number_sort = ? where id = ?", [callNumber, lcSortKey(callNumber), id]);
    if (c.req.header("HX-Request")) return c.html(<li class="muted">Saved {callNumber}</li>);
    return c.redirect("/staff/call-numbers");
  });

  app.get("/staff/search", async (c) => {
    const q = (c.req.query("q") ?? "").trim();
    if (!q) return c.redirect("/staff");
    const byBarcode = await db.get<{ record_id: number }>("select record_id from items where barcode = ? collate nocase", [q]);
    if (byBarcode) return c.redirect(`/staff/records/${byBarcode.record_id}`);
    const byCard = await db.get<{ id: number }>("select id from patrons where card_number = ?", [q]);
    if (byCard) return c.redirect(`/staff/patrons/${byCard.id}`);
    return c.redirect(`/?q=${encodeURIComponent(q)}`);
  });

  app.post("/staff/items/batch", async (c) => {
    const collection = z.string().max(40).parse(c.get("form").collection ?? "");
    const barcodes = (c.get("form").barcodes ?? "").split(/\s+/).map((barcode) => barcode.trim()).filter(Boolean);
    if (!collection || barcodes.length === 0) return c.html(<ErrorPage title="Batch edit" message="That form was not valid." staff action={{ href: "/staff", label: "Staff home" }} />, 400);
    const batch = newToken();
    let changed = 0;
    for (const barcode of barcodes) {
      const item = await db.get<{ id: number; collection: string }>("select id, collection from items where barcode = ? collate nocase", [barcode]);
      if (!item || item.collection === collection) continue;
      await db.batch([
        { sql: "update items set collection = ? where id = ?", params: [collection, item.id] },
        revisionStatement("items", String(item.id), "edit", "batch edit", c.get("email"), now().toISOString(), item.collection, collection, "", batch),
      ]);
      changed += 1;
    }
    return flashRedirect(c, "/staff", `Updated ${changed} copies.`);
  });

  app.post("/staff/authorities/merge", async (c) => {
    const winner = Number(c.get("form").winner);
    const loser = Number(c.get("form").loser);
    if (!winner || !loser || winner === loser) return c.html(<ErrorPage title="Merge" message="That form was not valid." staff action={{ href: "/staff", label: "Staff home" }} />, 400);
    const links = await db.all<{ record_id: number; marc: string }>(
      `select distinct r.id as record_id, r.marc from record_authorities a join records r on r.id = a.record_id where a.authority_id = ?`,
      [loser],
    );
    for (const link of links) {
      await updateRecord(db, link.record_id, relinkAuthority(parseMarc(link.marc), String(loser), String(winner)), {
        now: now().toISOString(),
        actor: c.get("email"),
        source: "authority relink",
      });
    }
    await db.batch([
      { sql: "update record_authorities set authority_id = ? where authority_id = ?", params: [winner, loser] },
      { sql: "delete from authorities where id = ?", params: [loser] },
      revisionStatement("authorities", String(loser), "delete", "authority relink", c.get("email"), now().toISOString(), String(loser), String(winner)),
    ]);
    const next = c.get("form").next;
    const dest = next === "/staff/cleanup" || next === "/staff/authorities" ? next : "/staff/authorities";
    return flashRedirect(c, dest, "Headings merged.");
  });

  app.post("/staff/authorities/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const heading = z.string().min(1).max(300).parse(c.get("form").heading);
    const links = await db.all<{ record_id: number; marc: string }>(
      `select r.id as record_id, r.marc from record_authorities a join records r on r.id = a.record_id where a.authority_id = ?`,
      [id],
    );
    for (const link of links) {
      await updateRecord(db, link.record_id, replaceLinkedHeading(parseMarc(link.marc), String(id), heading), {
        now: now().toISOString(),
        actor: c.get("email"),
        source: "authority relink",
      });
    }
    await db.run("update authorities set heading = ?, heading_norm = ? where id = ?", [heading, normaliseHeading(heading), id]);
    return c.redirect("/staff/authorities");
  });

  app.get("/staff/authorities/import", async (c) => {
    const query = c.req.query("q") ?? "";
    let hits: { heading: string }[] = [];
    let failure = "";
    if (query) {
      try {
        hits = await searchNameAuthorities(query, options.fetch);
      } catch (error) {
        failure = error instanceof Error ? error.message : "The lookup failed.";
      }
    }
    return c.html(
      <Layout title="Import a heading" {...staffShell(c)}>
        <h1>Name Authority File</h1>
        <form class="stack" action="/staff/authorities/import" method="get">
          <label class="field">Name
            <input class="medium" type="search" name="q" value={query} />
          </label>
          <button class="btn primary" type="submit">Search</button>
        </form>
        {failure ? <p class="banner">{failure}</p> : null}
        <ul>
          {hits.map((hit) => (
            <li>
              {hit.heading}
              <form method="post" action="/staff/authorities">
                {csrfField(c.get("csrf"))}
                <input type="hidden" name="heading" value={hit.heading} />
                <input type="hidden" name="type" value="personal" />
                <button type="submit">Import</button>
              </form>
            </li>
          ))}
        </ul>
      </Layout>,
    );
  });

  app.get("/staff/topics", async (c) => {
    const rows = await db.all<{ id: number; heading: string; n: number }>(
      `select a.id, a.heading, count(r.record_id) as n
       from authorities a left join record_authorities r on r.authority_id = a.id
       where a.type = 'topical' group by a.id order by n desc`,
    );
    const queue = await db.all<{ id: number; record_id: number; heading: string; source: string; status: string }>(
      "select id, record_id, heading, source, status from topic_suggestions where status = 'pending' order by id limit 50",
    );
    const dupes = nearDuplicateGroups(rows);
    return c.html(
      <Layout title="Topics" {...staffShell(c)}>
        <h1>Topics</h1>
        <p class="muted">
          New subjects use Library of Congress Subject Headings (LCSH, $2 {vocabularyCode("lcsh") || "lcsh"}).
          Subjects you invent are marked as local ($2 {vocabularyCode("local") || "local"}).
        </p>
        <form class="stack" method="post" action="/staff/topics/backfill">
          {csrfField(c.get("csrf"))}
          <p class="field-hint">Queues up to 50 catalogue records that have no subject headings, so you can assign one.</p>
          <button class="btn secondary" type="submit">Queue records with no subjects</button>
        </form>
        <p class="label">Review</p>
        {queue.length === 0 ? <p class="empty">Nothing waiting for review.</p> : (
          <ul class="squares">
            {queue.map((row) => (
              <li>
                Record {row.record_id}: {row.heading} ({row.source})
                <form class="stack" method="post" action={`/staff/topics/${row.id}/approve`}>
                  {csrfField(c.get("csrf"))}
                  <label class="field">Heading
                    <input class="medium" name="heading" value={row.heading === "Needs a subject" ? "" : row.heading} />
                  </label>
                  <button class="btn primary" type="submit">Approve</button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <p class="label">Usage</p>
        {rows.length === 0 ? <p class="empty">No topics yet.</p> : (
          <ul class="squares">{rows.map((row) => <li><a href={`/topics/${encodeURIComponent(row.heading)}`}>{row.heading}</a> ({row.n})</li>)}</ul>
        )}
        {dupes.length > 0 ? <p class="muted">Near duplicates: {dupes.map((group) => group.headingNorm).join(", ")}</p> : null}
      </Layout>,
    );
  });

  app.post("/staff/topics/backfill", async (c) => {
    const after = Number(c.get("form").after || "0");
    const rows = await db.all<{ id: number; subjects: string }>("select id, subjects from records where id > ? order by id limit 200", [after]);
    const ids = backfillBatch(rows.map((row) => ({ id: row.id, subjects: JSON.parse(row.subjects) as string[] })), after, 50);
    if (ids.length > 0) {
      await db.batch(ids.map((id) => ({
        sql: "insert into topic_suggestions (record_id, heading, source, confidence, status, created_at) values (?, 'Needs a subject', 'backfill', '', 'pending', ?)",
        params: [id, now().toISOString()],
      })));
    }
    return c.redirect("/staff/topics");
  });

  app.post("/staff/topics/:id/approve", async (c) => {
    const row = await db.get<{ id: number; record_id: number; source: string; status: string }>(
      "select id, record_id, source, status from topic_suggestions where id = ?",
      [Number(c.req.param("id"))],
    );
    if (!row) return c.html(<ErrorPage title="Topics" message="Suggestion not found." staff action={{ href: "/staff/topics", label: "Topics" }} />, 404);
    const heading = z.string().min(1).max(300).parse(c.get("form").heading);
    const auto = (await setting(db, "auto_lc_subjects")) === "1";
    if (!suggestionMayApply({ status: "approved", source: row.source, autoLc: auto }) && row.status !== "pending") {
      return c.html(<ErrorPage title="Topics" message="That suggestion is closed." staff action={{ href: "/staff/topics", label: "Topics" }} />, 400);
    }
    const existing = await db.get<{ marc: string }>("select marc from records where id = ?", [row.record_id]);
    if (!existing) return c.html(<ErrorPage title="Not found" message="Record not found." staff action={{ href: "/staff", label: "Staff home" }} />, 404);
    const marc = parseMarc(existing.marc);
    marc.fields.push({ "650": { ind1: " ", ind2: "0", subfields: [{ a: heading }, ...(vocabularyCode("local") && c.get("form").local === "1" ? [{ "2": "local" }] : [])] } });
    await updateRecord(db, row.record_id, marc, { now: now().toISOString(), actor: c.get("email"), source: "staff edit" });
    await db.run("update topic_suggestions set status = 'approved', heading = ? where id = ?", [heading, row.id]);
    return c.redirect("/staff/topics");
  });

  app.get("/staff/topics/suggest", async (c) => {
    const query = z.string().max(80).parse(c.req.query("q") ?? "");
    if (!query) return c.json([]);
    const url = new URL("https://id.loc.gov/authorities/subjects/suggest2");
    url.searchParams.set("q", query);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await (options.fetch ?? fetch)(url, { signal: controller.signal });
      if (!response.ok) return c.json([]);
      const payload: unknown = await response.json();
      const parsed = z.array(z.unknown()).safeParse(payload);
      const labels = parsed.success && Array.isArray(parsed.data[1]) ? parsed.data[1].filter((item): item is string => typeof item === "string").slice(0, 8) : [];
      return c.json(labels);
    } catch {
      return c.json([]);
    } finally {
      clearTimeout(timer);
    }
  });

  app.get("/staff/lists", async (c) => {
    const lists = await db.all<{ id: number; name: string }>("select id, name from lists order by name");
    return c.html(
      <Layout title="Lists" {...staffShell(c)}>
        <h1>Lists</h1>
        <form class="stack" method="post" action="/staff/lists">
          {csrfField(c.get("csrf"))}
          <label class="field">Name <span class="required-note">Required</span>
            <input class="medium" name="name" required />
          </label>
          <button class="btn primary" type="submit">Create</button>
        </form>
        {lists.length === 0 ? <p class="empty">No lists yet.</p> : (
          <ul class="squares">{lists.map((list) => <li><a href={`/staff/lists/${list.id}`}>{list.name}</a></li>)}</ul>
        )}
      </Layout>,
    );
  });

  app.post("/staff/lists", async (c) => {
    await db.run("insert into lists (name, owner) values (?, ?)", [z.string().min(1).max(80).parse(c.get("form").name), c.get("email")]);
    return c.redirect("/staff/lists");
  });

  app.get("/staff/lists/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const list = await db.get<{ name: string }>("select name from lists where id = ?", [id]);
    if (!list) return c.html(<ErrorPage title="Lists" message="List not found." staff action={{ href: "/staff/lists", label: "Lists" }} />, 404);
    const records = await db.all<{ id: number; title: string }>(
      `select r.id, r.title from list_entries e join records r on r.id = e.record_id where e.list_id = ? order by e.position, r.title_sort`,
      [id],
    );
    return c.html(
      <Layout title={list.name} {...staffShell(c)}>
        <h1>{list.name}</h1>
        <form method="post" action={`/staff/lists/${id}`}>
          {csrfField(c.get("csrf"))}
          <label>Record id <input name="record" required /></label>
          <button type="submit">Add</button>
        </form>
        <ul>{records.map((record) => <li><a href={`/records/${record.id}`}>{record.title}</a></li>)}</ul>
      </Layout>,
    );
  });

  app.post("/staff/lists/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const recordId = z.coerce.number().parse(c.get("form").record);
    await db.run("insert into list_entries (list_id, record_id, position) values (?, ?, 0)", [id, recordId]);
    return c.redirect(`/staff/lists/${id}`);
  });

  app.get("/staff/reports", async (c) => {
    const branch = c.req.query("branch") ?? "";
    const branchSql = branch ? " and i.home_branch = ?" : "";
    const params = branch ? [branch] : [];
    const { branchOptions, loadCodeLabels } = await import("../services/lookups.ts");
    const { displayCode } = await import("../web/labels.ts");
    const branches = await branchOptions(db);
    const labels = await loadCodeLabels(db);
    const counts = await db.all<{ item_type: string; n: number }>(
      `select item_type, count(*) as n from items i where 1 = 1${branchSql} group by item_type`,
      params,
    );
    const months = await db.all<{ month: string; n: number }>(
      `select substr(checked_out_at, 1, 7) as month, count(*) as n from loans l join items i on i.id = l.item_id where 1 = 1${branchSql} group by month order by month`,
      params,
    );
    const expiring = await db.all<{ card_number: string; expiry: string }>(
      "select card_number, expiry from patrons where expiry is not null and expiry <= ? and anonymised_at is null order by expiry",
      [new Date(now().getTime() + 30 * 86_400_000).toISOString().slice(0, 10)],
    );
    if (c.req.query("format") === "csv") {
      return c.text(["item_type,count", ...counts.map((row) => `${row.item_type},${row.n}`)].join("\n"), 200, { "content-type": "text/csv; charset=utf-8" });
    }
    const typeTotal = counts.reduce((sum, row) => sum + row.n, 0);
    return c.html(
      <Layout title="Reports" {...staffShell(c, "/staff/reports")}>
        <h1>Reports</h1>
        <form class="inline-form" method="get">
          <label class="field">Branch
            <select class="medium" name="branch">
              <option value="">All branches</option>
              {branches.map((option) => (
                <option value={option.code} selected={option.code === branch}>{option.label}</option>
              ))}
            </select>
          </label>
          <button class="btn secondary" type="submit">Apply</button>
        </form>
        <div class="section-toolbar">
          <p class="label">Copies by type</p>
          <a class="btn secondary" href={`/staff/reports?format=csv${branch ? `&branch=${encodeURIComponent(branch)}` : ""}`}>Download CSV</a>
        </div>
        {counts.length === 0 ? <p class="empty">No copies yet.</p> : (
          <table class="reports-table">
            <thead><tr><th>Type</th><th class="num">Count</th></tr></thead>
            <tbody>
              {counts.map((row) => (
                <tr>
                  <td>{displayCode(row.item_type, labels.itemTypes)}</td>
                  <td class="num">{row.n}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><th>Total</th><td class="num">{typeTotal}</td></tr></tfoot>
          </table>
        )}
        <p class="label">Loans per month</p>
        {months.length === 0 ? <p class="empty">No loans yet.</p> : (
          <table class="reports-table">
            <thead><tr><th>Month</th><th class="num">Loans</th></tr></thead>
            <tbody>
              {months.map((row) => (
                <tr>
                  <td>{row.month}</td>
                  <td class="num">{row.n}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p class="label">Expiring soon</p>
        {expiring.length === 0 ? <p class="empty">No cards expiring in the next 30 days.</p> : (
          <table class="reports-table">
            <thead><tr><th>Card</th><th>Expiry</th></tr></thead>
            <tbody>
              {expiring.map((row) => (
                <tr>
                  <td class="call">{row.card_number}</td>
                  <td>{row.expiry}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Layout>,
    );
  });

  app.get("/staff/export/patrons.csv", async (c) => {
    const rows = await db.all<Record<(typeof KOHA_PATRON_COLUMNS)[number], string>>(
      `select card_number as cardnumber, surname, first_name as firstname, category as categorycode,
              '' as branchcode, email, coalesce(expiry, '') as dateexpiry
       from patrons where anonymised_at is null`,
    );
    return c.text(kohaPatronCsv(rows), 200, { "content-type": "text/csv; charset=utf-8" });
  });

  app.get("/staff/export/records.xml", async (c) => {
    const records = await db.all<{ id: number; marc: string; koha_biblionumber: number | null }>("select id, marc, koha_biblionumber from records order by id");
    const parts = [];
    for (const record of records) {
      const items = await db.all<{ home_branch: string; current_branch: string; barcode: string; call_number: string; item_type: string; collection: string; location: string; enumchron: string }>(
        "select home_branch, current_branch, barcode, call_number, item_type, collection, location, enumchron from items where record_id = ?",
        [record.id],
      );
      const marc = kohaMarc(parseMarc(record.marc), record.koha_biblionumber, items.map((item) => ({
        homeBranch: item.home_branch,
        currentBranch: item.current_branch,
        barcode: item.barcode,
        callNumber: item.call_number,
        itemType: item.item_type,
        collection: item.collection,
        location: item.location,
        enumchron: item.enumchron,
      })));
      parts.push(recordXml(marc));
    }
    return c.text(`<?xml version="1.0"?><collection>${parts.join("")}</collection>`, 200, { "content-type": "application/xml; charset=utf-8" });
  });

  app.get("/staff/analytics", async (c) => {
    const searches = await db.all<{ label: string; count: number }>(
      "select label, sum(count) as count from usage_days where kind = 'search' group by label order by count desc limit 20",
    );
    const zeros = await db.all<{ label: string; count: number }>(
      "select label, sum(count) as count from usage_days where kind = 'zero' group by label order by count desc limit 20",
    );
    const channels = await db.all<{ channel: string; n: number }>("select channel, count(*) as n from loans group by channel");
    const pageviews = await db.all<{ week: string; n: number }>(
      `select strftime('%Y-W%W', day) as week, sum(count) as n
       from usage_days where kind = 'pageview' and day >= date('now', '-84 days')
       group by week order by week`,
    );
    const loansWeek = await db.all<{ week: string; n: number }>(
      `select strftime('%Y-W%W', checked_out_at) as week, count(*) as n
       from loans where checked_out_at >= datetime('now', '-84 days')
       group by week order by week`,
    );
    const borrowersWeek = await db.all<{ week: string; n: number }>(
      `select strftime('%Y-W%W', checked_out_at) as week, count(distinct patron_id) as n
       from loans where checked_out_at >= datetime('now', '-84 days')
       group by week order by week`,
    );
    const pageBars = weekBars(pageviews);
    const loanBars = weekBars(loansWeek);
    const borrowerBars = weekBars(borrowersWeek);
    const body = [
      "kind,label,count",
      ...searches.map((row) => `search,${csvEscape(row.label)},${row.count}`),
      ...zeros.map((row) => `zero,${csvEscape(row.label)},${row.count}`),
      ...channels.map((row) => `channel,${row.channel},${row.n}`),
      ...pageBars.map((row) => `pageview-week,${row.label},${row.value}`),
      ...loanBars.map((row) => `loans-week,${row.label},${row.value}`),
      ...borrowerBars.map((row) => `borrowers-week,${row.label},${row.value}`),
    ].join("\n");
    if (c.req.query("format") === "csv") return c.text(body, 200, { "content-type": "text/csv; charset=utf-8" });
    const token = await setting(db, "analytics_token");
    return c.html(
      <Layout title="Analytics" {...staffShell(c, "/staff/analytics")}>
        <h1>Analytics</h1>
        <p><a class="btn secondary" href="/staff/analytics?format=csv">Download CSV</a></p>
        {token ? (
          <p class="muted">
            Cloudflare Web Analytics is on. Open the Cloudflare dashboard for visitor detail beyond these pageview counts.
          </p>
        ) : null}
        <BarChart title="Pageviews per week" bars={pageBars} unit="views" />
        <BarChart title="Loans per week" bars={loanBars} unit="loans" />
        <BarChart title="Borrowers per week" bars={borrowerBars} unit="borrowers" />
        <p class="label">Searches</p>
        {searches.length === 0 ? <p class="empty">No searches recorded yet.</p> : (
          <ul class="squares">{searches.map((row) => <li>{row.label} ({row.count})</li>)}</ul>
        )}
        <p class="label">No results</p>
        {zeros.length === 0 ? <p class="empty">No zero-result searches yet.</p> : (
          <ul class="squares">{zeros.map((row) => <li>{row.label} ({row.count})</li>)}</ul>
        )}
        <p class="label">Loans by channel</p>
        {channels.length === 0 ? <p class="empty">No loans yet.</p> : (
          <ul class="squares">{channels.map((row) => <li>{row.channel}: {row.n}</li>)}</ul>
        )}
      </Layout>,
    );
  });

  app.get("/staff/settings", async (c) => {
    const rows = await db.all<{ key: string; value: string }>("select key, value from settings order by key");
    const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    const labels: Record<string, string> = {
      library_name: "Library name",
      library_short_name: "Short name",
      main_branch: "Main branch",
      contact_email: "Contact email",
      library_address: "Address",
      label_address: "Label address",
      opening_hours: "Opening hours",
      site_description: "Search and link description",
      timezone: "Time zone",
      card_prefix: "Card number prefix",
      due_soon_days: "Reminder days before due",
      overdue_days: "Overdue notice days",
      auto_approve_domains: "Auto-approve email domains",
      retention_years: "Years to keep history",
      analytics_token: "Analytics token",
      phone_circ_open: "Phone circulation open",
      desk_sound: "Desk sound",
      notices_enabled: "Send notices",
      auto_lc_subjects: "Auto LC subjects",
      copy_sources: "Copy sources",
      vision_provider: "Vision provider",
      vision_model: "Vision model ID",
      vision_gateway_url: "AI Gateway base URL",
      vision_monthly_cap_nzd: "Monthly photo extraction cap (NZD)",
      vision_nzd_per_usd: "NZD per USD rate",
      vision_input_usd_per_m: "Input cost (USD per 1M tokens)",
      vision_output_usd_per_m: "Output cost (USD per 1M tokens)",
      theme_colour: "Theme colour",
      theme_heading_font: "Heading font",
      theme_body_font: "Body font",
      cursor_party_url: "Cursor party script",
    };
    const hints: Record<string, string> = {
      library_name: "Shown in the band, emails and labels",
      library_short_name: "Short form in titles and the PWA",
      main_branch: "Default for returns, new copies and pickup",
      contact_email: "Public contact address",
      library_address: "Shown on the home page",
      label_address: "Short address for labels, for example street and city: about two short lines fit. Labels use the address above when this is blank.",
      opening_hours: "Shown on the home page and account",
      site_description: "One or two sentences shown under the home page in search results and link previews. Leave blank for a generated one.",
      timezone: "Used for due dates and notices",
      card_prefix: "Prefix for new card numbers",
      due_soon_days: "Days before due for a reminder",
      overdue_days: "Comma-separated days overdue for each notice, e.g. 1,14,28",
      desk_sound: "Play a tone on desk scan success or error",
      notices_enabled: "Email due-date and overdue notices each morning. Leave off while another system still sends them.",
      theme_colour: "Header band, buttons and link underlines. A hex colour such as #1B6E3A; leave blank for the house buttercup. Text on it switches to white or ink, whichever reads better.",
      theme_heading_font: "Headings and the library name in the band",
      theme_body_font: "Everything else. Call numbers and barcodes stay in Plex Mono.",
      cursor_party_url: "Optional. The https address of a cursor-party server's cursors.js. Visitors to public catalogue pages see each other's cursors, can chat by pressing /, and see how many are here; staff, account and kiosk pages never show it. The server's allowed websites must include this library's address. Leave blank for off.",
    };
    const groups: { legend: string; keys: (typeof SETTING_KEYS)[number][] }[] = [
      { legend: "Library", keys: ["library_name", "library_short_name", "main_branch", "contact_email", "library_address", "label_address", "opening_hours", "site_description", "timezone"] },
      { legend: "Cards and borrowers", keys: ["card_prefix", "auto_approve_domains", "retention_years"] },
      { legend: "Notices", keys: ["notices_enabled", "due_soon_days", "overdue_days"] },
      { legend: "Appearance", keys: ["theme_colour", "theme_heading_font", "theme_body_font", "cursor_party_url"] },
      { legend: "Desk and phone", keys: ["phone_circ_open", "desk_sound", "auto_lc_subjects", "analytics_token", "copy_sources"] },
      {
        legend: "Photo extraction",
        keys: [
          "vision_provider",
          "vision_model",
          "vision_gateway_url",
          "vision_monthly_cap_nzd",
          "vision_nzd_per_usd",
          "vision_input_usd_per_m",
          "vision_output_usd_per_m",
        ],
      },
    ];
    const booksKeySet = Boolean(values.google_books_api_key);
    const headerImage = themeFromSettings(values).headerImage;
    const visionSpend = await monthlyVisionSpend(db, now());
    const { branchOptions } = await import("../services/lookups.ts");
    const branches = await branchOptions(db);
    return c.html(
      <Layout title="Settings" {...staffShell(c, "/staff/settings")} flash={takeFlash(c)}>
        <h1>Settings</h1>
        <p class="muted">
          <a href="/staff/sources">Manage catalogue sources</a> · <a href="/staff/settings/labels">Label templates</a> · Photo extraction spend ({visionSpend.month}): NZ${visionSpend.totalNzd.toFixed(4)} ({visionSpend.calls} call{visionSpend.calls === 1 ? "" : "s"}).
        </p>
        <form class="stack" method="post" action="/staff/settings" enctype="multipart/form-data">
          {csrfField(c.get("csrf"))}
          <input type="hidden" name="settings_form" value="1" />
          {groups.map((group) => (
            <fieldset>
              <legend class="label">{group.legend}</legend>
              {group.keys.map((key) => BOOLEAN_SETTINGS.has(key) ? (
                <div class="stack">
                  <label class="field inline-check">
                    <input type="checkbox" name={key} value="1" checked={values[key] === "1"} />
                    {labels[key] ?? key}
                  </label>
                  {hints[key] ? <span class="field-hint">{hints[key]}</span> : null}
                </div>
              ) : (
                <label class="field">
                  {labels[key] ?? key}
                  {key === "main_branch" ? (
                    <select class="medium" name={key}>
                      <option value="">—</option>
                      {branches.map((branch) => (
                        <option value={branch.code} selected={values[key] === branch.code}>{branch.label}</option>
                      ))}
                    </select>
                  ) : key === "theme_heading_font" || key === "theme_body_font" ? (
                    <select class="medium" name={key}>
                      {Object.entries(THEME_FONTS).map(([value, font]) => (
                        <option value={value} selected={parseThemeFont(values[key]) === value}>{font.label}</option>
                      ))}
                    </select>
                  ) : key === "timezone" ? (
                    <select class="medium" name={key}>
                      {["Pacific/Auckland", "UTC", "Australia/Sydney", "Pacific/Chatham"].map((zone) => (
                        <option value={zone} selected={(values[key] || "Pacific/Auckland") === zone}>{zone}</option>
                      ))}
                    </select>
                  ) : (
                    <input class="medium" name={key} value={values[key] ?? ""} />
                  )}
                  {hints[key] ? <span class="field-hint">{hints[key]}</span> : null}
                </label>
              ))}
            </fieldset>
          ))}
          <fieldset>
            <legend class="label">Header picture</legend>
            {headerImage ? (
              <div class="theme-preview">
                <header class="band" style={`background-image: url("${HEADER_IMAGE_PATH}?v=${headerImage}")`}>
                  <div class="wrap"><span class="brand">{values.library_short_name || values.library_name || "Library"}</span></div>
                </header>
                <label class="field inline-check">
                  <input type="checkbox" name="theme_header_image_remove" value="1" />
                  Remove the header picture
                </label>
              </div>
            ) : null}
            <label class="field">{headerImage ? "Replace picture" : "Upload a picture"}
              <input type="file" name="theme_header_image" accept="image/jpeg,image/png,image/webp,image/avif" />
              <span class="field-hint">Fills the header band behind the library name, over the theme colour. A wide photo or texture, at least 1600 pixels across, under 2 MB. Choose a theme colour close to it so buttons match.</span>
            </label>
          </fieldset>
          <fieldset>
            <legend class="label">Covers</legend>
            <label class="field">Google Books API key
              <input class="medium" type="password" name="google_books_api_key" autocomplete="off" placeholder={booksKeySet ? "Set — leave blank to keep" : ""} />
              <span class="field-hint">Optional. Raises the Google Books quota for cover lookups (OPAC-7).</span>
            </label>
          </fieldset>
          <button class="btn primary" type="submit">Save</button>
        </form>
        <form class="stack" method="post" action="/staff/settings/social-image" enctype="multipart/form-data">
          {csrfField(c.get("csrf"))}
          <fieldset>
            <legend class="label">Link preview image</legend>
            <img class="social-image-preview" src="/social-image" alt="Current link preview image" width="600" height="315" />
            <label class="field">Replace image
              <input type="file" name="image" accept="image/jpeg,image/png" />
              <span class="field-hint">
                Shown when the home page, or a record without a cover, is shared or found in search (SEO-6). Use a JPEG or PNG 1200 × 630 pixels with the library name in it.
              </span>
            </label>
            <p>
              <button class="btn primary" type="submit">Upload</button>
              <button class="btn secondary" type="submit" name="remove" value="1">Use the default image</button>
            </p>
          </fieldset>
        </form>
      </Layout>,
    );
  });

  app.post("/staff/settings", async (c) => {
    const form = c.get("form");
    if (form.key) {
      const key = z.string().min(1).max(40).parse(form.key);
      if (settingIsSecret(key) || !(SETTING_KEYS as readonly string[]).includes(key)) {
        return c.html(<MessagePage title="Settings" message="That setting is not editable here." staff />, 400);
      }
      const value = z.string().max(2000).parse(form.value ?? "");
      if (key === "analytics_token" && value && !analyticsToken(value)) {
        return c.html(<MessagePage title="Settings" message="That token is not valid." staff />, 400);
      }
      if (key === "cursor_party_url" && value.trim() && !cursorPartyScript(value)) {
        return c.html(<MessagePage title="Settings" message={CURSOR_PARTY_INVALID} staff />, 400);
      }
      await db.run("insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, value]);
      return c.redirect("/staff/settings");
    }
    // BRAND-6: normalise theme values before the generic save, and refuse a colour we can't read.
    if ("theme_colour" in form) {
      const raw = (form.theme_colour ?? "").trim();
      const colour = parseThemeColour(raw);
      if (raw && !colour) {
        return c.html(<MessagePage title="Settings" message="The theme colour must be a hex colour such as #1B6E3A." staff />, 400);
      }
      form.theme_colour = colour ?? "";
    }
    for (const key of ["theme_heading_font", "theme_body_font"] as const) {
      if (key in form) form[key] = parseThemeFont(form[key]);
    }
    const headerFile = c.get("files").theme_header_image;
    if (headerFile && headerFile.bytes.byteLength > 0) {
      if (!options.bucket) {
        return c.html(<MessagePage title="Settings" message="Picture storage is not configured." staff />, 400);
      }
      if (!HEADER_IMAGE_TYPES.test(headerFile.type)) {
        return c.html(<MessagePage title="Settings" message="The header picture must be JPEG, PNG, WebP or AVIF." staff />, 400);
      }
      if (headerFile.bytes.byteLength > HEADER_IMAGE_MAX_BYTES) {
        return c.html(<MessagePage title="Settings" message="The header picture must be under 2 MB." staff />, 400);
      }
      await options.bucket.put(HEADER_IMAGE_KEY, headerFile.bytes, { httpMetadata: { contentType: headerFile.type.toLowerCase() } });
      await db.run(
        "insert into settings (key, value) values ('theme_header_image', ?) on conflict(key) do update set value = excluded.value",
        [String(now().getTime())],
      );
    } else if (form.theme_header_image_remove === "1") {
      await options.bucket?.delete(HEADER_IMAGE_KEY);
      await db.run("delete from settings where key = 'theme_header_image'");
    }
    for (const key of SETTING_KEYS) {
      if (BOOLEAN_SETTINGS.has(key)) {
        // An unticked checkbox is simply absent, so read the whole-form post as "off".
        if (form.settings_form === "1") {
          await db.run("insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, form[key] === "1" ? "1" : ""]);
        }
        continue;
      }
      if (!(key in form)) continue;
      if (settingIsSecret(key)) continue;
      const value = z.string().max(2000).parse(form[key] ?? "");
      if (key === "analytics_token" && value && !analyticsToken(value)) {
        return c.html(<MessagePage title="Settings" message="That token is not valid." staff />, 400);
      }
      if (key === "cursor_party_url" && value.trim() && !cursorPartyScript(value)) {
        return c.html(<MessagePage title="Settings" message={CURSOR_PARTY_INVALID} staff />, 400);
      }
      await db.run("insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, value]);
    }
    const booksKey = (form.google_books_api_key ?? "").trim();
    if (booksKey) {
      await db.run(
        "insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value",
        ["google_books_api_key", z.string().max(200).parse(booksKey)],
      );
    }
    return flashRedirect(c, "/staff/settings", "Settings saved.");
  });

  app.get("/staff/users", async (c) => {
    const rows = await db.all<{ email: string; role: string; branch_code: string | null; active: number; branch_name: string | null; patron_name: string | null }>(
      `select s.email, s.role, s.branch_code, s.active, b.name as branch_name,
              (select coalesce(nullif(p.preferred_name, ''), p.first_name) || ' ' || p.surname
                 from patrons p where lower(p.email) = s.email and p.anonymised_at is null limit 1) as patron_name
         from staff_users s left join branches b on b.code = s.branch_code
        order by s.active desc, s.email`,
    );
    const isAdmin = c.get("staffRole") === "admin";
    const me = c.get("email");
    const devices = await db.all<{ id: number; name: string; revoked_at: string | null }>("select id, name, revoked_at from kiosk_devices order by id");
    const { branchOptions } = await import("../services/lookups.ts");
    const branches = await branchOptions(db);
    return c.html(
      <Layout title="Staff and kiosks" {...staffShell(c, "/staff/users")} flash={takeFlash(c)}>
        <h1>Staff accounts</h1>
        {rows.length === 0 ? <p class="empty">No staff accounts yet.</p> : (
          <table class="staff-accounts">
            <thead><tr><th>Email</th><th>Borrower record</th><th>Role</th><th>Branch</th><th>Status</th>{isAdmin ? <th><span class="visually-hidden">Actions</span></th> : null}</tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr>
                  <td>{row.email}{row.email === me ? <span class="muted"> (you)</span> : null}</td>
                  <td>{row.patron_name ?? <span class="muted">None</span>}</td>
                  <td>{row.role === "admin" ? "Admin" : "Staff"}</td>
                  <td>{row.branch_code ? (row.branch_name ?? row.branch_code) : "All branches"}</td>
                  <td>{row.active ? "Active" : "Inactive"}</td>
                  {isAdmin ? (
                    <td>
                      {row.email === me ? null : (
                        <form class="inline-form" method="post" action={`/staff/users/${encodeURIComponent(row.email)}/active`}>
                          {csrfField(c.get("csrf"))}
                          <input type="hidden" name="active" value={row.active ? "0" : "1"} />
                          <button class={row.active ? "btn danger" : "btn"} type="submit">{row.active ? "Deactivate" : "Reactivate"}</button>
                        </form>
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {isAdmin ? <>
        <p class="label">Add a staff member</p>
        <p class="muted">No email is sent. Tell them to sign in with Google using this address. Saving an existing address updates its role and branch.</p>
        <form class="stack" method="post" action="/staff/users">
          {csrfField(c.get("csrf"))}
          <label class="field">Email <span class="required-note">Required</span>
            <input class="medium" type="email" name="email" required />
          </label>
          <label class="field">Role
            <select class="short" name="role">
              <option value="staff">Staff</option>
              <option value="admin">Admin</option>
            </select>
          </label>
          <label class="field">Branch limit
            <select class="medium" name="branch">
              <option value="">All branches</option>
              {branches.map((option) => <option value={option.code}>{option.label}</option>)}
            </select>
          </label>
          <button class="btn primary" type="submit">Add staff member</button>
        </form>
        </> : null}
        <p class="label">Kiosks</p>
        <form class="stack" method="post" action="/staff/kiosks">
          {csrfField(c.get("csrf"))}
          <label class="field">Name <span class="required-note">Required</span>
            <input class="medium" name="name" required />
          </label>
          <label class="field">Branch
            <select class="medium" name="branch">
              <option value="">Any</option>
              {branches.map((option) => <option value={option.code}>{option.label}</option>)}
            </select>
          </label>
          <button class="btn primary" type="submit">Register a kiosk</button>
        </form>
        {devices.length === 0 ? <p class="empty">No kiosks registered.</p> : (
          <ul class="squares">
            {devices.map((device) => (
              <li>
                {device.name} {device.revoked_at ? "revoked" : "active"}
                <form method="post" action={`/staff/kiosks/${device.id}/revoke`}>
                  {csrfField(c.get("csrf"))}
                  <button class="btn danger" type="submit">Revoke</button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </Layout>,
    );
  });

  app.post("/staff/users", async (c) => {
    if (c.get("staffRole") !== "admin") return c.html(<ErrorPage title="Staff" message="An admin has to do that." staff action={{ href: "/staff", label: "Staff home" }} />, 403);
    const email = z.string().email().parse(c.get("form").email).toLowerCase();
    const role = z.enum(["admin", "staff"]).parse(c.get("form").role);
    const branch = (c.get("form").branch ?? "").trim();
    if (branch && !kohaCodeOk(branch)) return c.html(<ErrorPage title="Staff" message="Branch codes are short and upper case." staff action={{ href: "/staff/users", label: "Back" }} />, 400);
    await db.run(
      `insert into staff_users (email, name, role, active, branch_code) values (?, '', ?, 1, ?)
       on conflict(email) do update set role = excluded.role, branch_code = excluded.branch_code, active = 1`,
      [email, role, branch || null],
    );
    const next = c.get("form").next ?? "";
    const back = /^\/staff\/patrons\/\d+$/.test(next) ? next : "/staff/users";
    return flashRedirect(c, back, `Saved staff access for ${email}. No email was sent: ask them to sign in with Google using that address.`);
  });

  app.post("/staff/users/:email/active", async (c) => {
    if (c.get("staffRole") !== "admin") return c.html(<ErrorPage title="Staff" message="An admin has to do that." staff action={{ href: "/staff", label: "Staff home" }} />, 403);
    const email = z.string().email().parse(c.req.param("email")).toLowerCase();
    const active = z.enum(["0", "1"]).parse(c.get("form").active) === "1" ? 1 : 0;
    if (email === c.get("email")) return c.html(<ErrorPage title="Staff" message="You cannot deactivate your own account." staff action={{ href: "/staff/users", label: "Back" }} />, 400);
    const statements = [{ sql: "update staff_users set active = ? where email = ?", params: [active, email] }];
    // Signed-in sessions keep their role until expiry, so end staff access now.
    if (!active) statements.push({ sql: "update sessions set staff_role = null where email = ?", params: [email] });
    await db.batch(statements);
    return flashRedirect(c, "/staff/users", active ? `Reactivated ${email}.` : `Deactivated ${email}.`);
  });

  app.post("/staff/kiosks", async (c) => {
    if (c.get("staffRole") !== "admin") return c.html(<ErrorPage title="Staff" message="An admin has to do that." staff action={{ href: "/staff", label: "Staff home" }} />, 403);
    const token = newToken();
    const branch = (c.get("form").branch ?? "").trim();
    await db.run(
      "insert into kiosk_devices (name, token_hash, branch_code, created_at) values (?, ?, ?, ?)",
      [z.string().min(1).max(80).parse(c.get("form").name), await sha256(token), branch || null, now().toISOString()],
    );
    const claim = `/kiosk/claim?token=${token}`;
    return c.html(<MessagePage title="Kiosk" message={`Open this on the device once: ${claim}`} staff />);
  });

  app.post("/staff/kiosks/:id/revoke", async (c) => {
    if (c.get("staffRole") !== "admin") return c.html(<ErrorPage title="Staff" message="An admin has to do that." staff action={{ href: "/staff", label: "Staff home" }} />, 403);
    await db.run("update kiosk_devices set revoked_at = ? where id = ?", [now().toISOString(), Number(c.req.param("id"))]);
    return c.redirect("/staff/users");
  });

  // NOTE-3 / NOTE-8: all email templates on one page.
  app.get("/staff/notices/template", (c) => c.redirect("/staff/notices/templates", 301));

  app.get("/staff/notices/templates", async (c) => {
    const failed = await db.get<{ n: number }>("select count(*) as n from notices where status = 'failed'");
    const isAdmin = c.get("staffRole") === "admin";
    const stored = await Promise.all(TEMPLATES.map(async (definition) => ({ definition, current: await loadTemplate(db, definition.kind) })));
    const shell = staffShell(c, "/staff/notices/templates");
    return c.html(
      <Layout title="Email templates" {...shell}>
        <h1>Email templates</h1>
        <p class="muted">
          The words of every email the library sends. Placeholders in double braces are filled in for each borrower; a line whose
          placeholders are all empty (for example no address in Settings) is left out. {failed?.n ?? 0} failed sends are on the dashboard.
        </p>
        <p class="muted">
          Emails go out with formatting and as plain text. A blank line starts a new paragraph. You can use {ALLOWED_TAGS_HINT};
          anything else is shown as typed.
        </p>
        {isAdmin ? null : <p class="banner">Only an admin can change templates.</p>}
        {stored.map(({ definition, current }) => (
          <section class="stack template-section" id={definition.kind}>
            <h2>{definition.name}</h2>
            <p class="muted">{definition.when}{current.edited ? "" : " Using the built-in wording."}</p>
            <form class="stack" method="post" action={`/staff/notices/templates/${definition.kind}`}>
              {csrfField(c.get("csrf"))}
              <label class="field">Subject
                <input class="medium" name="subject" value={current.subject} required maxlength={200} disabled={!isAdmin} />
              </label>
              <label class="field">Message
                <textarea name="body" rows={Math.min(16, current.body.split("\n").length + 3)} required maxlength={4000} disabled={!isAdmin}>{current.body}</textarea>
              </label>
              <details class="fold">
                <summary>Placeholders</summary>
                <dl class="email-preview-head">
                  {definition.placeholders.map((placeholder) => (
                    <><dt><code>{placeholder.token}</code></dt><dd>{placeholder.meaning}</dd></>
                  ))}
                </dl>
              </details>
              {isAdmin ? (
                <div class="row-actions">
                  <button class="btn primary" type="submit" name="action" value="save">Save</button>
                  {current.edited ? <button class="btn secondary" type="submit" name="action" value="reset">Reset to built-in wording</button> : null}
                </div>
              ) : null}
            </form>
          </section>
        ))}
      </Layout>,
    );
  });

  app.post("/staff/notices/templates/:kind", async (c) => {
    if (c.get("staffRole") !== "admin") return c.html(<ErrorPage title="Staff" message="An admin has to do that." staff action={{ href: "/staff", label: "Staff home" }} />, 403);
    const definition = templateDefinition(c.req.param("kind"));
    if (!definition) return c.html(<ErrorPage title="Email templates" message="No such template." staff action={{ href: "/staff/notices/templates", label: "Email templates" }} />, 404);
    const form = c.get("form");
    const back = `/staff/notices/templates#${definition.kind}`;
    if (form.action === "reset") {
      await db.run("delete from notice_templates where kind = ?", [definition.kind]);
      return flashRedirect(c, back, `${definition.name}: back to the built-in wording.`);
    }
    const subject = z.string().max(200).parse(form.subject ?? "").replace(/\s+/g, " ").trim();
    const body = z.string().max(4000).parse(form.body ?? "").replace(/\r\n/g, "\n").trim();
    const problems = templateProblems(definition.kind, subject, body);
    if (problems.length > 0) return flashRedirect(c, back, `${definition.name} not saved: ${problems.join(" ")}`);
    await db.run(
      "insert into notice_templates (kind, subject, body) values (?, ?, ?) on conflict(kind) do update set subject = excluded.subject, body = excluded.body",
      [definition.kind, subject, body],
    );
    return flashRedirect(c, back, `${definition.name} saved.`);
  });

  app.post("/staff/labels/templates", async (c) => {
    const name = z.string().min(1).max(40).parse(c.get("form").name);
    const width = z.coerce.number().min(1).max(104).parse(c.get("form").width);
    const height = z.coerce.number().min(1).max(200).parse(c.get("form").height);
    const template = { name, widthMm: width, heightMm: height, gapMm: 2, columns: 4, elements: [] };
    await db.run("insert into label_profiles (name, template) values (?, ?)", [name, JSON.stringify(template)]);
    return c.redirect("/staff/labels/test");
  });

  app.get("/staff/labels/test", async (c) => {
    const row = pairedRow(Number(c.req.query("start") || "0"));
    const saved = await db.all<{ name: string }>("select name from label_profiles order by name");
    return c.html(
      <Layout title="Test print" {...staffShell(c)}>
        <h1>Test print</h1>
        <form class="stack" method="post" action="/staff/labels/templates">
          {csrfField(c.get("csrf"))}
          <label class="field">Template name
            <input class="medium" name="name" />
          </label>
          <label class="field">Width mm
            <input class="short" name="width" value="20" />
          </label>
          <label class="field">Height mm
            <input class="short" name="height" value="40" />
          </label>
          <button class="btn primary" type="submit">Save template</button>
        </form>
        {saved.length === 0 ? <p class="empty">No templates yet.</p> : <ul class="squares">{saved.map((profile) => <li>{profile.name}</li>)}</ul>}
        <p>The attached printer still needs a real spine and barcode before this becomes the default.</p>
        <div class="ruler" style="position:relative;height:6mm">{Array.from({ length: 21 }, (_item, mm) => <i style={`left:${mm}mm`} />)}</div>
        <p>{row.length} labels in this row, {row[0]?.widthMm} mm wide.</p>
      </Layout>,
    );
  });

  app.post("/staff/labels/queue", async (c) => {
    const item = await db.get<{ id: number }>("select id from items where barcode = ? collate nocase", [z.string().min(1).parse(c.get("form").barcode)]);
    if (!item) return c.html(<ErrorPage title="Labels" message="That barcode is not in the catalogue." staff action={{ href: "/staff/labels", label: "Back" }} />, 400);
    await db.run("insert into label_queue (item_id, kind, added_at) values (?, 'pair', ?)", [item.id, now().toISOString()]);
    return c.redirect("/staff/labels");
  });

  app.post("/staff/labels/queue/:id/done", async (c) => {
    await db.run("delete from label_queue where id = ?", [Number(c.req.param("id"))]);
    return c.redirect("/staff/labels");
  });

  app.get("/staff/koha", (c) =>
    c.html(
      <Layout title="Koha consumers" {...staffShell(c)}>
        <h1>Before switching Koha off</h1>
        <p>Nothing here is confirmed yet. Check whether anything still queries Koha:</p>
        <ul>{KOHA_CONSUMERS.map((name) => <li>{name}: not confirmed</li>)}</ul>
      </Layout>,
    ),
  );

  app.get("/kiosk.js", (c) => c.text(KIOSK_JS, 200, { "content-type": "text/javascript; charset=utf-8" }));
  app.get("/sw.js", (c) => c.text(SW_JS, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }));
  app.get("/pwa.js", (c) => c.text(PWA_JS, 200, { "content-type": "text/javascript; charset=utf-8" }));
  app.get("/scan.js", (c) => c.text(SCAN_JS, 200, { "content-type": "text/javascript; charset=utf-8" }));
}

async function citationFile(c: { req: { param(name: string): string }; text: (body: string, status?: number, headers?: Record<string, string>) => Response }, db: Database, kind: "ris" | "bib") {
  const record = await db.get<{ title: string; author: string; pub_year: string; publisher: string }>("select title, author, pub_year, publisher from records where id = ?", [Number(c.req.param("id"))]);
  if (!record) return c.text("Record not found.", 404);
  const source: CitationSource = {
    authors: record.author ? [record.author] : [],
    year: record.pub_year,
    title: record.title,
    edition: "",
    publisher: record.publisher,
  };
  const body = kind === "ris" ? ris(source) : bibtex(source);
  const type = kind === "ris" ? "application/x-research-info-systems" : "application/x-bibtex";
  const filename = citationDownloadFilename(record.title, kind);
  return c.text(body, 200, {
    "content-type": `${type}; charset=utf-8`,
    "content-disposition": `attachment; filename="${filename}"`,
  });
}

async function changesPage(
  c: {
    req: { query(name: string): string | undefined; path: string };
    get: (key: string) => unknown;
    html: (body: unknown) => Response | Promise<Response>;
    text: (body: string, status?: number, headers?: Record<string, string>) => Response | Promise<Response>;
  },
  db: Database,
  csv: boolean,
) {
  const actor = c.req.query("actor") ?? "";
  const kind = c.req.query("type") ?? "";
  const where = ["1 = 1"];
  const params: string[] = [];
  if (actor) {
    where.push("actor = ?");
    params.push(actor);
  }
  if (kind) {
    where.push("action = ?");
    params.push(kind);
  }
  const rows = await db.all<{ at: string; actor: string; action: string; source: string; entity_type: string; entity_id: string; batch_id: string | null }>(
    `select at, actor, action, source, entity_type, entity_id, batch_id from revisions where ${where.join(" and ")} order by id desc limit 200`,
    params,
  );
  if (csv) {
    const lines = ["at,actor,action,source,entity_type,entity_id,batch_id", ...rows.map((row) => [row.at, row.actor, row.action, row.source, row.entity_type, row.entity_id, row.batch_id ?? ""].join(","))];
    return c.text(lines.join("\n"), 200, { "content-type": "text/csv; charset=utf-8" });
  }
  const summary = weeklySummary(rows.map((row) => ({ ...row, entityType: row.entity_type })), "0000");
  return c.html(
    <Layout
      title="Catalogue changes"
      staff
      csrf={String(c.get("csrf") ?? "")}
      path="/staff/changes"
      staffEmail={String(c.get("email") ?? "") || undefined}
      isAdmin={c.get("staffRole") === "admin"}
    >
      <h1>Catalogue changes</h1>
      <p><a href="/staff/changes.csv">Download CSV</a></p>
      {summary.length === 0 ? <p class="empty">No changes yet.</p> : (
        <ul class="squares">{summary.map((row) => <li>{row.actor}: {row.added} added, {row.edited} edited, {row.deleted} deleted</li>)}</ul>
      )}
      <ul class="squares">{rows.map((row) => <li>{row.at.slice(0, 16)} {row.actor} {row.action} {row.entity_type} {row.entity_id} {row.batch_id ? `(batch ${row.batch_id})` : ""}</li>)}</ul>
    </Layout>,
  );
}

function parseMarc(value: string): MarcRecord {
  return JSON.parse(value) as MarcRecord;
}

function jsonField(raw: string | undefined, key: string): string {
  try {
    const parsed = JSON.parse(raw || "{}") as Record<string, unknown>;
    return typeof parsed[key] === "string" ? parsed[key] : "";
  } catch {
    return "";
  }
}

function recordXml(record: MarcRecord): string {
  const fields = record.fields.map((field) => {
    const tag = tagOf(field);
    const value = Object.values(field)[0];
    if (typeof value === "string" || !value) return `<controlfield tag="${tag}">${xml(String(value ?? ""))}</controlfield>`;
    const subs = subfields(field).map((entry) => {
      const code = Object.keys(entry)[0] ?? "";
      return `<subfield code="${xml(code)}">${xml(entry[code] ?? "")}</subfield>`;
    }).join("");
    return `<datafield tag="${tag}" ind1="${xml(value.ind1)}" ind2="${xml(value.ind2)}">${subs}</datafield>`;
  }).join("");
  return `<record><leader>${xml(record.leader)}</leader>${fields}</record>`;
}

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

const KIOSK_JS = `(() => {
  const idleMs = 90000;
  const promptMs = 10000;
  let timer = 0;
  let promptTimer = 0;
  const reset = () => {
    window.clearTimeout(timer);
    window.clearTimeout(promptTimer);
    const existing = document.getElementById("kiosk-idle");
    if (existing) existing.remove();
    timer = window.setTimeout(() => {
      const banner = document.createElement("div");
      banner.id = "kiosk-idle";
      banner.className = "banner";
      banner.setAttribute("role", "dialog");
      banner.innerHTML = '<p>Still there?</p><button type="button" class="btn primary" id="kiosk-still">Yes</button>';
      document.body.appendChild(banner);
      document.getElementById("kiosk-still")?.addEventListener("click", reset);
      promptTimer = window.setTimeout(() => { location.href = "/kiosk"; }, promptMs);
    }, idleMs);
  };
  ["pointerdown", "keydown"].forEach((name) => addEventListener(name, reset));
  reset();
  document.querySelectorAll("[data-key]").forEach((button) => {
    button.addEventListener("click", () => {
      const input = document.querySelector("#kiosk-q");
      if (!(input instanceof HTMLInputElement)) return;
      const key = button.getAttribute("data-key") || "";
      if (key === "clear") input.value = "";
      else if (key === "back") input.value = input.value.slice(0, -1);
      else input.value = input.value + key;
      input.focus();
    });
  });
})();
`;

const SW_JS = `const VERSION = "library-shell-5";
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll([
    "/", "/site.css", "/house-tokens.css", "/house-components.css", "/account", "/app",
  ])));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key)))));
});
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const path = new URL(event.request.url).pathname;
  // SCAN-2: never cache WASM or the detector modules — Safari fails compileStreaming from SW cache.
  if (path.endsWith(".wasm") || path.startsWith("/vendor/") || path === "/scan-detector.js" || path === "/scan.js") return;
  event.respondWith(fetch(event.request).then((response) => {
    if (response.ok && new URL(event.request.url).origin === location.origin) {
      const copy = response.clone();
      caches.open(VERSION).then((cache) => cache.put(event.request, copy));
    }
    return response;
  }).catch(() => caches.match(event.request).then((hit) => hit || new Response("Search and renewals need a connection.", { headers: { "content-type": "text/plain" } }))));
});
self.addEventListener("message", (event) => {
  if (event.data === "sign-out") event.waitUntil(caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key)))));
});
`;

const PWA_JS = `if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").then((reg) => {
    reg.addEventListener("updatefound", () => {
      const worker = reg.installing;
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed" && navigator.serviceWorker.controller) {
          const note = document.createElement("p");
          note.className = "banner";
          note.textContent = "New version available — reload";
          document.body.prepend(note);
        }
      });
    });
  });
}
const overdue = document.querySelector("[data-overdue]");
if (overdue && "setAppBadge" in navigator) {
  const count = Number(overdue.getAttribute("data-overdue") || "0");
  if (count > 0) navigator.setAppBadge(count); else navigator.clearAppBadge();
}
document.querySelector("[data-sign-out]")?.addEventListener("click", () => {
  navigator.serviceWorker?.controller?.postMessage("sign-out");
});
`;

const SCAN_JS = `(() => {
  const formats = ["qr_code", "code_128", "code_39", "ean_13"];
  let last = "";
  let lastAt = 0;
  let stream = null;
  let scanning = false;
  let scanTimer = 0;
  const frameCanvas = document.createElement("canvas");
  const status = (message) => {
    const el = document.querySelector("#scan-status");
    if (el) el.textContent = message;
  };
  const stopCamera = () => {
    scanning = false;
    if (scanTimer) {
      window.clearTimeout(scanTimer);
      scanTimer = 0;
    }
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
    const video = document.querySelector("#camera");
    if (video instanceof HTMLVideoElement) video.srcObject = null;
    const torch = document.querySelector("#torch");
    if (torch) torch.hidden = true;
  };
  const showResult = (value) => {
    const box = document.querySelector("#scan-result");
    const actions = document.querySelector("#scan-actions");
    const start = document.querySelector("#scan");
    if (box) {
      box.hidden = false;
      box.textContent = "";
      const p = document.createElement("p");
      const badge = document.createElement("span");
      badge.className = "status good";
      badge.textContent = "✓";
      const code = document.createElement("span");
      code.className = "call";
      code.textContent = value;
      p.append(badge, " Read ", code);
      box.appendChild(p);
    }
    if (actions) actions.hidden = false;
    if (start) start.hidden = true;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.frequency.value = 880; g.gain.value = 0.05;
      o.start(); setTimeout(() => { o.stop(); ctx.close(); }, 80);
    } catch {}
    if (navigator.vibrate) navigator.vibrate(50);
  };
  document.querySelector("#type-toggle")?.addEventListener("click", (event) => {
    event.preventDefault();
    const form = document.querySelector("#scan-form");
    if (!(form instanceof HTMLFormElement)) return;
    form.hidden = false;
    form.querySelector("#code")?.focus();
  });
  document.querySelector("#scan-another")?.addEventListener("click", () => {
    last = "";
    document.querySelector("#scan-result")?.setAttribute("hidden", "");
    document.querySelector("#scan-actions")?.setAttribute("hidden", "");
    const start = document.querySelector("#scan");
    if (start) start.hidden = false;
    status("Point at the barcode on the back of the book");
    void startCamera();
  });
  async function startCamera() {
    const video = document.querySelector("#camera");
    const input = document.querySelector("#code");
    const startBtn = document.querySelector("#scan");
    const torch = document.querySelector("#torch");
    if (!(video instanceof HTMLVideoElement) || !(input instanceof HTMLInputElement)) return;
    if (scanning) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      status(
        !window.isSecureContext
          ? "Camera scanning requires HTTPS. Open the site over HTTPS or type the code instead."
          : "This browser cannot open the camera. Type the code instead."
      );
      document.querySelector("#scan-form")?.removeAttribute("hidden");
      return;
    }
    scanning = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.muted = true;
    video.autoplay = true;

    // Start detector import and camera capture together so iOS Safari keeps the tap gesture.
    const detectorPromise = import("/scan-detector.js").then((mod) => mod.loadBarcodeDetector());
    status("Opening camera…");
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
    } catch {
      status("Camera permission is off. Turn it on in Settings, or type the code.");
      document.querySelector("#scan-form")?.removeAttribute("hidden");
      scanning = false;
      return;
    }
    video.srcObject = stream;
    try { await video.play(); } catch {
      status("Could not start the camera preview. Type the code instead.");
      stopCamera();
      document.querySelector("#scan-form")?.removeAttribute("hidden");
      return;
    }
    if (startBtn) startBtn.hidden = true;
    const track = stream.getVideoTracks()[0];
    const caps = track && track.getCapabilities ? track.getCapabilities() : {};
    if (torch instanceof HTMLElement) {
      if (caps.torch) {
        torch.hidden = false;
        torch.onclick = () => track.applyConstraints({ advanced: [{ torch: true }] }).catch(() => {});
      } else {
        torch.hidden = true;
      }
    }
    let Detector;
    try {
      status("Loading scanner…");
      Detector = await detectorPromise;
    } catch (err) {
      console.error("scan detector", err);
      const detail = err && err.message ? String(err.message) : "";
      status(
        /wasm|WebAssembly|CSP|compile|instantiate/i.test(detail)
          ? "Scanner engine failed to load. Type the code instead."
          : "Camera scanning is unavailable. Type the code instead."
      );
      stopCamera();
      document.querySelector("#scan-form")?.removeAttribute("hidden");
      return;
    }
    let detector;
    try { detector = new Detector({ formats }); }
    catch {
      status("Camera scanning is unavailable. Type the code instead.");
      stopCamera();
      document.querySelector("#scan-form")?.removeAttribute("hidden");
      return;
    }
    status("Point at the barcode on the back of the book");
    const tick = async () => {
      if (!video.srcObject || !scanning) { scanning = false; return; }
      let codes = [];
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        const scale = Math.min(1, 720 / video.videoWidth);
        const w = Math.max(1, Math.round(video.videoWidth * scale));
        const h = Math.max(1, Math.round(video.videoHeight * scale));
        if (frameCanvas.width !== w) frameCanvas.width = w;
        if (frameCanvas.height !== h) frameCanvas.height = h;
        const ctx = frameCanvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, w, h);
          try { codes = await detector.detect(frameCanvas); }
          catch (err) {
            const message = err && err.message ? String(err.message) : "";
            if (/unavailable|wasm|WebAssembly|CSP/i.test(message)) {
              status("Camera scanning is unavailable. Type the code instead.");
              stopCamera();
              return;
            }
            codes = [];
          }
        }
      }
      const value = codes[0] && codes[0].rawValue;
      const at = Date.now();
      if (value && (value !== last || at - lastAt > 2000)) {
        last = value;
        lastAt = at;
        input.value = value;
        showResult(value);
        stopCamera();
        if (input.form && !input.form.hidden) input.form.requestSubmit();
        else if (input.form) {
          input.form.hidden = false;
          input.form.requestSubmit();
        }
        return;
      }
      scanTimer = window.setTimeout(() => { void tick(); }, 150);
    };
    void tick();
  }
  document.querySelector("#scan")?.addEventListener("click", () => { void startCamera(); });
})();
`;
