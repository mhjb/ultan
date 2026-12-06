import { describe, expect, it } from "vitest";
import { acceptGoogleClaims, verifyGoogleIdToken } from "../../src/auth/google.ts";

const now = new Date("2026-11-12T00:00:00.000Z");
const clientId = "client-example";

function claims(overrides: Record<string, unknown> = {}) {
  return {
    iss: "https://accounts.google.com",
    aud: clientId,
    exp: Math.floor(now.getTime() / 1000) + 600,
    sub: "google-subject",
    email: "Ada@example.org.nz",
    email_verified: true,
    name: "Ada Example",
    ...overrides,
  };
}

describe("ACCT-1 Google identity token", () => {
  it("accepts a verified Google identity and rejects the others", () => {
    expect(acceptGoogleClaims(claims(), clientId, now)).toEqual({
      sub: "google-subject",
      email: "ada@example.org.nz",
      name: "Ada Example",
      givenName: "",
      familyName: "",
      picture: "",
    });
    expect(acceptGoogleClaims(claims({ email_verified: false }), clientId, now)).toBeNull();
    expect(acceptGoogleClaims(claims({ aud: "other" }), clientId, now)).toBeNull();
    expect(acceptGoogleClaims(claims({ iss: "https://example.org.nz" }), clientId, now)).toBeNull();
    expect(acceptGoogleClaims(claims({ exp: Math.floor(now.getTime() / 1000) - 120 }), clientId, now)).toBeNull();
    expect(acceptGoogleClaims(claims({
      given_name: "Ada",
      family_name: "Example",
      picture: "https://lh3.googleusercontent.com/a/example",
    }), clientId, now)).toMatchObject({
      givenName: "Ada",
      familyName: "Example",
      picture: "https://lh3.googleusercontent.com/a/example",
    });
  });

  it("verifies an RS256 signature against the published key", async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    );
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const header = encode({ alg: "RS256", kid: "test-key" });
    const payload = encode(claims());
    const signature = new Uint8Array(await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      pair.privateKey,
      new TextEncoder().encode(`${header}.${payload}`),
    ));
    const token = `${header}.${payload}.${encode(signature)}`;
    const profile = await verifyGoogleIdToken(token, clientId, now, [{ ...jwk, kid: "test-key" }]);
    expect(profile?.email).toBe("ada@example.org.nz");
    // Flip a bit in the signature bytes. Rewriting the last base64url
    // characters is not enough: the final character carries 4 padding bits
    // that atob ignores, so about 1 run in 256 left the signature unchanged.
    const tampered = signature.slice();
    tampered[0] ^= 0x01;
    const broken = `${header}.${payload}.${encode(tampered)}`;
    expect(await verifyGoogleIdToken(broken, clientId, now, [{ ...jwk, kid: "test-key" }])).toBeNull();
  });
});

function encode(value: object | Uint8Array): string {
  const bytes = value instanceof Uint8Array ? value : new TextEncoder().encode(JSON.stringify(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
