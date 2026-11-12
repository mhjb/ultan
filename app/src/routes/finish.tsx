import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import { z } from "zod";
import { newToken, sha256 } from "../auth/tokens.ts";
import type { Database } from "../db/database.ts";
import { revisionStatement, setting, updateRecord } from "../db/queries.ts";
import { bibtex, ris, type CitationSource } from "../domain/citations.ts";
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
import { checkinBarcode } from "../services/circulation.ts";
import { searchNameAuthorities } from "../services/sru.ts";
import { csrfField, Layout } from "../web/layout.tsx";
import { MessagePage } from "../web/pages.tsx";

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
  "contact_email",
  "library_address",
  "opening_hours",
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
] as const;

export function registerFinish(
  app: Hono<{ Variables: Vars }>,
  db: Database,
  now: () => Date,
  options: { fetch?: typeof fetch; secureCookies?: boolean } = {},
): void {
  app.get("/search", (c) =>
    c.html(
      <Layout title="Advanced search" staff={c.get("staffRole") != null}>
        <h1>Advanced search</h1>
        <form action="/" method="get">
          <label>Title <input name="ti" /></label>
          <label>Author <input name="au" /></label>
          <label>Subject <input name="su" /></label>
          <label>ISBN <input name="isbn" /></label>
          <label>Call number <input name="cn" /></label>
          <button type="submit">Search</button>
        </form>
        <h2>Browse by class</h2>
        <p>
          {"ABCDEFGHJKLMNPQRSTUVZ".split("").map((letter) => (
            <a href={`/?lcc=${letter}`}> {letter}</a>
          ))}
        </p>
      </Layout>,
    ),
  );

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

  app.get("/account/scan", (c) => {
    if (c.get("patronId") == null) return c.redirect("/auth");
    return c.html(
      <Layout title="Scan" csrf={c.get("csrf")}>
        <h1>Scan</h1>
        <p>The camera is used only after you tap Scan. If it was refused, turn it back on in Settings.</p>
        <video id="camera" playsinline />
        <form method="get" action="/">
          <label>Barcode or ISBN <input id="code" name="q" /></label>
          <button type="button" id="scan">Scan</button>
          <button type="submit">Type it instead</button>
        </form>
        <p><button type="button" id="torch">Torch</button></p>
        <script src="/scan.js" />
      </Layout>,
    );
  });

  app.post("/account/push", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.text("Sign in required.", 401);
    const parsed = pushSubscriptionSchema.safeParse(c.get("form"));
    if (!parsed.success) return c.text("That form was not valid.", 400);
    await db.run(
      "insert into push_subscriptions (patron_id, endpoint, keys, user_agent, created_at) values (?, ?, ?, ?, ?)",
      [patronId, parsed.data.endpoint, JSON.stringify({ p256dh: parsed.data.p256dh, auth: parsed.data.auth }), "", now().toISOString()],
    );
    return c.redirect("/account");
  });

  app.post("/app/checkin", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.text("Sign in required.", 401);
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
    return c.html(<MessagePage title="Return" message={message} />);
  });

  app.post("/app/use", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.text("Sign in required.", 401);
    const item = await db.get<{ id: number }>("select id from items where barcode = ?", [z.string().min(1).parse(c.get("form").barcode)]);
    if (!item) return c.html(<MessagePage title="In library" message="That barcode is not in the catalogue." />, 400);
    await db.batch([
      { sql: "insert into local_uses (item_id, at, actor_type) values (?, ?, 'patron phone')", params: [item.id, now().toISOString()] },
      { sql: "insert into audit_log (at, actor_type, actor_id, action, item_id, patron_id, details) values (?, 'patron phone', ?, 'local-use', ?, ?, '{}')", params: [now().toISOString(), c.get("email"), item.id, patronId] },
    ]);
    return c.html(<MessagePage title="In library" message="Use recorded." />);
  });

  app.get("/kiosk/claim", async (c) => {
    const token = c.req.query("token") ?? "";
    const row = token
      ? await db.get<{ id: number }>("select id from kiosk_devices where token_hash = ? and revoked_at is null", [await sha256(token)])
      : undefined;
    if (!row) return c.text("This kiosk link is not valid.", 400);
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
      <Layout title="History" staff csrf={c.get("csrf")}>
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
    if (!revision?.before) return c.text("That version has no earlier record.", 400);
    await updateRecord(db, id, parseMarc(revision.before), { now: now().toISOString(), actor: c.get("email"), source: "restore" });
    return c.redirect(`/staff/records/${id}/history`);
  });

  app.get("/staff/changes", async (c) => changesPage(c, db, false));
  app.get("/staff/changes.csv", async (c) => changesPage(c, db, true));

  app.get("/staff/call-numbers", async (c) => {
    const rows = await db.all<{ id: number; record_id: number; barcode: string }>(
      `select id, record_id, barcode from items
       where trim(call_number) = ''
       order by barcode limit 100`,
    );
    return c.html(
      <Layout title="Needs an LC call number" staff>
        <h1>Needs an LC call number</h1>
        <ul>
          {rows.map((row) => (
            <li>
              <a href={`/staff/records/${row.record_id}`}>{row.barcode}</a>
            </li>
          ))}
        </ul>
      </Layout>,
    );
  });

  app.post("/staff/items/batch", async (c) => {
    const collection = z.string().max(40).parse(c.get("form").collection ?? "");
    const barcodes = (c.get("form").barcodes ?? "").split(/\s+/).map((barcode) => barcode.trim()).filter(Boolean);
    if (!collection || barcodes.length === 0) return c.text("That form was not valid.", 400);
    const batch = newToken();
    let changed = 0;
    for (const barcode of barcodes) {
      const item = await db.get<{ id: number; collection: string }>("select id, collection from items where barcode = ?", [barcode]);
      if (!item || item.collection === collection) continue;
      await db.batch([
        { sql: "update items set collection = ? where id = ?", params: [collection, item.id] },
        revisionStatement("items", String(item.id), "edit", "batch edit", c.get("email"), now().toISOString(), item.collection, collection, "", batch),
      ]);
      changed += 1;
    }
    return c.html(<MessagePage title="Batch edit" message={`Updated ${changed} copies.`} staff />);
  });

  app.post("/staff/authorities/merge", async (c) => {
    const winner = Number(c.get("form").winner);
    const loser = Number(c.get("form").loser);
    if (!winner || !loser || winner === loser) return c.text("That form was not valid.", 400);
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
    return c.redirect("/staff/authorities");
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
      <Layout title="Import a heading" staff csrf={c.get("csrf")}>
        <h1>Name Authority File</h1>
        <form action="/staff/authorities/import" method="get">
          <input type="search" name="q" value={query} />
          <button type="submit">Search</button>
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
      <Layout title="Topics" staff csrf={c.get("csrf")}>
        <h1>Topics</h1>
        <p>$2 {vocabularyCode("lcsh") || "lcsh"} is the default. Local topics use $2 {vocabularyCode("local")}.</p>
        <form method="post" action="/staff/topics/backfill">{csrfField(c.get("csrf"))}<button type="submit">Queue records with no subjects</button></form>
        <h2>Review</h2>
        <ul>
          {queue.map((row) => (
            <li>
              Record {row.record_id}: {row.heading} ({row.source})
              <form method="post" action={`/staff/topics/${row.id}/approve`}>
                {csrfField(c.get("csrf"))}
                <input name="heading" value={row.heading === "Needs a subject" ? "" : row.heading} />
                <button type="submit">Approve</button>
              </form>
            </li>
          ))}
        </ul>
        <h2>Usage</h2>
        <ul>{rows.map((row) => <li><a href={`/topics/${encodeURIComponent(row.heading)}`}>{row.heading}</a> ({row.n})</li>)}</ul>
        {dupes.length > 0 ? <p>Near duplicates: {dupes.map((group) => group.headingNorm).join(", ")}</p> : null}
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
    if (!row) return c.text("Suggestion not found.", 404);
    const heading = z.string().min(1).max(300).parse(c.get("form").heading);
    const auto = (await setting(db, "auto_lc_subjects")) === "1";
    if (!suggestionMayApply({ status: "approved", source: row.source, autoLc: auto }) && row.status !== "pending") {
      return c.text("That suggestion is closed.", 400);
    }
    const existing = await db.get<{ marc: string }>("select marc from records where id = ?", [row.record_id]);
    if (!existing) return c.text("Record not found.", 404);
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
      <Layout title="Lists" staff csrf={c.get("csrf")}>
        <h1>Lists</h1>
        <form method="post" action="/staff/lists">{csrfField(c.get("csrf"))}<label>Name <input name="name" required /></label><button type="submit">Create</button></form>
        <ul>{lists.map((list) => <li><a href={`/staff/lists/${list.id}`}>{list.name}</a></li>)}</ul>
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
    if (!list) return c.text("List not found.", 404);
    const records = await db.all<{ id: number; title: string }>(
      `select r.id, r.title from list_entries e join records r on r.id = e.record_id where e.list_id = ? order by e.position, r.title_sort`,
      [id],
    );
    return c.html(
      <Layout title={list.name} staff csrf={c.get("csrf")}>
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
    return c.html(
      <Layout title="Reports" staff>
        <h1>Reports</h1>
        <form method="get"><label>Branch <input name="branch" value={branch} /></label><button type="submit">Filter</button></form>
        <p><a href={`/staff/reports?format=csv${branch ? `&branch=${encodeURIComponent(branch)}` : ""}`}>Download counts</a></p>
        <ul>{counts.map((row) => <li>{row.item_type}: {row.n}</li>)}</ul>
        <h2>Loans per month</h2>
        <ul>{months.map((row) => <li>{row.month}: {row.n}</li>)}</ul>
        <h2>Expiring soon</h2>
        <ul>{expiring.map((row) => <li class="call">{row.card_number} {row.expiry}</li>)}</ul>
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
    const body = [
      "kind,label,count",
      ...searches.map((row) => `search,${row.label},${row.count}`),
      ...zeros.map((row) => `zero,${row.label},${row.count}`),
      ...channels.map((row) => `channel,${row.channel},${row.n}`),
    ].join("\n");
    if (c.req.query("format") === "csv") return c.text(body, 200, { "content-type": "text/csv; charset=utf-8" });
    return c.html(
      <Layout title="Analytics" staff>
        <h1>Analytics</h1>
        <p><a href="/staff/analytics?format=csv">Download CSV</a></p>
        <h2>Searches</h2>
        <ul>{searches.map((row) => <li>{row.label} ({row.count})</li>)}</ul>
        <h2>No results</h2>
        <ul>{zeros.map((row) => <li>{row.label} ({row.count})</li>)}</ul>
        <h2>Loans by channel</h2>
        <ul>{channels.map((row) => <li>{row.channel}: {row.n}</li>)}</ul>
      </Layout>,
    );
  });

  app.get("/staff/settings", async (c) => {
    const rows = await db.all<{ key: string; value: string }>("select key, value from settings order by key");
    return c.html(
      <Layout title="Settings" staff csrf={c.get("csrf")}>
        <h1>Settings</h1>
        <form method="post" action="/staff/settings">
          {csrfField(c.get("csrf"))}
          <label>Key <input name="key" required /></label>
          <label>Value <input name="value" /></label>
          <button type="submit">Save</button>
        </form>
        <ul>{rows.map((row) => <li>{row.key}: {row.value}</li>)}</ul>
      </Layout>,
    );
  });

  app.post("/staff/settings", async (c) => {
    const key = z.string().min(1).max(40).parse(c.get("form").key);
    if (settingIsSecret(key) || !(SETTING_KEYS as readonly string[]).includes(key)) {
      return c.text("That setting is not editable here.", 400);
    }
    const value = z.string().max(2000).parse(c.get("form").value ?? "");
    if (key === "analytics_token" && value && !analyticsToken(value)) return c.text("That token is not valid.", 400);
    await db.run("insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, value]);
    return c.redirect("/staff/settings");
  });

  app.get("/staff/users", async (c) => {
    const rows = await db.all<{ email: string; role: string; branch_code: string | null; active: number }>(
      "select email, role, branch_code, active from staff_users order by email",
    );
    const devices = await db.all<{ id: number; name: string; revoked_at: string | null }>("select id, name, revoked_at from kiosk_devices order by id");
    return c.html(
      <Layout title="Staff" staff csrf={c.get("csrf")}>
        <h1>Staff accounts</h1>
        <form method="post" action="/staff/users">
          {csrfField(c.get("csrf"))}
          <label>Email <input type="email" name="email" required /></label>
          <label>Role <select name="role"><option>staff</option><option>admin</option></select></label>
          <label>Branch limit <input name="branch" /></label>
          <button type="submit">Save</button>
        </form>
        <ul>{rows.map((row) => <li>{row.email} {row.role} {row.branch_code ?? "all branches"} {row.active ? "" : "(inactive)"}</li>)}</ul>
        <h2>Kiosks</h2>
        <form method="post" action="/staff/kiosks">
          {csrfField(c.get("csrf"))}
          <label>Name <input name="name" required /></label>
          <label>Branch <input name="branch" /></label>
          <button type="submit">Register a kiosk</button>
        </form>
        <ul>
          {devices.map((device) => (
            <li>
              {device.name} {device.revoked_at ? "revoked" : "active"}
              <form method="post" action={`/staff/kiosks/${device.id}/revoke`}>{csrfField(c.get("csrf"))}<button type="submit">Revoke</button></form>
            </li>
          ))}
        </ul>
      </Layout>,
    );
  });

  app.post("/staff/users", async (c) => {
    if (c.get("staffRole") !== "admin") return c.text("An admin has to do that.", 403);
    const email = z.string().email().parse(c.get("form").email).toLowerCase();
    const role = z.enum(["admin", "staff"]).parse(c.get("form").role);
    const branch = (c.get("form").branch ?? "").trim();
    if (branch && !kohaCodeOk(branch)) return c.text("Branch codes are short and upper case.", 400);
    await db.run(
      `insert into staff_users (email, name, role, active, branch_code) values (?, '', ?, 1, ?)
       on conflict(email) do update set role = excluded.role, branch_code = excluded.branch_code, active = 1`,
      [email, role, branch || null],
    );
    return c.redirect("/staff/users");
  });

  app.post("/staff/kiosks", async (c) => {
    if (c.get("staffRole") !== "admin") return c.text("An admin has to do that.", 403);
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
    if (c.get("staffRole") !== "admin") return c.text("An admin has to do that.", 403);
    await db.run("update kiosk_devices set revoked_at = ? where id = ?", [now().toISOString(), Number(c.req.param("id"))]);
    return c.redirect("/staff/users");
  });

  app.get("/staff/notices/template", async (c) => {
    const template = await db.get<{ subject: string; body: string }>("select subject, body from notice_templates where kind = 'digest'");
    const failed = await db.get<{ n: number }>("select count(*) as n from notices where status = 'failed'");
    return c.html(
      <Layout title="Notice template" staff csrf={c.get("csrf")}>
        <h1>Notice template</h1>
        <p>{failed?.n ?? 0} failed sends are on the dashboard.</p>
        <form method="post" action="/staff/notices/template">
          {csrfField(c.get("csrf"))}
          <label>Subject <input name="subject" value={template?.subject ?? ""} /></label>
          <label>Body <textarea name="body" rows={8}>{template?.body ?? "{{patron.first_name}}\n{{#items}}{{item.title}}\n{{/items}}"}</textarea></label>
          <button type="submit">Save</button>
        </form>
      </Layout>,
    );
  });

  app.post("/staff/notices/template", async (c) => {
    if (c.get("staffRole") !== "admin") return c.text("An admin has to do that.", 403);
    const subject = z.string().min(1).max(200).parse(c.get("form").subject);
    const body = z.string().min(1).max(4000).parse(c.get("form").body);
    await db.run(
      "insert into notice_templates (kind, subject, body) values ('digest', ?, ?) on conflict(kind) do update set subject = excluded.subject, body = excluded.body",
      [subject, body],
    );
    return c.redirect("/staff/notices/template");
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
      <Layout title="Test print" staff>
        <h1>Test print</h1>
        <form method="post" action="/staff/labels/templates">
          {csrfField(c.get("csrf"))}
          <label>Template name <input name="name" /></label>
          <label>Width mm <input name="width" value="20" /></label>
          <label>Height mm <input name="height" value="40" /></label>
          <button type="submit">Save template</button>
        </form>
        <ul>{saved.map((profile) => <li>{profile.name}</li>)}</ul>
        <p>The attached printer still needs a real spine and barcode before this becomes the default.</p>
        <div class="ruler" style="position:relative;height:6mm">{Array.from({ length: 21 }, (_item, mm) => <i style={`left:${mm}mm`} />)}</div>
        <p>{row.length} labels in this row, {row[0]?.widthMm} mm wide.</p>
      </Layout>,
    );
  });

  app.post("/staff/labels/queue", async (c) => {
    const item = await db.get<{ id: number }>("select id from items where barcode = ?", [z.string().min(1).parse(c.get("form").barcode)]);
    if (!item) return c.text("That barcode is not in the catalogue.", 400);
    await db.run("insert into label_queue (item_id, kind, added_at) values (?, 'pair', ?)", [item.id, now().toISOString()]);
    return c.redirect("/staff/labels");
  });

  app.post("/staff/labels/queue/:id/done", async (c) => {
    await db.run("delete from label_queue where id = ?", [Number(c.req.param("id"))]);
    return c.redirect("/staff/labels");
  });

  app.get("/staff/koha", (c) =>
    c.html(
      <Layout title="Koha consumers" staff>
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
  return c.text(body, 200, { "content-type": `${type}; charset=utf-8` });
}

async function changesPage(c: { req: { query(name: string): string | undefined }; html: (body: unknown) => Response | Promise<Response>; text: (body: string, status?: number, headers?: Record<string, string>) => Response | Promise<Response> }, db: Database, csv: boolean) {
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
    <Layout title="Catalogue changes" staff>
      <h1>Catalogue changes</h1>
      <p><a href="/staff/changes.csv">Download CSV</a></p>
      <ul>{summary.map((row) => <li>{row.actor}: {row.added} added, {row.edited} edited, {row.deleted} deleted</li>)}</ul>
      <ul>{rows.map((row) => <li>{row.at.slice(0, 16)} {row.actor} {row.action} {row.entity_type} {row.entity_id} {row.batch_id ? `(batch ${row.batch_id})` : ""}</li>)}</ul>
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
  const idleMs = 120000;
  let timer = 0;
  const reset = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => { location.href = "/kiosk"; }, idleMs);
  };
  ["pointerdown", "keydown"].forEach((name) => addEventListener(name, reset));
  reset();
  document.querySelectorAll("[data-key]").forEach((button) => {
    button.addEventListener("click", () => {
      const input = document.querySelector("#kiosk-q");
      if (!(input instanceof HTMLInputElement)) return;
      const key = button.getAttribute("data-key") || "";
      input.value = key === "back" ? input.value.slice(0, -1) : input.value + key;
      input.focus();
    });
  });
})();
`;

const SW_JS = `const VERSION = "library-shell-1";
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll([
    "/", "/site.css", "/house-tokens.css", "/account", "/app",
    "/vendor/barcode-detector.js", "/vendor/zxing-exported.js", "/vendor/zxing_reader.wasm",
  ])));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key)))));
});
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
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
  document.querySelector("#scan")?.addEventListener("click", async () => {
    const video = document.querySelector("#camera");
    const input = document.querySelector("#code");
    if (!video || !input) return;
    let Detector = window.BarcodeDetector;
    if (!Detector) {
      try { Detector = (await import("/vendor/barcode-detector.js")).BarcodeDetector; }
      catch { input.focus(); return; }
    }
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    video.srcObject = stream;
    await video.play();
    const track = stream.getVideoTracks()[0];
    document.querySelector("#torch")?.addEventListener("click", () => {
      track.applyConstraints({ advanced: [{ torch: true }] }).catch(() => {});
    });
    const detector = new Detector({ formats });
    const tick = async () => {
      const codes = await detector.detect(video).catch(() => []);
      const value = codes[0] && codes[0].rawValue;
      const at = Date.now();
      if (value && (value !== last || at - lastAt > 2000)) {
        last = value;
        lastAt = at;
        input.value = value;
        if (input.form) input.form.requestSubmit();
      }
      if (video.srcObject) requestAnimationFrame(() => { void tick(); });
    };
    void tick();
  });
})();
`;
