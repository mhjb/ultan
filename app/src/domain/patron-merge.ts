/** PAT-6: merging two borrower records into one, and spotting likely duplicates. Pure functions only. */

export type MergeSide = "a" | "b";

export const MERGE_FIELDS = ["card", "name", "category", "email", "phone", "expiry", "photo"] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];
export type MergeChoices = Record<MergeField, MergeSide>;

export type MergePatron = {
  id: number;
  card_number: string;
  surname: string;
  first_name: string;
  preferred_name: string;
  category: string;
  email: string;
  phone: string;
  expiry: string | null;
  staff_note: string;
  restriction_note: string;
  restricted_until: string | null;
  phone_circ_enabled: number;
  notices_enabled: number;
  status: string;
  extra: string;
  photo_key: string | null;
  koha_borrowernumber: number | null;
};

export type MergeResult = {
  /** The record that stays: the one whose card number was chosen. */
  keepId: number;
  /** The record that is folded in and retired. */
  dropId: number;
  fields: {
    surname: string;
    first_name: string;
    preferred_name: string;
    category: string;
    email: string;
    phone: string;
    expiry: string | null;
    staff_note: string;
    restriction_note: string;
    restricted_until: string | null;
    phone_circ_enabled: number;
    notices_enabled: number;
    status: string;
    extra: string;
    koha_borrowernumber: number | null;
  };
  /** Which record's photo to keep, or null when neither has one. */
  photoFrom: number | null;
  /** The Koha borrowernumber left on the retired record (only when both had one). */
  dropKohaBorrowernumber: number | null;
};

function filled(value: string | null | undefined): boolean {
  return Boolean(value && value.trim());
}

function nameOf(patron: MergePatron): string {
  return [patron.first_name, patron.surname].filter(filled).join(" ");
}

/**
 * Sensible starting choices: the Koha card (if only one record came from Koha) else the older record,
 * and for each other field the side that has a value, preferring the card's side.
 */
export function defaultMergeChoices(a: MergePatron, b: MergePatron): MergeChoices {
  let card: MergeSide;
  if ((a.koha_borrowernumber != null) !== (b.koha_borrowernumber != null)) card = a.koha_borrowernumber != null ? "a" : "b";
  else card = a.id <= b.id ? "a" : "b";
  const other: MergeSide = card === "a" ? "b" : "a";
  const pick = (hasA: boolean, hasB: boolean): MergeSide => {
    const has = { a: hasA, b: hasB };
    return has[card] || !has[other] ? card : other;
  };
  return {
    card,
    name: pick(filled(nameOf(a)) || filled(a.preferred_name), filled(nameOf(b)) || filled(b.preferred_name)),
    category: card,
    email: pick(filled(a.email), filled(b.email)),
    phone: pick(filled(a.phone), filled(b.phone)),
    expiry: laterExpirySide(a, b, card),
    photo: pick(a.photo_key != null, b.photo_key != null),
  };
}

function laterExpirySide(a: MergePatron, b: MergePatron, fallback: MergeSide): MergeSide {
  if (!a.expiry && !b.expiry) return fallback;
  if (!a.expiry) return "b";
  if (!b.expiry) return "a";
  if (a.expiry === b.expiry) return fallback;
  return a.expiry > b.expiry ? "a" : "b";
}

/** Reads choices from a form, falling back to the defaults for anything missing or invalid. */
export function choicesFromForm(form: Record<string, string | undefined>, defaults: MergeChoices): MergeChoices {
  const out = { ...defaults };
  for (const field of MERGE_FIELDS) {
    const value = form[field];
    if (value === "a" || value === "b") out[field] = value;
  }
  return out;
}

function joinNotes(...notes: string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const note of notes) {
    const trimmed = note.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.join("\n");
}

