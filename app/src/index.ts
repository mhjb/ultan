import type { Database } from "./db/database.ts";
import { createApp } from "./app.tsx";
import type { D1Like } from "./db/d1.ts";
import { openD1 } from "./db/d1.ts";
import { identity, setting } from "./db/queries.ts";
import { calendarDate, shouldRunDailyJob } from "./domain/clock.ts";
import { copyToDrive, nightlyBackup } from "./jobs/backup.ts";
import { driveConnection } from "./services/google-drive.ts";
import { runNotices } from "./jobs/notices.ts";
import type { ObjectBucket } from "./storage.ts";
import { sendWebPush } from "./services/web-push.ts";
import { cloudflareMailer, type Mailer, type SendEmailBinding } from "./services/mail.ts";
import { libraryName } from "./lib/brand.ts";

export interface Env {
  DB: D1Like;
  BOOTSTRAP_ADMIN_EMAIL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  BUCKET?: ObjectBucket;
  /** Set to "1" in .dev.vars for wrangler dev only; never in production. */
  ALLOW_DEV_SIGN_IN?: string;
  /** Cloudflare Email Sending binding (`send_email` in wrangler config). */
  EMAIL?: SendEmailBinding;
  /** Sender address on a domain onboarded to Email Sending. */
  EMAIL_FROM?: string;
  /** Vision API key (Wrangler secret) for title-page extraction (IMG-3). */
  VISION_API_KEY?: string;
  /** Cloudflare AI Gateway base URL for OpenAI-compatible vision calls (IMG-6). */
  AI_GATEWAY_URL?: string;
  /** Optional Cloudflare AI Gateway auth token (Wrangler secret). */
  AI_GATEWAY_TOKEN?: string;
  /** SEO-5: the public hostname; other custom domains on this Worker redirect to it. */
  CANONICAL_HOST?: string;
}

function mailerFor(env: Env, name: () => string = libraryName): Mailer | undefined {
  return env.EMAIL && env.EMAIL_FROM ? cloudflareMailer(env.EMAIL, env.EMAIL_FROM, name) : undefined;
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const app = createApp(openD1(env.DB), {
      bootstrapAdminEmail: env.BOOTSTRAP_ADMIN_EMAIL,
      googleClientId: env.GOOGLE_CLIENT_ID,
      googleClientSecret: env.GOOGLE_CLIENT_SECRET,
      bucket: env.BUCKET,
      secureCookies: new URL(request.url).protocol === "https:",
      missingUserAgentIsBot: true,
      allowDevSignIn: env.ALLOW_DEV_SIGN_IN === "1",
      mail: mailerFor(env),
      visionApiKey: env.VISION_API_KEY,
      aiGatewayUrl: env.AI_GATEWAY_URL,
      aiGatewayToken: env.AI_GATEWAY_TOKEN,
      canonicalHost: env.CANONICAL_HOST,
    });
    return app.fetch(request);
  },
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(runScheduled(env));
  },
};

async function runScheduled(env: Env): Promise<void> {
  const db = openD1(env.DB);
  const zone = (await setting(db, "timezone")) ?? "UTC";
  const now = new Date();
  if (!shouldRunDailyJob(now, 7, zone)) return;
  // REP-9: first, and on its own, so trouble with notices never costs a backup and the reverse.
  if (env.BUCKET) await backUp(db, env, env.BUCKET, now, zone).catch((error: unknown) => console.error("nightly backup failed", error));
  await purgeExpiredSessions(db, now);
  const vapidPublic = env.VAPID_PUBLIC_KEY || (await setting(db, "vapid_public_key"));
  const vapidPrivate = env.VAPID_PRIVATE_KEY || (await setting(db, "vapid_private_key"));
  const vapidSubject = env.VAPID_SUBJECT || (await setting(db, "vapid_subject")) || "mailto:library@example.org.nz";
  const sendPush = vapidPublic && vapidPrivate
    ? async (message: { endpoint: string; keys: string; text: string }) =>
      sendWebPush({
        endpoint: message.endpoint,
        keys: message.keys,
        text: message.text,
        vapid: { subject: vapidSubject, publicKey: vapidPublic, privateKey: vapidPrivate },
      })
    : undefined;
  const library = await identity(db);
  const mail = mailerFor(env, () => library.name);
  const replyTo = (await setting(db, "contact_email")) || undefined;
  await runNotices(
    db,
    now,
    mail ? (message) => mail({ ...message, replyTo }) : async () => ({ ok: false, error: "email service is not configured" }),
    sendPush,
  );
}

/** REP-9, REP-10: tonight's backup, then its copy in Google Drive if one is connected. */
async function backUp(db: Database, env: Env, bucket: ObjectBucket, now: Date, zone: string): Promise<void> {
  await nightlyBackup(db, bucket, now, zone);
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !(await driveConnection(db))) return;
  const copy = await copyToDrive(db, bucket, { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }, `nightly/${calendarDate(now, zone)}`, now);
  if (copy.error) console.error("backup copy failed", copy.error);
}

/** Deletes expired sessions and sign-in tokens in bounded chunks so one run never holds the database for long. */
export async function purgeExpiredSessions(db: Database, now: Date, chunk = 50000, maxChunks = 10): Promise<number> {
  const cutoff = now.toISOString();
  let removed = 0;
  for (let i = 0; i < maxChunks; i++) {
    const result = await db.run(
      "delete from sessions where rowid in (select rowid from sessions where expires_at < ? limit ?)",
      [cutoff, chunk],
    );
    removed += result.changes;
    if (result.changes < chunk) break;
  }
  await db.run("delete from login_tokens where expires_at < ?", [cutoff]);
  return removed;
}

export default worker;
