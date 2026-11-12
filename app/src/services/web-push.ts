import { z } from "zod";

const pushKeysSchema = z.object({
  p256dh: z.string().min(1),
  auth: z.string().min(1),
});

export type PushKeys = z.infer<typeof pushKeysSchema>;

export type VapidKeys = {
  subject: string;
  publicKey: string;
  privateKey: string;
};

export type SendPushResult = { ok: boolean; error?: string; status?: number };

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

async function importSubscriberKey(p256dh: string) {
  return crypto.subtle.importKey(
    "raw",
    base64UrlToBytes(p256dh),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
}

async function importVapidPrivateKey(privateKey: string) {
  return crypto.subtle.importKey(
    "pkcs8",
    base64UrlToBytes(privateKey),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8);
  return new Uint8Array(bits);
}

/** RFC 8291 / RFC 8188 aes128gcm body for a Web Push message. */
export async function encryptPushPayload(text: string, keys: PushKeys): Promise<{ body: Uint8Array; localPublicKey: Uint8Array }> {
  const parsed = pushKeysSchema.parse(keys);
  const subscriberKey = await importSubscriberKey(parsed.p256dh);
  const authSecret = base64UrlToBytes(parsed.auth);
  const local = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: subscriberKey }, local.privateKey, 256));
  const localPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const subscriberPublic = base64UrlToBytes(parsed.p256dh);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prkInfo = concat(utf8("WebPush: info\0"), subscriberPublic, localPublicKey);
  const prk = await hkdf(shared, authSecret, prkInfo, 32);
  const cek = await hkdf(prk, salt, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(prk, salt, utf8("Content-Encoding: nonce\0"), 12);
  const padded = concat(utf8(text), Uint8Array.of(2));
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, padded));
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  // RFC 8291: keyid carries the sender's uncompressed P-256 public key.
  const body = concat(salt, rs, Uint8Array.of(localPublicKey.length), localPublicKey, encrypted);
  return { body, localPublicKey };
}

export async function vapidAuthorization(endpoint: string, vapid: VapidKeys, expiresAt = Math.floor(Date.now() / 1000) + 12 * 60 * 60): Promise<string> {
  const audience = new URL(endpoint).origin;
  const header = bytesToBase64Url(utf8(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = bytesToBase64Url(utf8(JSON.stringify({ aud: audience, exp: expiresAt, sub: vapid.subject })));
  const data = utf8(`${header}.${payload}`);
  const key = await importVapidPrivateKey(vapid.privateKey);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, data));
  const jwt = `${header}.${payload}.${bytesToBase64Url(signature)}`;
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

export async function sendWebPush(
  input: {
    endpoint: string;
    keys: string | PushKeys;
    text: string;
    vapid: VapidKeys;
    fetchImpl?: typeof fetch;
  },
): Promise<SendPushResult> {
  const keys = typeof input.keys === "string" ? pushKeysSchema.parse(JSON.parse(input.keys)) : input.keys;
  const { body } = await encryptPushPayload(input.text, keys);
  const authorization = await vapidAuthorization(input.endpoint, input.vapid);
  const response = await (input.fetchImpl ?? fetch)(input.endpoint, {
    method: "POST",
    headers: {
      authorization,
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: "86400",
      urgency: "normal",
    },
    body,
  });
  if (response.status === 201 || response.status === 204) return { ok: true, status: response.status };
  const error = await response.text().catch(() => response.statusText);
  return { ok: false, status: response.status, error: error.slice(0, 200) || `HTTP ${response.status}` };
}

export function parsePushKeys(raw: string): PushKeys | null {
  try {
    const parsed = pushKeysSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
