import { z } from "zod";
import type { Database } from "../db/database.ts";
import { setting } from "../db/queries.ts";

/**
 * REP-10: a copy of each backup in someone's Google Drive. The drive.file scope lets Ultan see only the files it
 * made itself, never the rest of the Drive.
 */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** Settings keys that start with "secret:" are left out of backups. */
export const DRIVE_KEY = "secret:google_drive";
export const DRIVE_FOLDER = "Library backups";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FILES_URL = "https://www.googleapis.com/drive/v3/files";
const UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER_TYPE = "application/vnd.google-apps.folder";

export type DriveClient = { clientId: string; clientSecret: string; fetch?: typeof fetch };

const connectionSchema = z.object({ refreshToken: z.string().min(1), account: z.string(), folderId: z.string() });
export type DriveConnection = z.infer<typeof connectionSchema>;

export async function driveConnection(db: Database): Promise<DriveConnection | null> {
  const stored = await setting(db, DRIVE_KEY);
  return stored ? connectionSchema.parse(JSON.parse(stored)) : null;
}

async function saveConnection(db: Database, connection: DriveConnection): Promise<void> {
  await db.run("insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [DRIVE_KEY, JSON.stringify(connection)]);
}

async function call(client: DriveClient, url: string, init: RequestInit, what: string): Promise<Response> {
  const response = await (client.fetch ?? fetch)(url, init);
  if (response.ok) return response;
  const body = (await response.text()).slice(0, 500);
  const reason = /"(?:message|error_description)":\s*"([^"]+)"/.exec(body)?.[1] ?? "";
  throw new Error(`Google Drive: ${what} failed (${response.status})${reason ? `. ${reason}` : ""}`);
}

const tokenSchema = z.object({ access_token: z.string().min(1), refresh_token: z.string().optional(), scope: z.string().optional() });

async function token(client: DriveClient, fields: Record<string, string>): Promise<z.infer<typeof tokenSchema>> {
  const response = await call(client, TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, ...fields }),
  }, "signing in");
  return tokenSchema.parse(await response.json());
}

/** The end of "Connect Google Drive": keeps the refresh token, makes the folder and notes whose Drive it is. */
export async function connectDrive(db: Database, client: DriveClient, input: { code: string; verifier: string; redirectUri: string }): Promise<DriveConnection> {
  const granted = await token(client, { grant_type: "authorization_code", code: input.code, code_verifier: input.verifier, redirect_uri: input.redirectUri });
  if (!granted.refresh_token || !granted.scope?.split(" ").includes(DRIVE_SCOPE)) {
    throw new Error("Google Drive: permission was not given. Connect again and leave the Google Drive box ticked.");
  }
  const auth = { authorization: `Bearer ${granted.access_token}` };
  const about = await call(client, "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", { headers: auth }, "reading the account");
  const { user } = z.object({ user: z.object({ emailAddress: z.string() }) }).parse(await about.json());
  const connection = { refreshToken: granted.refresh_token, account: user.emailAddress, folderId: await makeFolder(client, auth) };
  await saveConnection(db, connection);
  return connection;
}

/** Forgets the connection here and asks Google to cancel it. Files already in the Drive stay there. */
export async function disconnectDrive(db: Database, client: DriveClient): Promise<void> {
  const connection = await driveConnection(db);
  await db.run("delete from settings where key = ?", [DRIVE_KEY]);
  if (!connection) return;
  await (client.fetch ?? fetch)("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: connection.refreshToken }),
  }).catch(() => undefined);
}

/** A new folder belongs to the account alone until its owner shares it. */
async function makeFolder(client: DriveClient, auth: Record<string, string>): Promise<string> {
  const response = await call(client, `${FILES_URL}?fields=id`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ name: DRIVE_FOLDER, mimeType: FOLDER_TYPE }),
  }, "making the folder");
  return z.object({ id: z.string() }).parse(await response.json()).id;
}

/** Uploads one file, then moves Ultan's own files older than `keepSince` to the Drive's bin. */
export async function uploadToDrive(db: Database, client: DriveClient, file: { name: string; bytes: Uint8Array; type: string }, keepSince: Date): Promise<void> {
  const connection = await driveConnection(db);
  if (!connection) throw new Error("Google Drive: not connected");
  const { access_token } = await token(client, { grant_type: "refresh_token", refresh_token: connection.refreshToken });
  const auth = { authorization: `Bearer ${access_token}` };
  // The folder may have been deleted or put in the bin since.
  const folder = await (client.fetch ?? fetch)(`${FILES_URL}/${connection.folderId}?fields=trashed`, { headers: auth });
  if (folder.status === 404 || (folder.ok && z.object({ trashed: z.boolean() }).parse(await folder.json()).trashed)) {
    connection.folderId = await makeFolder(client, auth);
    await saveConnection(db, connection);
  }
  const session = await call(client, `${UPLOAD_URL}?uploadType=resumable&fields=id`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json", "x-upload-content-type": file.type, "x-upload-content-length": String(file.bytes.byteLength) },
    body: JSON.stringify({ name: file.name, parents: [connection.folderId] }),
  }, "starting the upload");
  const location = session.headers.get("location");
  if (!location) throw new Error("Google Drive: starting the upload failed");
  await call(client, location, { method: "PUT", headers: { "content-type": file.type }, body: file.bytes as unknown as ArrayBuffer }, "the upload");

  const query = `'${connection.folderId}' in parents and trashed = false and createdTime < '${keepSince.toISOString()}'`;
  const old = await call(client, `${FILES_URL}?${new URLSearchParams({ q: query, fields: "files(id)", pageSize: "100" })}`, { headers: auth }, "listing old backups");
  for (const { id } of z.object({ files: z.array(z.object({ id: z.string() })) }).parse(await old.json()).files) {
    await call(client, `${FILES_URL}/${id}`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ trashed: true }) }, "clearing an old backup");
  }
}
