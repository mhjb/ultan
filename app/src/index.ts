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
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const app = createApp(openD1(env.DB), {
      bootstrapAdminEmail: env.BOOTSTRAP_ADMIN_EMAIL,
      googleClientId: env.GOOGLE_CLIENT_ID,
      googleClientSecret: env.GOOGLE_CLIENT_SECRET,
      bucket: env.BUCKET,
      secureCookies: new URL(request.url).protocol === "https:",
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

export default worker;
