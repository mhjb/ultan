import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { exchangeGoogleCode, type GoogleProfile } from "./auth/google.ts";
import { buildGoogleAuthorizeUrl, newToken, pkceChallenge, safeEqual, sha256 } from "./auth/tokens.ts";
import { spineLines } from "./domain/call-number.ts";
import { nextItemBarcode } from "./domain/items.ts";
import { queuePosition } from "./domain/holds.ts";
import { ownershipTemplate, resolveTemplate, spineTemplate, toLabelHtml, toZpl } from "./domain/labels.ts";
import { extractRecord, marcFromQuickForm, overlayMarc, type MarcRecord } from "./domain/marc.ts";
import { googleNameFill, loanIdsToAnonymise, nextCardNumber, patronPhotoKey, registrationIsApproved } from "./domain/patrons.ts";
import type { Database } from "./db/database.ts";
import { identity, insertItem, insertRecord, setting, updateRecord } from "./db/queries.ts";
import { withLibraryIdentity } from "./lib/brand.ts";
import { cancelHold, checkinBarcode, checkoutBarcode, placeHold, recordHoldQueue, renewLoan, setItemLost } from "./services/circulation.ts";
import { recordPage, searchRecords } from "./services/search.ts";
import { csrfField, Layout } from "./web/layout.tsx";
import { dumpDatabase } from "./jobs/backup.ts";
import { previewNotices } from "./jobs/notices.ts";
import { fetchGooglePicture } from "./services/patron-photo.ts";
import { searchLibraryOfCongress } from "./services/sru.ts";
import type { ObjectBucket } from "./storage.ts";
import { AccountPage, HomePage, MessagePage, PatronEditPage, PatronListPage, RecordPage, RegisterPage, StaffHome, type PatronFields } from "./web/pages.tsx";

