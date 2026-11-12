import { describe, expect, it } from "vitest";
import { encryptPushPayload, sendWebPush, vapidAuthorization } from "../../src/services/web-push.ts";

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function subscriberKeys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const p256dh = bytesToBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const auth = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  return { p256dh, auth };
}

async function vapidKeys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const privateKey = bytesToBase64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)));
  const publicKey = bytesToBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  return { subject: "mailto:library@example.org.nz", publicKey, privateKey };
}

describe("PWA-4 encrypted Web Push", () => {
  it("encrypts the notice so the body is not plaintext", async () => {
    const keys = await subscriberKeys();
    const notice = "Ada, your loan is due soon.";
    const { body, localPublicKey } = await encryptPushPayload(notice, keys);
    expect(localPublicKey.byteLength).toBe(65);
    expect(body.byteLength).toBeGreaterThan(notice.length);
    expect(new TextDecoder().decode(body)).not.toContain("Ada");
    expect(new TextDecoder().decode(body)).not.toContain(notice);
  });

  it("posts an encrypted body with a VAPID Authorization header", async () => {
    const keys = await subscriberKeys();
    const vapid = await vapidKeys();
    const authorization = await vapidAuthorization("https://push.example.org.nz/v1/send/abc", vapid);
    expect(authorization.startsWith("vapid t=")).toBe(true);
    expect(authorization).toContain(`k=${vapid.publicKey}`);

    let posted: { body: ArrayBuffer; headers: Headers } | null = null;
    const result = await sendWebPush({
      endpoint: "https://push.example.org.nz/v1/send/abc",
      keys,
      text: "Hold ready for pickup",
      vapid,
      fetchImpl: async (_input, init) => {
        posted = { body: await new Response(init?.body).arrayBuffer(), headers: new Headers(init?.headers) };
        return new Response(null, { status: 201 });
      },
    });
    expect(result.ok).toBe(true);
    expect(posted).not.toBeNull();
    expect(posted!.headers.get("content-encoding")).toBe("aes128gcm");
    expect(posted!.headers.get("authorization") ?? "").toContain("vapid t=");
    expect(new TextDecoder().decode(posted!.body)).not.toContain("Hold ready");
  });
});
