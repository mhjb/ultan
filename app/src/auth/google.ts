import { z } from "zod";

export type GoogleProfile = {
  sub: string;
  email: string;
  name: string;
  givenName: string;
  familyName: string;
  picture: string;
};

const claimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  sub: z.string().min(1),
  email: z.string().email(),
  email_verified: z.union([z.boolean(), z.literal("true"), z.literal("false")]),
  name: z.string().max(200).optional(),
  given_name: z.string().max(200).optional(),
  family_name: z.string().max(200).optional(),
  picture: z.string().max(2000).optional(),
});

const CLOCK_SKEW_MS = 60_000;

export function acceptGoogleClaims(claims: unknown, clientId: string, now: Date): GoogleProfile | null {
  const parsed = claimsSchema.safeParse(claims);
  if (!parsed.success) return null;
  const claim = parsed.data;
  const issuerOk = claim.iss === "https://accounts.google.com" || claim.iss === "accounts.google.com";
  const audience = Array.isArray(claim.aud) ? claim.aud : [claim.aud];
  const verified = claim.email_verified === true || claim.email_verified === "true";
  if (!issuerOk || !audience.includes(clientId) || !verified) return null;
  if (claim.exp * 1000 + CLOCK_SKEW_MS <= now.getTime()) return null;
  return {
    sub: claim.sub,
    email: claim.email.toLowerCase(),
    name: tidyName(claim.name),
    givenName: tidyName(claim.given_name),
    familyName: tidyName(claim.family_name),
    picture: claim.picture ?? "",
  };
}

function tidyName(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

type RsaJwk = {
  kid?: string;
  kty?: string;
  n?: string;
  e?: string;
  alg?: string;
};

const headerSchema = z.object({
  alg: z.literal("RS256"),
  kid: z.string().min(1),
});

function decodePart(part: string): Uint8Array {
  const padded = part.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (part.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function verifyGoogleIdToken(
  idToken: string,
  clientId: string,
  now: Date,
  keys: RsaJwk[],
): Promise<GoogleProfile | null> {
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  if (!encodedHeader || !encodedPayload || !encodedSignature) return null;
  let header: z.infer<typeof headerSchema>;
  let payload: unknown;
  try {
    header = headerSchema.parse(JSON.parse(new TextDecoder().decode(decodePart(encodedHeader))));
    payload = JSON.parse(new TextDecoder().decode(decodePart(encodedPayload)));
  } catch {
    return null;
  }
  const jwk = keys.find((key) => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) return null;
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signed = new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`);
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    decodePart(encodedSignature),
    signed,
  );
  if (!valid) return null;
  return acceptGoogleClaims(payload, clientId, now);
}

const tokenSchema = z.object({ id_token: z.string().min(1) });
const certsSchema = z.object({
  keys: z.array(z.object({ kid: z.string().optional(), kty: z.string(), n: z.string().optional(), e: z.string().optional() }).passthrough()),
});

export async function exchangeGoogleCode(input: {
  code: string;
  verifier: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
  now: Date;
  fetch?: typeof fetch;
}): Promise<GoogleProfile | null> {
  const fetchImpl = input.fetch ?? fetch;
  const tokenResponse = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      redirect_uri: input.redirectUri,
      code_verifier: input.verifier,
    }),
  });
  const tokenJson: unknown = await tokenResponse.json().catch(() => null);
  const token = tokenSchema.safeParse(tokenJson);
  if (!tokenResponse.ok || !token.success) return null;
  const certsResponse = await fetchImpl("https://www.googleapis.com/oauth2/v3/certs");
  const certsJson: unknown = await certsResponse.json().catch(() => null);
  const certs = certsSchema.safeParse(certsJson);
  if (!certsResponse.ok || !certs.success) return null;
  return verifyGoogleIdToken(token.data.id_token, input.clientId, input.now, certs.data.keys);
}