export type AppOptions = {
  now?: () => Date;
  googleClientId?: string;
  googleClientSecret?: string;
  googleExchange?: (input: { code: string; verifier: string; redirectUri: string }) => Promise<GoogleProfile | null>;
  fetch?: typeof fetch;
  bootstrapAdminEmail?: string;
  secureCookies?: boolean;
  bucket?: ObjectBucket;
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

async function resolvePatron(db: Database, raw: string): Promise<number | null> {
  const query = raw.trim();
  if (!query) return null;
  if (/^\d+$/.test(query)) {
    const byId = await db.get<{ id: number }>("select id from patrons where id = ? and anonymised_at is null", [Number(query)]);
    if (byId) return byId.id;
  }
  const byCard = await db.get<{ id: number }>("select id from patrons where card_number = ? and anonymised_at is null", [query]);
  if (byCard) return byCard.id;
  const lowered = query.toLowerCase();
  const byEmail = await db.all<{ id: number }>("select id from patrons where lower(email) = ? and anonymised_at is null", [lowered]);
  if (byEmail.length === 1) return byEmail[0]!.id;
  const byName = await db.all<{ id: number }>(
    `select id from patrons where anonymised_at is null and (
       lower(surname) = ? or lower(first_name) = ? or lower(first_name || ' ' || surname) = ? or lower(surname || ', ' || first_name) = ?
     ) limit 2`,
    [lowered, lowered, lowered, lowered],
  );
  return byName.length === 1 ? byName[0]!.id : null;
}

const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

async function photoResponse(bucket: ObjectBucket | undefined, key: string | null | undefined): Promise<Response> {
  if (!bucket || !key) return new Response("No profile image.", { status: 404 });
  const object = await bucket.get(key);
  const contentType = object?.httpMetadata?.contentType ?? "";
  if (!object || !PHOTO_TYPES.has(contentType)) return new Response("No profile image.", { status: 404 });
  return new Response(await object.arrayBuffer(), {
    headers: { "content-type": contentType, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" },
  });
}

type Vars = {
  csrf: string;
  email: string;
  patronId: number | null;
  staffRole: string | null;
  sessionHash: string;
  form: Record<string, string>;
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
  return db.get<PatronFields & { id: number; card_number: string; anonymised_at: string | null; photo_key: string | null }>(
    `select id, card_number, surname, first_name, preferred_name, category, email, phone,
            coalesce(expiry, '') as expiry, staff_note, restriction_note, coalesce(restricted_until, '') as restricted_until,
            phone_circ_enabled, anonymised_at, photo_key, status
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
  const now = () => options.now?.() ?? new Date();

  app.use("*", async (c, next) => {
    const library = await identity(db);
    if (options.bootstrapAdminEmail) {
      const existing = await db.get<{ n: number }>("select count(*) as n from staff_users");
      if ((existing?.n ?? 0) === 0) {
        await db.run("insert into staff_users (email, name, role, active) values (?, ?, 'admin', 1)", [
          options.bootstrapAdminEmail.toLowerCase(),
          "Admin",
        ]);
      }
    }
    return withLibraryIdentity(library.name, library.shortName, () => next());
  });

  app.use("*", async (c, next) => {
    const raw = getCookie(c, COOKIE);
    let session = raw
      ? await db.get<SessionRow>("select * from sessions where id_hash = ? and expires_at > ?", [
          await sha256(raw),
          now().toISOString(),
        ])
      : undefined;
    let issued = raw;
    if (!session) {
      issued = newToken();
      const csrf = newToken();
      const hash = await sha256(issued);
      const created = now();
      const expires = new Date(created.getTime() + 12 * 60 * 60 * 1000);
      await db.run(
        "insert into sessions (id_hash, email, csrf_token, expires_at, created_at) values (?, '', ?, ?, ?)",
        [hash, csrf, expires.toISOString(), created.toISOString()],
      );
      session = {
        id_hash: hash,
        email: "",
        patron_id: null,
        staff_role: null,
        csrf_token: csrf,
        expires_at: expires.toISOString(),
        oauth_state: null,
        oauth_verifier: null,
      };
      setCookie(c, COOKIE, issued, { httpOnly: true, sameSite: "Lax", path: "/", secure: options.secureCookies ?? false });
    }
    c.set("csrf", session.csrf_token);
    c.set("email", session.email);
    c.set("patronId", session.patron_id);
    c.set("staffRole", session.staff_role);
    c.set("sessionHash", session.id_hash);
    c.set("form", {});
    await next();
  });

  app.use("*", async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    const parsed = await c.req.parseBody().catch(() => ({}));
    const form: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") form[key] = value;
    }
    c.set("form", form);
    const token = c.req.header("x-csrf-token") || form.csrf || "";
    if (!safeEqual(token, c.get("csrf"))) {
      return c.text("The form token did not match. Reload the page and try again.", 403);
    }
    return next();
  });

  app.use("*", async (c, next) => {
    const path = c.req.path;
    if (path === "/staff" || path.startsWith("/staff/")) {
      if (!c.get("staffRole")) return c.text("Staff sign-in required.", 401);
    }
    return next();
  });

  app.get("/", async (c) => {
    const query = z.string().max(200).catch("").parse(c.req.query("q") ?? "");
    const branch = c.req.query("branch") || undefined;
    const result = await searchRecords(db, query, { branch, sort: c.req.query("sort") });
    if ((result.parsed.kind === "isbn" || result.parsed.kind === "barcode") && result.hits.length === 1) {
      return c.redirect(`/records/${result.hits[0]!.id}`);
    }
    return c.html(<HomePage query={query} hits={result.hits} facets={result.facets} staff={c.get("staffRole") != null} />);
  });

  app.get("/records/:id", async (c) => {
    const page = await recordPage(db, Number(c.req.param("id")));
    if (!page) return c.text("Record not found.", 404);
    return c.html(
      <RecordPage
        record={page.record}
        holdings={page.holdings}
        csrf={c.get("csrf")}
        staff={c.get("staffRole") != null}
        signedIn={c.get("patronId") != null}
      />,
    );
  });

  app.get("/bib/:id", async (c) => {
    const row = await db.get<{ id: number }>("select id from records where koha_biblionumber = ?", [
      Number(c.req.param("id")),
    ]);
    if (!row) return c.text("Record not found.", 404);
    return c.redirect(`/records/${row.id}`);
  });

  app.get("/cgi-bin/koha/opac-detail.pl", async (c) => {
    const id = c.req.query("biblionumber");
    return c.redirect(id ? `/bib/${id}` : "/");
  });

  app.get("/isbn/:isbn", async (c) => {
    const result = await searchRecords(db, c.req.param("isbn"), {});
    if (result.hits[0]) return c.redirect(`/records/${result.hits[0].id}`);
    return c.text("No record for that ISBN.", 404);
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
    return c.html(<MessagePage title="Hold" message={`Hold placed. Queue position ${result.position}.`} />);
  });

  app.get("/auth", (c) => {
    return c.html(
      <Layout title="Sign in" csrf={c.get("csrf")}>
        <h1>Sign in</h1>
        {options.googleClientId ? <p><a href="/auth/google">Sign in with Google</a></p> : <p>Google sign-in is not configured yet. Use an emailed link.</p>}
        <form method="post" action="/auth/email">
          {csrfField(c.get("csrf"))}
          <label>Email <input type="email" name="email" required /></label>
          <button type="submit">Email me a link</button>
        </form>
      </Layout>,
    );
  });

  app.post("/auth/email", async (c) => {
    const email = z.string().email().parse(c.get("form").email).toLowerCase();
    const token = newToken();
    const expires = new Date(now().getTime() + 30 * 60 * 1000);
    await db.run("insert into login_tokens (token_hash, email, expires_at) values (?, ?, ?)", [
      await sha256(token),
      email,
      expires.toISOString(),
    ]);
    return c.html(
      <MessagePage
        title="Check your email"
        message="If that address can borrow, a sign-in link is waiting. Sending mail needs the email service, which is not connected in this build."
      />,
    );
  });

  app.get("/auth/link/:token", async (c) => {
    const row = await db.get<{ email: string }>(
      "select email from login_tokens where token_hash = ? and used_at is null and expires_at > ?",
      [await sha256(c.req.param("token")), now().toISOString()],
    );
    if (!row) return c.text("That link has expired.", 400);
    await db.run("update login_tokens set used_at = ? where token_hash = ?", [now().toISOString(), await sha256(c.req.param("token"))]);
    const patron = await db.get<{ id: number }>("select id from patrons where lower(email) = ?", [row.email]);
    const staff = await db.get<{ role: string }>("select role from staff_users where email = ? and active = 1", [row.email]);
    const hours = staff ? 12 : 24 * 30;
    const expires = new Date(now().getTime() + hours * 60 * 60 * 1000);
    await db.run(
      "update sessions set email = ?, patron_id = ?, staff_role = ?, expires_at = ? where id_hash = ?",
      [row.email, patron?.id ?? null, staff?.role ?? null, expires.toISOString(), c.get("sessionHash")],
    );
    return c.redirect(staff ? "/staff" : "/account");
  });

  app.get("/auth/google", async (c) => {
    if (!options.googleClientId) return c.text("Google sign-in is not configured.", 404);
    const state = newToken();
    const verifier = newToken();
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
    if (!code || !pending?.oauth_state || !pending.oauth_verifier || !safeEqual(state, pending.oauth_state)) {
      return c.text("That Google sign-in could not be confirmed. Start again from the sign-in page.", 400);
    }
    const redirectUri = new URL("/auth/google/callback", c.req.url).toString();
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
    if (!profile) return c.text("Google did not confirm that sign-in. Start again from the sign-in page.", 400);
    const signedIn = await linkGoogleProfile(db, profile, c.get("sessionHash"), now(), { bucket: options.bucket, fetch: options.fetch });
    if (signedIn === "register") {
      await db.run("update sessions set email = ? where id_hash = ?", [profile.email, c.get("sessionHash")]);
      const params = new URLSearchParams({ email: profile.email, given: profile.givenName, family: profile.familyName });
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
    const loans = await db.all<{ id: number; title: string; due_at: string; barcode: string }>(
      `select l.id, r.title, l.due_at, i.barcode
       from loans l join items i on i.id = l.item_id join records r on r.id = i.record_id
       where l.patron_id = ? and l.returned_at is null order by l.due_at`,
      [patronId],
    );
    const history = await db.all<{ title: string; due_at: string; returned_at: string }>(
      `select r.title, l.due_at, l.returned_at as returned_at
       from loans l join items i on i.id = l.item_id join records r on r.id = i.record_id
       where l.patron_id = ? and l.returned_at is not null order by l.returned_at desc limit 50`,
      [patronId],
    );
    const holdRows = await db.all<{ id: number; title: string; status: string; record_id: number }>(
      `select h.id, r.title, h.status, h.record_id
       from holds h join records r on r.id = h.record_id
       where h.patron_id = ? and h.status in ('queued', 'waiting') order by h.placed_at`,
      [patronId],
    );
    const holds = [];
    for (const hold of holdRows) {
      const queue = await recordHoldQueue(db, hold.record_id);
      const position = queuePosition(queue, hold.id);
      holds.push({ id: hold.id, title: hold.title, status: hold.status, position: position ? `position ${position}` : "" });
    }
    const patron = await db.get<{ photo_key: string | null; preferred_name: string; phone: string; email: string }>(
      "select photo_key, preferred_name, phone, email from patrons where id = ?",
      [patronId],
    );
    return c.html(
      <AccountPage
        csrf={c.get("csrf")}
        staff={c.get("staffRole") != null}
        photo={Boolean(patron?.photo_key)}
        loans={loans}
        history={history}
        holds={holds}
        contact={{ preferred_name: patron?.preferred_name ?? "", phone: patron?.phone ?? "", email: patron?.email ?? "" }}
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
    if (patronId == null) return c.text("Sign in required.", 401);
    const barcode = z.string().min(1).parse(c.get("form").barcode);
    const result = await checkoutBarcode(db, { patronId, barcode, channel: "phone", actor: c.get("email"), now: now() });
    if (!result.ok) return c.html(<MessagePage title="Check out" message={result.message} />, 400);
    return c.html(<MessagePage title="Check out" message={`Due ${result.dueAt.slice(0, 10)}.`} />);
  });

  app.get("/account/photo", async (c) => {
    const patronId = c.get("patronId");
    if (patronId == null) return c.text("Sign in required.", 401);
    const patron = await db.get<{ photo_key: string | null }>("select photo_key from patrons where id = ? and anonymised_at is null", [patronId]);
    return photoResponse(options.bucket, patron?.photo_key);
  });

  app.get("/staff", async (c) => {
    const pending = await db.get<{ n: number }>("select count(*) as n from patrons where status = 'pending'");
    return c.html(<StaffHome csrf={c.get("csrf")} pending={pending?.n ?? 0} />);
  });

  app.get("/staff/patrons", async (c) => {
    const query = (c.req.query("q") ?? "").trim();
    const status = c.req.query("status") === "pending" ? "pending" : "";
    if (query) {
      const exact = await db.get<{ id: number }>("select id from patrons where card_number = ? and anonymised_at is null", [query]);
      if (exact) return c.redirect(`/staff/patrons/${exact.id}`);
    }
    const like = `%${query.toLowerCase()}%`;
    const patrons = await db.all<{ id: number; card_number: string; surname: string; first_name: string; email: string; category: string; photo_key: string | null }>(
      query
        ? `select id, card_number, surname, first_name, email, category, photo_key from patrons
           where anonymised_at is null and (lower(surname) like ? or lower(first_name) like ? or lower(preferred_name) like ? or lower(email) like ? or card_number = ?)
           order by surname, first_name limit 50`
        : `select id, card_number, surname, first_name, email, category, photo_key from patrons
           where anonymised_at is null ${status ? "and status = 'pending'" : ""} order by surname, first_name limit 50`,
      query ? [like, like, like, like, query] : [],
    );
    return c.html(<PatronListPage query={query} patrons={patrons} />);
  });

  app.get("/staff/patrons/new", async (c) => {
    const categories = await patronCategories(db);
    return c.html(<PatronEditPage patron={emptyPatron(categories[0]?.code ?? "COMMUNITY")} categories={categories} loans={[]} csrf={c.get("csrf")} canAnonymise={false} />);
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
    if (!patron) return c.text("Borrower not found.", 404);
    const categories = await patronCategories(db);
    const loans = await patronLoans(db, patron.id);
    const open = loans.some((loan) => loan.returned_at == null);
    return c.html(<PatronEditPage patron={patron} categories={categories} loans={loans} csrf={c.get("csrf")} canAnonymise={!open && patron.anonymised_at == null} />);
  });

  app.post("/staff/patrons/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const fields = patronInput(c.get("form"));
    await db.run(
      `update patrons set surname = ?, first_name = ?, preferred_name = ?, category = ?, email = ?, phone = ?, expiry = ?, staff_note = ?, restriction_note = ?, restricted_until = ?, phone_circ_enabled = ?
       where id = ?`,
      [fields.surname, fields.first_name, fields.preferred_name, fields.category, fields.email, fields.phone, fields.expiry || null, fields.staff_note, fields.restriction_note, fields.restricted_until || null, fields.phone_circ_enabled, id],
    );
    return c.redirect(`/staff/patrons/${id}`);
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

  app.get("/staff/copy", async (c) => {
    const query = c.req.query("q") ?? "";
    let hits: Awaited<ReturnType<typeof searchLibraryOfCongress>> = [];
    let failure = "";
    if (query) {
      try {
        hits = await searchLibraryOfCongress(query);
      } catch (error) {
        failure = error instanceof Error ? error.message : "The lookup failed.";
      }
    }
    return c.html(
      <Layout title="Copy a record" staff csrf={c.get("csrf")}>
        <h1>Copy a record</h1>
        <form class="search" action="/staff/copy" method="get">
          <input type="search" name="q" value={query} placeholder="ISBN or title" />
          <button type="submit">Search Library of Congress</button>
        </form>
        {failure ? <p class="banner">{failure}</p> : null}
        <ul class="hits">
          {hits.map((hit) => (
            <li>
              <span>{hit.title}</span>
              <span class="muted">{hit.author}</span>
              <form method="post" action="/staff/copy">
                {csrfField(c.get("csrf"))}
                <input type="hidden" name="marc" value={JSON.stringify(hit.marc)} />
                <button type="submit">Import</button>
              </form>
            </li>
          ))}
        </ul>
      </Layout>,
    );
  });

  app.post("/staff/copy", async (c) => {
    const marc = parseMarc(c.get("form").marc ?? "");
    if (!marc) return c.text("That form was not valid.", 400);
    const recordId = Number(c.get("form").record || "0");
    if (recordId > 0) {
      const existing = await db.get<{ marc: string }>("select marc from records where id = ?", [recordId]);
      if (!existing) return c.text("Record not found.", 404);
      const local = JSON.parse(existing.marc) as MarcRecord;
      await updateRecord(db, recordId, overlayMarc(local, marc), { now: now().toISOString(), actor: c.get("email"), source: "copy cataloguing" });
      return c.redirect(`/staff/records/${recordId}`);
    }
    const id = await insertRecord(db, marc, { now: now().toISOString(), actor: c.get("email"), source: "copy cataloguing" });
    return c.redirect(`/staff/records/${id}`);
  });

  app.post("/staff/backup", async (c) => {
    if (!options.bucket) return c.text("Backup storage is not configured.", 404);
    let payload: string;
    try {
      payload = await dumpDatabase(db);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The backup failed.";
      return c.html(<MessagePage title="Backup" message={message} staff />, 500);
    }
    const key = `backups/${now().toISOString().replaceAll(":", "-")}.json`;
    await options.bucket.put(key, payload);
    return c.html(<MessagePage title="Backup" message={`Saved ${key}.`} staff />);
  });

  app.get("/staff/checkout", (c) =>
    c.html(
      <Layout title="Check out" staff csrf={c.get("csrf")}>
        <h1>Check out</h1>
        <form method="post" action="/staff/checkout">
          {csrfField(c.get("csrf"))}
          <label>Borrower id <input name="patron" required /></label>
          <label>Barcode <input name="barcode" required autofocus /></label>
          <label>Override <input type="checkbox" name="override" value="1" /></label>
          <button type="submit">Check out</button>
        </form>
      </Layout>,
    ),
  );

  app.post("/staff/checkout", async (c) => {
    const form = c.get("form");
    const patronId = await resolvePatron(db, form.patron ?? "");
    if (patronId == null) {
      return c.html(<MessagePage title="Check out" message="No single borrower matches that name, card, or email." staff />, 400);
    }
    const barcode = z.string().min(1).parse(form.barcode);
    const result = await checkoutBarcode(db, {
      patronId,
      barcode,
      channel: "desk",
      actor: c.get("email"),
      now: now(),
      staffOverride: form.override === "1",
    });
    const tone = result.ok ? "banner" : "error";
    const message = result.ok ? `Due ${result.dueAt.slice(0, 10)}.` : result.message;
    return c.html(
      <Layout title="Check out" staff csrf={c.get("csrf")}>
        <p class={tone}>{message}</p>
        <form method="post" action="/staff/checkout">
          {csrfField(c.get("csrf"))}
          <input type="hidden" name="patron" value={String(patronId)} />
          <label>Barcode <input name="barcode" required autofocus /></label>
          <label>Override <input type="checkbox" name="override" value="1" /></label>
          <button type="submit">Check out</button>
        </form>
      </Layout>,
      result.ok ? 200 : 400,
    );
  });

  app.get("/staff/checkin", (c) =>
    c.html(
      <Layout title="Check in" staff csrf={c.get("csrf")}>
        <h1>Check in</h1>
        <form method="post" action="/staff/checkin">
          {csrfField(c.get("csrf"))}
          <label>Branch <input name="branch" required /></label>
          <label>Barcode <input name="barcode" required /></label>
          <button type="submit">Check in</button>
        </form>
      </Layout>,
    ),
  );

  app.post("/staff/checkin", async (c) => {
    const form = c.get("form");
    const result = await checkinBarcode(db, {
      barcode: z.string().min(1).parse(form.barcode),
      branch: z.string().min(1).max(20).parse(form.branch),
      actor: c.get("email"),
      now: now(),
      channel: "desk",
    });
    return c.html(<MessagePage title="Check in" message={result.ok ? result.message : result.message} staff />, result.ok ? 200 : 400);
  });

  app.get("/staff/records/new", (c) =>
    c.html(
      <Layout title="New record" staff csrf={c.get("csrf")}>
        <h1>New record</h1>
        <form method="post" action="/staff/records">
          {csrfField(c.get("csrf"))}
          <label>Title <input name="title" required /></label>
          <label>Author <input name="author" /></label>
          <label>ISBN <input name="isbn" /></label>
          <label>LC class <input name="lcClass" /></label>
          <label>Cutter <input name="lcCutter" /></label>
          <label>Barcode <input name="barcode" required /></label>
          <label>Home branch <input name="branch" required /></label>
          <label>Item type <input name="itemType" value="BOOK" /></label>
          <button type="submit">Save</button>
        </form>
      </Layout>,
    ),
  );

  app.post("/staff/records", async (c) => {
    const form = c.get("form");
    const title = z.string().min(1).parse(form.title);
    const marc = marcFromQuickForm({
      title,
      author: form.author ?? "",
      isbn: form.isbn ?? "",
      edition: "",
      publisher: "",
      pubYear: "",
      extent: "",
      series: "",
      note: "",
      summary: "",
      subjects: [],
      lcClass: form.lcClass ?? "",
      lcCutter: form.lcCutter ?? "",
      dewey: "",
    });
    const recordId = await insertRecord(db, marc, { now: now().toISOString(), actor: c.get("email"), source: "staff edit" });
    const callNumber = [form.lcClass ?? "", form.lcCutter ?? ""].filter(Boolean).join(" ");
    await insertItem(db, {
      recordId,
      homeBranch: form.branch ?? "",
      currentBranch: form.branch ?? "",
      barcode: form.barcode ?? "",
      callNumber,
      itemType: form.itemType || "BOOK",
      now: now().toISOString(),
      actor: c.get("email"),
    });
    return c.redirect(`/staff/records/${recordId}`);
  });

  app.get("/staff/records/:id", async (c) => {
    const page = await recordPage(db, Number(c.req.param("id")));
    if (!page) return c.text("Record not found.", 404);
    const extracted = extractRecord(JSON.parse(page.record.marc) as MarcRecord);
    const barcodes = await db.all<{ barcode: string }>("select barcode from items");
    const nextBarcode = nextItemBarcode(barcodes.map((row) => row.barcode), now().getUTCFullYear());
    return c.html(
      <Layout title={page.record.title} staff csrf={c.get("csrf")}>
        <h1>{page.record.title}</h1>
        <p>{page.record.author}</p>
        <p><a href={`/records/${page.record.id}`}>Catalogue page</a></p>
        <h2>Copies</h2>
        <ul>
          {page.holdings.map((holding) => (
            <li><span class="call">{holding.barcode}</span> {holding.callNumber} {holding.status.replaceAll("_", " ")}</li>
          ))}
        </ul>
        <h2>Add a copy</h2>
        <form class="stack" method="post" action={`/staff/records/${page.record.id}/items`}>
          {csrfField(c.get("csrf"))}
          <label>Barcode <input name="barcode" value={nextBarcode} /></label>
          <label>Call number <input name="callNumber" value={extracted.callNumber} /></label>
          <label>Home branch <input name="branch" required /></label>
          <label>Item type <input name="itemType" value="BOOK" /></label>
          <button type="submit">Add copy</button>
        </form>
      </Layout>,
    );
  });

  app.post("/staff/records/:id/items", async (c) => {
    const recordId = Number(c.req.param("id"));
    const record = await db.get<{ id: number }>("select id from records where id = ?", [recordId]);
    if (!record) return c.text("Record not found.", 404);
    const barcodes = await db.all<{ barcode: string }>("select barcode from items");
    const typed = (c.get("form").barcode ?? "").trim();
    const barcode = typed || nextItemBarcode(barcodes.map((row) => row.barcode), now().getUTCFullYear());
    await insertItem(db, {
      recordId,
      homeBranch: z.string().min(1).max(20).parse(c.get("form").branch),
      currentBranch: z.string().min(1).max(20).parse(c.get("form").branch),
      barcode,
      callNumber: c.get("form").callNumber ?? "",
      itemType: c.get("form").itemType || "BOOK",
      now: now().toISOString(),
      actor: c.get("email"),
    });
    return c.redirect(`/staff/records/${recordId}`);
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
      <Layout title="Current loans" staff>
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
      <Layout title="Away from home" staff csrf={c.get("csrf")}>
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

  app.get("/manifest.webmanifest", async (c) => {
    const library = await identity(db);
    return c.json({
      id: "/",
      name: library.name,
      short_name: library.shortName,
      start_url: "/account",
      display: "standalone",
      background_color: "#f7f1e8",
      theme_color: "#f7f1e8",
    });
  });

  app.get("/register", async (c) => {
    if (c.get("patronId") != null) return c.redirect("/account");
    const categories = await patronCategories(db);
    return c.html(
      <RegisterPage
        csrf={c.get("csrf")}
        email={c.req.query("email") ?? c.get("email")}
        surname={c.req.query("family") ?? ""}
        firstName={c.req.query("given") ?? ""}
        categories={categories}
        lockedEmail={c.get("email") !== ""}
      />,
    );
  });

  app.post("/register", async (c) => {
    if (c.get("patronId") != null) return c.redirect("/account");
    const form = c.get("form");
    if (form.agree !== "1") return c.html(<MessagePage title="Register" message="Please agree to the library terms." />, 400);
    const email = z.string().email().parse(form.email).toLowerCase();
    if (c.get("email") && c.get("email") !== email) return c.text("That form was not valid.", 400);
    const surname = z.string().min(1).max(200).parse(form.surname);
    const firstName = z.string().max(200).parse(form.first_name ?? "");
    const phone = z.string().min(1).max(40).parse(form.phone);
    const category = z.string().min(1).max(20).parse(form.category);
    const known = await db.get<{ code: string }>("select code from lookups where kind = 'patron_category' and code = ?", [category]);
    if (!known) return c.text("That form was not valid.", 400);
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
    await db.run(
      "update sessions set email = ?, patron_id = ?, expires_at = ? where id_hash = ?",
      [email, result.lastId, expires.toISOString(), c.get("sessionHash")],
    );
    const message = status === "active"
      ? "You can borrow."
      : "Staff will approve this registration before you can borrow.";
    return c.html(<MessagePage title="Register" message={message} />);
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
    return c.html(<MessagePage title="History" message={years == null ? "Borrowing history is kept." : `Cleared ${ids.length} old loans.`} staff />);
  });

  app.get("/staff/calendar", async (c) => {
    const days = await db.all<{ date: string; reason: string }>("select date, reason from closed_days order by date");
    return c.html(
      <Layout title="Closed days" staff csrf={c.get("csrf")}>
        <h1>Closed days</h1>
        <form method="post" action="/staff/calendar">
          {csrfField(c.get("csrf"))}
          <label>Date <input name="date" required placeholder="YYYY-MM-DD" /></label>
          <label>Reason <input name="reason" /></label>
          <button type="submit">Add</button>
        </form>
        <ul>{days.map((day) => <li>{day.date} {day.reason}</li>)}</ul>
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
      <Layout title="Loan rules" staff csrf={c.get("csrf")}>
        <h1>Loan rules</h1>
        <ul>
          {rules.map((rule) => (
            <li>
              {rule.patron_category} / {rule.item_type}: {rule.loan_days} days, {rule.renewals} renewals
              <form method="post" action={`/staff/rules/${rule.id}`}>
                {csrfField(c.get("csrf"))}
                <label>Loan days <input name="loan_days" value={String(rule.loan_days)} /></label>
                <button type="submit">Save</button>
              </form>
            </li>
          ))}
        </ul>
      </Layout>,
    );
  });

  app.post("/staff/rules/:id", async (c) => {
    const days = z.coerce.number().int().min(0).max(365).parse(c.get("form").loan_days);
    await db.run("update loan_rules set loan_days = ? where id = ?", [days, Number(c.req.param("id"))]);
    return c.redirect("/staff/rules");
  });

  app.get("/staff/branches", async (c) => {
    const branches = await db.all<{ code: string; name: string; address: string }>("select code, name, address from branches order by code");
    return c.html(
      <Layout title="Branches" staff csrf={c.get("csrf")}>
        <h1>Branches</h1>
        <form method="post" action="/staff/branches">
          {csrfField(c.get("csrf"))}
          <label>Code <input name="code" required maxlength={20} /></label>
          <label>Name <input name="name" required /></label>
          <label>Address <input name="address" /></label>
          <button type="submit">Add</button>
        </form>
        <ul>{branches.map((branch) => <li>{branch.code} {branch.name}</li>)}</ul>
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
    const rows = await db.all<{ at: string; actor_type: string; action: string; actor_id: string }>(
      "select at, actor_type, action, actor_id from audit_log order by id desc limit 50",
    );
    return c.html(
      <Layout title="Audit log" staff>
        <h1>Audit log</h1>
        <ul>{rows.map((row) => <li>{row.at.slice(0, 16)} {row.actor_type} {row.action} {row.actor_id}</li>)}</ul>
      </Layout>,
    );
  });

  app.get("/staff/reports/overdues", async (c) => {
    const rows = await db.all<{ barcode: string; due_at: string }>(
      "select i.barcode, l.due_at from loans l join items i on i.id = l.item_id where l.returned_at is null and l.due_at < ? order by l.due_at",
      [now().toISOString()],
    );
    if (c.req.query("format") === "csv") {
      return c.text(["barcode,due_at", ...rows.map((row) => `${row.barcode},${row.due_at}`)].join("\n"), 200, { "content-type": "text/csv; charset=utf-8" });
    }
    return c.html(
      <Layout title="Overdues" staff>
        <h1>Overdues</h1>
        <p><a href="/staff/reports/overdues?format=csv">Download CSV</a></p>
        <ul>{rows.map((row) => <li class="call">{row.barcode} due {row.due_at.slice(0, 10)}</li>)}</ul>
      </Layout>,
    );
  });

  app.get("/staff/reports/holds", async (c) => {
    const rows = await db.all<{ title: string; status: string }>(
      `select r.title, h.status from holds h join records r on r.id = h.record_id
       where h.status in ('queued', 'waiting') order by h.placed_at`,
    );
    return c.html(
      <Layout title="Holds" staff>
        <h1>Holds</h1>
        <ul>{rows.map((row) => <li>{row.title} {row.status}</li>)}</ul>
      </Layout>,
    );
  });

  app.get("/staff/notices", async (c) => {
    const messages = await previewNotices(db, now());
    return c.html(
      <Layout title="Notices" staff>
        <h1>Notice preview</h1>
        <p>These are the notices the daily run would send. Mail is not sent from this page.</p>
        <ul>{messages.map((message) => <li>{message.subject}: {message.text}</li>)}</ul>
        {messages.length === 0 ? <p>Nothing to send.</p> : null}
      </Layout>,
    );
  });

  app.get("/staff/labels", async (c) => {
    const barcode = c.req.query("barcode") ?? "";
    const item = barcode
      ? await db.get<{ barcode: string; call_number: string; home_branch: string; title: string }>(
          `select i.barcode, i.call_number, i.home_branch, r.title
           from items i join records r on r.id = i.record_id where i.barcode = ?`,
          [barcode],
        )
      : undefined;
    const library = await identity(db);
    const address = (await setting(db, "library_address")) ?? "";
    const data = item
      ? {
          libraryShortName: library.shortName,
          address,
          barcode: item.barcode,
          callNumber: item.call_number,
          spineLines: spineLines(item.call_number, item.home_branch),
          branchCode: item.home_branch,
          title: item.title,
        }
      : null;
    const html = data
      ? `${toLabelHtml(resolveTemplate(spineTemplate(), data))}${toLabelHtml(resolveTemplate(ownershipTemplate(), data))}`
      : "";
    return c.html(
      <Layout title="Labels" staff>
        <h1>Labels</h1>
        <form method="get" action="/staff/labels">
          <label>Barcode <input name="barcode" value={barcode} /></label>
          <button type="submit">Preview</button>
        </form>
        {html ? <div class="labels" dangerouslySetInnerHTML={{ __html: html }} /> : null}
        {item ? <p><a href={`/staff/labels.zpl?barcode=${encodeURIComponent(item.barcode)}`}>Download .zpl</a></p> : null}
      </Layout>,
    );
  });

  app.get("/staff/labels.zpl", async (c) => {
    const barcode = z.string().min(1).parse(c.req.query("barcode"));
    const item = await db.get<{ barcode: string; call_number: string; home_branch: string; title: string }>(
      `select i.barcode, i.call_number, i.home_branch, r.title
       from items i join records r on r.id = i.record_id where i.barcode = ?`,
      [barcode],
    );
    if (!item) return c.text("That barcode is not in the catalogue.", 404);
    const library = await identity(db);
    const data = {
      libraryShortName: library.shortName,
      address: (await setting(db, "library_address")) ?? "",
      barcode: item.barcode,
      callNumber: item.call_number,
      spineLines: spineLines(item.call_number, item.home_branch),
      branchCode: item.home_branch,
      title: item.title,
    };
    const zpl = `${toZpl(resolveTemplate(ownershipTemplate(), data))}\n${toZpl(resolveTemplate(spineTemplate(), data))}`;
    return c.text(zpl, 200, { "content-type": "text/plain; charset=utf-8" });
  });

  app.get("/staff/items/lost", (c) =>
    c.html(
      <Layout title="Lost" staff csrf={c.get("csrf")}>
        <h1>Mark lost or found</h1>
        <form method="post" action="/staff/items/lost">
          {csrfField(c.get("csrf"))}
          <label>Barcode <input name="barcode" required /></label>
          <label>Lost <input type="checkbox" name="lost" value="1" checked /></label>
          <button type="submit">Save</button>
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
    return c.html(<MessagePage title="Lost" message={result.ok ? "Saved." : result.message} staff />, result.ok ? 200 : 400);
  });

  app.get("/app", (c) =>
    c.html(
      <Layout title="App" csrf={c.get("csrf")}>
        <h1>Borrow with the app</h1>
        <p><a href="/auth">Sign in</a></p>
        <p>On iPhone or iPad, use Share, then Add to Home Screen. On Android, install the app from the browser menu.</p>
      </Layout>,
    ),
  );

  app.get("/staff/stocktake", async (c) => {
    const since = c.req.query("since") ?? "";
    const rows = since
      ? await db.all<{ barcode: string; call_number: string }>(
          "select barcode, call_number from items where date_last_seen is null or date_last_seen < ? order by barcode",
          [since],
        )
      : [];
    return c.html(
      <Layout title="Stocktake" staff csrf={c.get("csrf")}>
        <h1>Stocktake</h1>
        <form method="post" action="/staff/stocktake">
          {csrfField(c.get("csrf"))}
          <label>Barcode <input name="barcode" required autofocus /></label>
          <button type="submit">Seen</button>
        </form>
        <form method="get" action="/staff/stocktake">
          <label>Not seen since <input name="since" value={since} placeholder="YYYY-MM-DD" /></label>
          <button type="submit">List</button>
        </form>
        <ul>{rows.map((row) => <li class="call">{row.barcode} {row.call_number}</li>)}</ul>
      </Layout>,
    );
  });

  app.post("/staff/stocktake", async (c) => {
    const barcode = z.string().min(1).parse(c.get("form").barcode);
    const item = await db.get<{ id: number }>("select id from items where barcode = ?", [barcode]);
    if (!item) return c.html(<MessagePage title="Stocktake" message="That barcode is not in the catalogue." staff />, 400);
    await db.run("update items set date_last_seen = ? where id = ?", [now().toISOString(), item.id]);
    return c.redirect("/staff/stocktake");
  });

  app.get("/kiosk", async (c) => {
    const query = c.req.query("q") ?? "";
    const result = query ? await searchRecords(db, query, {}) : { hits: [], facets: [] };
    return c.html(
      <Layout title="Catalogue" kiosk>
        <p>Borrow with the app. People without a smartphone, or not set up for phone check-out, can borrow at the desk.</p>
        <p><a href="/app">Open the app</a></p>
        <form class="search" action="/kiosk" method="get" role="search">
          <input type="search" name="q" value={query} placeholder="Search" />
          <button type="submit">Search</button>
        </form>
        <ul class="hits">
          {result.hits.map((hit) => (
            <li>
              <a href={`/kiosk/records/${hit.id}`}>{hit.title}</a>
              <span class="call">{hit.callNumber}</span>
            </li>
          ))}
        </ul>
      </Layout>,
    );
  });

  app.post("/staff/holds", async (c) => {
    const patronId = await resolvePatron(db, c.get("form").patron ?? "");
    if (patronId == null) return c.html(<MessagePage title="Hold" message="No single borrower matches." staff />, 400);
    const result = await placeHold(db, {
      recordId: z.coerce.number().parse(c.get("form").record),
      patronId,
      pickupBranch: z.string().min(1).max(20).parse(c.get("form").pickup),
      actor: c.get("email"),
      now: now(),
    });
    return c.html(<MessagePage title="Hold" message={result.ok ? `Queue position ${result.position}.` : result.message} staff />, result.ok ? 200 : 400);
  });

  app.get("/kiosk/records/:id", async (c) => {
    const page = await recordPage(db, Number(c.req.param("id")));
    if (!page) return c.text("Record not found.", 404);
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

  app.onError((error, c) => {
    if (error instanceof z.ZodError) return c.text("That form was not valid.", 400);
    console.error(error);
    return c.text("Something went wrong.", 500);
  });

  return app;
}
