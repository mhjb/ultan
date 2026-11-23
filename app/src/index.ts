import type { Database } from "./db/database.ts";
import { createApp } from "./app.tsx";
import type { D1Like } from "./db/d1.ts";
import { openD1 } from "./db/d1.ts";
import { setting } from "./db/queries.ts";
import { shouldRunDailyJob } from "./domain/clock.ts";
import { runNotices } from "./jobs/notices.ts";
import type { ObjectBucket } from "./storage.ts";
import { sendWebPush } from "./services/web-push.ts";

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
  await runNotices(db, now, async () => ({ ok: false, error: "email service is not configured" }), sendPush);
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
