import type { Context, Hono } from "hono";
import { buildGoogleAuthorizeUrl, newToken, pkceChallenge } from "../auth/tokens.ts";
import type { Database } from "../db/database.ts";
import { setting } from "../db/queries.ts";
import { formatDate } from "../domain/clock.ts";
import { copyToDrive, driveCopyStatus, LAST_BACKUP_KEY, saveBackup } from "../jobs/backup.ts";
import { connectDrive, disconnectDrive, DRIVE_FOLDER, DRIVE_SCOPE, driveConnection, type DriveClient } from "../services/google-drive.ts";
import type { ObjectBucket } from "../storage.ts";
import { flashRedirect, takeFlash } from "../web/flash.ts";
import { csrfField, Layout } from "../web/layout.tsx";
import { ErrorPage } from "../web/pages.tsx";
import { staffShell } from "../web/staff-context.ts";

type Vars = { csrf: string; staffRole: string | null; sessionHash: string; persistSession: () => Promise<void> };

export const BACKUPS_PATH = "/staff/settings/backups";
/** Marks a Google reply as the end of "Connect Google Drive" rather than of a sign-in; both come back to one address. */
export const DRIVE_STATE = "drive-";

/** REP-10: backups, and their copy in Google Drive. */
export function registerBackups(app: Hono<{ Variables: Vars }>, db: Database, now: () => Date, options: { bucket?: ObjectBucket; drive?: DriveClient }): void {
  const adminOnly = (c: Context<{ Variables: Vars }>) =>
    c.get("staffRole") === "admin"
      ? null
      : c.html(<ErrorPage title="Backups" message="An admin has to do that." staff action={{ href: "/staff", label: "Staff home" }} />, 403);

  app.get(BACKUPS_PATH, async (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    const zone = (await setting(db, "timezone")) ?? "UTC";
    const last = await setting(db, LAST_BACKUP_KEY);
    const connection = await driveConnection(db);
    const copy = await driveCopyStatus(db);
    return c.html(
      <Layout title="Backups" {...staffShell(c, "/staff/settings")} flash={takeFlash(c)}>
        <h1>Backups</h1>
        <p class="muted"><a href="/staff/settings">Settings</a></p>
        <p>A backup of the whole library is saved every morning and kept for 30 days. Last backup: {last ? formatDate(last, zone, now()) : "none yet"}.</p>
        <h2 class="label">Copy in Google Drive</h2>
        {connection ? (
          <>
            <p>
              Each morning’s backup is copied to the “{DRIVE_FOLDER}” folder in the Google Drive of {connection.account}.
              {" "}Last copy: {copy.at ? formatDate(copy.at, zone, now()) : "none yet"}.
            </p>
            {copy.error ? <p class="banner">{copy.error}</p> : null}
            <p class="muted">The files hold borrowers’ names and contact details, so don’t share the folder.</p>
            <form method="post" action={`${BACKUPS_PATH}/copy`}>
              {csrfField(c.get("csrf"))}
              <button class="btn primary" type="submit">Back up and copy now</button>
            </form>
            <form method="post" action={`${BACKUPS_PATH}/disconnect`}>
              {csrfField(c.get("csrf"))}
              <button class="btn secondary" type="submit">Disconnect Google Drive</button>
            </form>
          </>
        ) : options.drive ? (
          <>
            <p>
              Keep a second copy somewhere else, in case something happens to the library’s own storage. Google will ask you to
              choose an account. The library can only see the files it puts there, not the rest of the Drive.
            </p>
            <form method="post" action={`${BACKUPS_PATH}/connect`}>
              {csrfField(c.get("csrf"))}
              <button class="btn primary" type="submit">Connect Google Drive</button>
            </form>
          </>
        ) : (
          <p class="muted">Google is not configured for this library.</p>
        )}
      </Layout>,
    );
  });

  app.post(`${BACKUPS_PATH}/connect`, async (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    if (!options.drive) return flashRedirect(c, BACKUPS_PATH, "Google is not configured for this library.");
    const state = `${DRIVE_STATE}${newToken()}`;
    const verifier = newToken();
    await c.get("persistSession")();
    await db.run("update sessions set oauth_state = ?, oauth_verifier = ? where id_hash = ?", [state, verifier, c.get("sessionHash")]);
    return c.redirect(buildGoogleAuthorizeUrl({
      clientId: options.drive.clientId,
      redirectUri: new URL("/auth/google/callback", c.req.url).toString(),
      state,
      codeChallenge: await pkceChallenge(verifier),
      offlineScope: DRIVE_SCOPE,
    }));
  });

  app.post(`${BACKUPS_PATH}/copy`, async (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    if (!options.drive || !options.bucket) return flashRedirect(c, BACKUPS_PATH, "Backup storage is not configured.");
    const folder = `backups/${now().toISOString().replaceAll(":", "-")}`;
    await saveBackup(db, options.bucket, folder, now());
    const copy = await copyToDrive(db, options.bucket, options.drive, folder, now());
    return flashRedirect(c, BACKUPS_PATH, copy.error ? "The backup was saved, but not copied." : "Backed up and copied to Google Drive.");
  });

  app.post(`${BACKUPS_PATH}/disconnect`, async (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    if (options.drive) await disconnectDrive(db, options.drive);
    return flashRedirect(c, BACKUPS_PATH, "Google Drive is disconnected. Copies already there are still there.");
  });
}

/** The second half of "Connect Google Drive", called from the Google callback once the state has been checked. */
export async function finishDriveConnection(c: Context, db: Database, drive: DriveClient, input: { code: string; verifier: string; redirectUri: string }) {
  try {
    const connection = await connectDrive(db, drive, input);
    return flashRedirect(c, BACKUPS_PATH, `Connected to the Google Drive of ${connection.account}.`);
  } catch (error) {
    return flashRedirect(c, BACKUPS_PATH, error instanceof Error ? error.message.slice(0, 300) : "Google Drive could not be connected.");
  }
}
