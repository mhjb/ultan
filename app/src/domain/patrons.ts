/** Card numbers are assigned by the library. Borrowers never choose one. */

export function nextCardNumber(existing: string[], prefix: string): string {
  let highest = 0;
  for (const card of existing) {
    if (!card.startsWith(prefix)) continue;
    const sequence = Number(card.slice(prefix.length));
    if (Number.isInteger(sequence) && sequence > highest) highest = sequence;
  }
  return `${prefix}${String(highest + 1).padStart(4, "0")}`;
}

export function exactCardQuery(query: string): string {
  return query.trim();
}

const PICTURE_HOSTS = new Set([
  "lh3.googleusercontent.com",
  "lh4.googleusercontent.com",
  "lh5.googleusercontent.com",
  "lh6.googleusercontent.com",
]);

/** Blank surname and first name take Google's family and given name. A name already on the record stays. */
export function googleNameFill(
  current: { surname: string; first_name: string },
  profile: { givenName: string; familyName: string; name: string },
): { surname: string; first_name: string } {
  let surname = current.surname.trim();
  let firstName = current.first_name.trim();
  if (!firstName && profile.givenName) firstName = profile.givenName.trim();
  if (!surname && profile.familyName) surname = profile.familyName.trim();
  const parts = profile.name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    if (!surname) surname = parts.at(-1) ?? "";
    if (!firstName) firstName = parts.slice(0, -1).join(" ");
  } else if (parts.length === 1 && !surname && !firstName) {
    surname = parts[0] ?? "";
  }
  return { surname: surname.slice(0, 200), first_name: firstName.slice(0, 200) };
}

/** Profile images are fetched only from Google's own image hosts. */
export function googlePictureUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || !PICTURE_HOSTS.has(url.hostname)) return null;
  return url.toString();
}

export function patronPhotoKey(patronId: number): string {
  return `patrons/${patronId}/photo`;
}

/** An empty domain list approves nobody. Matching is the part after @, case-insensitive. */
export function registrationIsApproved(email: string, domains: readonly string[]): boolean {
  const domain = email.toLowerCase().split("@")[1] ?? "";
  return domains.some((entry) => entry.trim().toLowerCase() === domain);
}

/** Null years means keep history forever. Open loans are never cleared. */
export function loanIdsToAnonymise(
  loans: { id: number; returnedAt: string | null }[],
  now: Date,
  years: number | null,
): number[] {
  if (years == null || !Number.isFinite(years) || years < 0) return [];
  const cutoff = now.getTime() - years * 365.25 * 24 * 60 * 60 * 1000;
  return loans.filter((loan) => loan.returnedAt != null && Date.parse(loan.returnedAt) < cutoff).map((loan) => loan.id);
}