function parseExtra(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Works out the merged record. Chosen fields come from the chosen side; notes are combined;
 * the later restriction end wins; switches stay on if either record had them on.
 */
export function planMerge(a: MergePatron, b: MergePatron, choices: MergeChoices, today: string): MergeResult {
  const side = (s: MergeSide) => (s === "a" ? a : b);
  const keep = side(choices.card);
  const drop = keep === a ? b : a;
  const name = side(choices.name);
  const restrictedUntil =
    a.restricted_until && b.restricted_until
      ? (a.restricted_until > b.restricted_until ? a.restricted_until : b.restricted_until)
      : (a.restricted_until || b.restricted_until || null);
  const photoSide = side(choices.photo);
  const photoFrom = photoSide.photo_key != null ? photoSide.id : (keep.photo_key != null ? keep.id : (drop.photo_key != null ? drop.id : null));
  return {
    keepId: keep.id,
    dropId: drop.id,
    fields: {
      surname: name.surname,
      first_name: name.first_name,
      preferred_name: name.preferred_name,
      category: side(choices.category).category,
      email: side(choices.email).email,
      phone: side(choices.phone).phone,
      expiry: side(choices.expiry).expiry || null,
      staff_note: joinNotes(keep.staff_note, drop.staff_note, `Merged with card ${drop.card_number} on ${today}.`),
      restriction_note: joinNotes(keep.restriction_note, drop.restriction_note),
      restricted_until: restrictedUntil,
      phone_circ_enabled: a.phone_circ_enabled || b.phone_circ_enabled ? 1 : 0,
      notices_enabled: a.notices_enabled || b.notices_enabled ? 1 : 0,
      status: a.status === "active" || b.status === "active" ? "active" : keep.status,
      extra: JSON.stringify({ ...parseExtra(drop.extra), ...parseExtra(keep.extra) }),
      koha_borrowernumber: keep.koha_borrowernumber ?? drop.koha_borrowernumber,
    },
    photoFrom,
    dropKohaBorrowernumber: keep.koha_borrowernumber != null ? drop.koha_borrowernumber : null,
  };
}

export type DuplicateCandidate = { id: number; surname: string; first_name: string; preferred_name: string; email: string };
export type DuplicateGroup = { ids: number[]; reasons: ("name" | "email")[] };

/** Lower case, accents and punctuation gone, single spaces. "Bartlett, Matthew" and "matthew  BARTLETT" match. */
export function normaliseName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function nameKeys(patron: DuplicateCandidate): string[] {
  const surname = normaliseName(patron.surname);
  if (!surname) return [];
  const keys = new Set<string>();
  for (const given of [patron.first_name, patron.preferred_name]) {
    const first = normaliseName(given).split(" ")[0];
    if (first) keys.add(`${first}|${surname}`);
  }
  return [...keys];
}

/** Groups borrowers who share an email address, or a surname and first (or preferred) name. */
export function findDuplicateGroups(patrons: DuplicateCandidate[]): DuplicateGroup[] {
  const parent = new Map<number, number>();
  const find = (id: number): number => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  const reasons = new Map<number, Set<"name" | "email">>();
  const link = (x: number, y: number, why: "name" | "email") => {
    const rx = find(x);
    const ry = find(y);
    const merged = new Set([...(reasons.get(rx) ?? []), ...(reasons.get(ry) ?? []), why]);
    const root = Math.min(rx, ry);
    parent.set(rx, root);
    parent.set(ry, root);
    reasons.set(root, merged);
  };
  for (const patron of patrons) parent.set(patron.id, patron.id);
  const seen = new Map<string, number>();
  for (const patron of patrons) {
    const keys: [string, "name" | "email"][] = nameKeys(patron).map((key) => [`n:${key}`, "name"]);
    const email = patron.email.trim().toLowerCase();
    if (email) keys.push([`e:${email}`, "email"]);
    for (const [key, why] of keys) {
      const first = seen.get(key);
      if (first == null) seen.set(key, patron.id);
      else if (first !== patron.id) link(first, patron.id, why);
    }
  }
  const groups = new Map<number, number[]>();
  for (const patron of patrons) {
    const root = find(patron.id);
    groups.set(root, [...(groups.get(root) ?? []), patron.id]);
  }
  return [...groups.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([root, ids]) => ({ ids: ids.sort((x, y) => x - y), reasons: [...(reasons.get(root) ?? [])].sort() }))
    .sort((x, y) => x.ids[0]! - y.ids[0]!);
}
