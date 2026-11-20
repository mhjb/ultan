import { z } from "zod";
import { mmToDots, labelRow, type LabelTemplate } from "./labels.ts";
import {
  headingText,
  normaliseHeading,
  subfield,
  subfields,
  tagOf,
  type MarcField,
  type MarcRecord,
  type MarcSubfield,
} from "./marc.ts";

/** CAT-2: a fixed 008 from the helper. Positions follow MARC21 books. */
export function build008(input: { entered: string; year: string; language: string }): string {
  const chars = Array.from({ length: 40 }, () => " ");
  const entered = input.entered.replaceAll("-", "").slice(2, 8).padEnd(6, " ");
  const year = (input.year.replace(/\D/g, "") || "    ").slice(0, 4).padEnd(4, " ");
  const language = (input.language || "eng").toLowerCase().slice(0, 3).padEnd(3, " ");
  for (let i = 0; i < 6; i += 1) chars[i] = entered[i] ?? " ";
  chars[6] = "s";
  for (let i = 0; i < 4; i += 1) {
    chars[7 + i] = year[i] ?? " ";
    chars[11 + i] = year[i] ?? " ";
  }
  for (let i = 0; i < 3; i += 1) chars[35 + i] = language[i] ?? " ";
  return chars.join("");
}

export function apply008(record: MarcRecord, value: string): MarcRecord {
  const fields = record.fields.filter((field) => tagOf(field) !== "008");
  return { ...record, fields: [{ "008": value }, ...fields] };
}

/** CAT-2: move a field up or down. */
export function moveField(record: MarcRecord, index: number, direction: -1 | 1): MarcRecord {
  const next = index + direction;
  if (index < 0 || next < 0 || index >= record.fields.length || next >= record.fields.length) return record;
  const fields = record.fields.slice();
  const [row] = fields.splice(index, 1);
  fields.splice(next, 0, row!);
  return { ...record, fields };
}

/** CAT-12: field-by-field sentences. The full MARC stays on the revision row. */
export function plainLanguageChanges(before: MarcRecord, after: MarcRecord): string[] {
  const lines: string[] = [];
  const leftByTag = groupFields(before);
  const rightByTag = groupFields(after);
  const tags = [...new Set([...leftByTag.keys(), ...rightByTag.keys()])];
  for (const tag of tags) {
    const left = leftByTag.get(tag) ?? [];
    const right = rightByTag.get(tag) ?? [];
    const max = Math.max(left.length, right.length);
    for (let index = 0; index < max; index += 1) {
      const from = left[index];
      const to = right[index];
      if (!from && to) {
        lines.push(`${tag} added`);
        continue;
      }
      if (from && !to) {
        lines.push(`${tag} removed`);
        continue;
      }
      if (!from || !to) continue;
      const valueLeft = Object.values(from)[0];
      const valueRight = Object.values(to)[0];
      if (typeof valueLeft === "string" || typeof valueRight === "string") {
        if (valueLeft !== valueRight) lines.push(`${tag} changed from ${shown(String(valueLeft ?? ""))} to ${shown(String(valueRight ?? ""))}`);
        continue;
      }
      const codes = new Set(
        [...subfields(from), ...subfields(to)].map((entry) => Object.keys(entry)[0] ?? "").filter(Boolean),
      );
      for (const code of codes) {
        const oldValue = subfield(from, code);
        const newValue = subfield(to, code);
        if (oldValue !== newValue) lines.push(`${tag} $${code} changed from ${shown(oldValue)} to ${shown(newValue)}`);
      }
    }
  }
  return lines;
}

function groupFields(record: MarcRecord): Map<string, MarcField[]> {
  const groups = new Map<string, MarcField[]>();
  for (const field of record.fields) {
    const tag = tagOf(field);
    groups.set(tag, [...(groups.get(tag) ?? []), field]);
  }
  return groups;
}

function shown(value: string): string {
  return value.trim() || "empty";
}

/** AUTH-2: a heading change rewrites $a where $9 is that authority. */
export function replaceLinkedHeading(record: MarcRecord, authorityId: string, heading: string): MarcRecord {
  return {
    ...record,
    fields: record.fields.map((field) => rewriteHeading(field, subfield(field, "9") === authorityId, heading)),
  };
}

/** AUTH-4: every $9 that pointed at the loser points at the winner. */
export function relinkAuthority(record: MarcRecord, fromId: string, toId: string): MarcRecord {
  return {
    ...record,
    fields: record.fields.map((field) => {
      if (subfield(field, "9") !== fromId) return field;
      const value = Object.values(field)[0];
      if (!value || typeof value === "string") return field;
      const subs = value.subfields.map((entry) => (Object.keys(entry)[0] === "9" ? { "9": toId } : entry));
      return { [tagOf(field)]: { ...value, subfields: subs } };
    }),
  };
}

function rewriteHeading(field: MarcField, matches: boolean, heading: string): MarcField {
  if (!matches) return field;
  const value = Object.values(field)[0];
  if (!value || typeof value === "string") return field;
  let seen = false;
  const subs = value.subfields.map((entry) => {
    if (Object.keys(entry)[0] !== "a") return entry;
    seen = true;
    return { a: heading };
  });
  if (!seen) subs.unshift({ a: heading });
  return { [tagOf(field)]: { ...value, subfields: subs } };
}

/** AUTH-3: same words, but not an exact normalised heading, are offered and not linked. */
export function nearHeadingMatches(
  heading: string,
  authorities: { id: number; heading: string; headingNorm: string }[],
): { id: number; heading: string }[] {
  const norm = normaliseHeading(heading);
  const words = new Set(norm.split(" ").filter((word) => word.length > 2));
  return authorities.filter((authority) => {
    if (!norm || authority.headingNorm === norm) return false;
    if (authority.headingNorm.includes(norm) || norm.includes(authority.headingNorm)) return true;
    const theirs = authority.headingNorm.split(" ").filter((word) => word.length > 2);
    return theirs.filter((word) => words.has(word)).length >= 2;
  });
}

export function seeFromHeadings(marc: MarcRecord): string[] {
  return marc.fields.filter((field) => tagOf(field) === "400" || tagOf(field) === "450").map((field) => headingText(field)).filter(Boolean);
}

/** TOPIC-6: headings that normalise to the same text. */
export function nearDuplicateGroups(headings: { id: number; heading: string }[]): { headingNorm: string; ids: number[] }[] {
  const groups = new Map<string, number[]>();
  for (const heading of headings) {
    const key = normaliseHeading(heading.heading);
    groups.set(key, [...(groups.get(key) ?? []), heading.id]);
  }
  return [...groups.entries()].filter(([, ids]) => ids.length > 1).map(([headingNorm, ids]) => ({ headingNorm, ids }));
}

/** TOPIC-1: $2 codes. LCSH leaves $2 empty. */
export function vocabularyCode(source: "lcsh" | "fast" | "reo" | "local"): string {
  if (source === "lcsh") return "";
  return source;
}

/** TOPIC-4: nothing is written onto a record until a person approves, unless the setting allows an exact LC copy. */
export function suggestionMayApply(input: { status: string; source: string; autoLc: boolean }): boolean {
  if (input.status === "approved") return true;
  return input.autoLc && input.source === "lc-record" && input.status === "pending";
}

/** TOPIC-7: a search matches the heading or a see-from variant. */
export function topicQueryMatches(query: string, heading: string, seeFrom: string[]): boolean {
  const norm = normaliseHeading(query);
  if (!norm) return false;
  return [heading, ...seeFrom].some((candidate) => normaliseHeading(candidate) === norm);
}

/** CAT-8 */
export function batchItemPatch<T extends { id: number; collection: string }>(
  items: T[],
  patch: { collection?: string },
): T[] {
  if (!patch.collection) return [];
  return items.filter((item) => item.collection !== patch.collection).map((item) => ({ ...item, collection: patch.collection! }));
}

/** CAT-9 */
export function needsLcCallNumber(callNumber: string): boolean {
  return callNumber.trim() === "";
}

/** CAT-15 */
export function weeklySummary(revisions: { action: string; entityType: string; at: string; actor: string }[], since: string) {
  const rows = revisions.filter((row) => row.at >= since);
  const byActor = new Map<string, { added: number; edited: number; deleted: number; items: number }>();
  for (const row of rows) {
    const bucket = byActor.get(row.actor) ?? { added: 0, edited: 0, deleted: 0, items: 0 };
    if (row.action === "create" && row.entityType === "records") bucket.added += 1;
    if (row.action === "edit") bucket.edited += 1;
    if (row.action === "delete") bucket.deleted += 1;
    if (row.entityType === "items" && (row.action === "create" || row.action === "delete")) bucket.items += 1;
    byActor.set(row.actor, bucket);
  }
  return [...byActor.entries()].map(([actor, counts]) => ({ actor, ...counts }));
}

export const copySourceSchema = z.object({
  name: z.string().min(1).max(80),
  baseUrl: z.string().url().max(200),
  isbnIndex: z.string().min(1).max(40),
  titleIndex: z.string().min(1).max(40),
  authorIndex: z.string().min(1).max(40),
  schema: z.string().min(1).max(40),
});

export type CopySource = z.infer<typeof copySourceSchema>;

export const defaultCopySource: CopySource = {
  name: "Library of Congress",
  baseUrl: "https://lx2.loc.gov/sru/lcdb",
  isbnIndex: "bath.isbn",
  titleIndex: "bath.title",
  authorIndex: "bath.author",
  schema: "marcxml",
};

/** COPY-3: a minimal record, flagged for review. */
export function openLibraryToMarc(book: {
  title: string;
  authors: string[];
  publisher: string;
  year: string;
  isbn: string;
}): MarcRecord {
  const fields: MarcField[] = [];
  if (book.isbn) fields.push({ "020": { ind1: " ", ind2: " ", subfields: [{ a: book.isbn }] } });
  if (book.authors[0]) fields.push({ "100": { ind1: "1", ind2: " ", subfields: [{ a: book.authors[0] }] } });
  fields.push({ "245": { ind1: "1", ind2: "0", subfields: [{ a: book.title || "Untitled" }] } });
  const publication: MarcSubfield[] = [];
  if (book.publisher) publication.push({ b: book.publisher });
  if (book.year) publication.push({ c: book.year });
  if (publication.length > 0) fields.push({ "264": { ind1: " ", ind2: "1", subfields: publication } });
  fields.push({ "500": { ind1: " ", ind2: " ", subfields: [{ a: "Needs review: imported from Open Library." }] } });
  return { leader: "00000nam a2200000 i 4500", fields };
}

export type KohaItemExport = {
  homeBranch: string;
  currentBranch: string;
  barcode: string;
  callNumber: string;
  itemType: string;
  collection: string;
  location: string;
  enumchron: string;
};

/** KOHA-1: items leave as 952 in the default framework, and 999 $c keeps the biblionumber. */
export function kohaMarc(record: MarcRecord, biblionumber: number | null, items: KohaItemExport[]): MarcRecord {
  const fields = record.fields.filter((field) => tagOf(field) !== "952" && tagOf(field) !== "999");
  if (biblionumber != null) {
    fields.push({ "999": { ind1: " ", ind2: " ", subfields: [{ c: String(biblionumber) }] } });
  }
  for (const item of items) {
    fields.push({
      "952": {
        ind1: " ",
        ind2: " ",
        subfields: kohaSubfields(item),
      },
    });
  }
  return { ...record, fields };
}

/** KOHA-2 */
export function kohaCodeOk(code: string): boolean {
  return /^[A-Z0-9]{1,10}$/.test(code);
}

/** KOHA-5 */
export const KOHA_PATRON_COLUMNS = ["cardnumber", "surname", "firstname", "categorycode", "branchcode", "email", "dateexpiry"] as const;

export function kohaPatronCsv(rows: Record<(typeof KOHA_PATRON_COLUMNS)[number], string>[]): string {
  const body = rows.map((row) => KOHA_PATRON_COLUMNS.map((column) => csv(row[column])).join(","));
  return [KOHA_PATRON_COLUMNS.join(","), ...body].join("\n");
}

function kohaSubfields(item: KohaItemExport): MarcSubfield[] {
  const fields: MarcSubfield[] = [];
  const add = (code: string, value: string) => {
    if (value) fields.push({ [code]: value });
  };
  add("a", item.homeBranch);
  add("b", item.currentBranch);
  add("o", item.callNumber);
  add("p", item.barcode);
  add("y", item.itemType);
  add("8", item.collection);
  add("c", item.location);
  add("h", item.enumchron);
  return fields;
}

function csv(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** KOHA-6: the export a throwaway Koha would be checked against. */
export function exportCountsMatch(database: { records: number; items: number; patrons: number }, exported: { records: number; items: number; patrons: number }): boolean {
  return database.records === exported.records && database.items === exported.items && database.patrons === exported.patrons;
}

/** KOHA-7: these are the consumers to confirm before Koha is switched off. None start confirmed. */
export const KOHA_CONSUMERS = ["Z39.50 responder", "OAI-PMH", "RSS search feeds", "REST API"] as const;

/** REP-8: a usage row never keeps a person, an address, or a browser string. */
export function usageEvent(input: { kind: string; label: string }): { kind: string; label: string } {
  const label = input.label.replace(/\b[\w.+-]+@[\w.-]+\b/g, "").replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "").trim().slice(0, 80);
  return { kind: input.kind.slice(0, 40), label };
}

/** BR-3 */
export function holdReadyText(pickupBranch: string): string {
  return `Ready for pickup at ${pickupBranch}.`;
}

/** BR-4 */
export function phoneReturnBranch(chosen: string, lastChoice: string): { branch: string; ask: boolean } {
  const branch = chosen.trim();
  if (branch) return { branch, ask: false };
  return { branch: lastChoice, ask: true };
}

/** BR-8 */
export function staffMayUseBranch(limit: string | null, branch: string): boolean {
  if (!limit) return true;
  return limit === branch;
}

/** REF-3 */
export function referenceOverrideOk(input: { reference: boolean; dueAt: string; reason: string }): { ok: true } | { ok: false; message: string } {
  if (!input.reference) return { ok: true };
  if (!input.dueAt.trim() || !input.reason.trim()) {
    return { ok: false, message: "A reference copy needs a due date and a reason." };
  }
  return { ok: true };
}

/** KIOSK-4 */
export const KIOSK_IDLE_MS = 120_000;

/** SCAN-3 */
export const SCAN_FORMATS = ["qr_code", "code_128", "code_39", "ean_13"] as const;

/** BRAND-2: secret keys — stored when set, never echoed back in the settings form. */
export const SECRET_SETTING_KEYS = ["google_client_secret", "vapid_private_key", "topic_llm_key", "google_books_api_key"] as const;

export function settingIsSecret(key: string): boolean {
  return (SECRET_SETTING_KEYS as readonly string[]).includes(key);
}

/** LBL-5: the PC42t grid is 8 dots per millimetre. */
export function labelDots(mm: number): number {
  return mmToDots(mm);
}

/** LBL-7 and LBL-10: the starting pair matches the 20 by 40 mm, four-across stock. */
export function starterLabelPair(): { ownership: LabelTemplate; spine: LabelTemplate } {
  const size = { widthMm: 20, heightMm: 40, gapMm: 2, columns: 4 };
  return {
    ownership: {
      name: "ownership",
      ...size,
      elements: [
        { type: "text", xMm: 2, yMm: 2, text: "{{library.shortName}}", fontPt: 7, bold: true },
        { type: "barcode", xMm: 4, yMm: 14, symbology: "qrcode", data: "{{barcode}}", heightMm: 16, humanReadable: false },
      ],
    },
    spine: {
      name: "spine",
      ...size,
      elements: [{ type: "text", xMm: 8, yMm: 4, text: "{{callnumber.lines}}", fontPt: 8, bold: true, rotate: 90 }],
    },
  };
}

export function pairedRow(startColumn: number): LabelTemplate[] {
  const pair = starterLabelPair();
  return labelRow([pair.ownership, pair.spine], startColumn);
}

/** OPAC-3 */
export function lcLetter(value: string): string {
  return value.match(/^[A-Za-z]+/)?.[0]?.slice(0, 1).toUpperCase() ?? "";
}

/** OPAC-8 */
export function analyticsToken(value: string | null | undefined): string | null {
  const token = (value ?? "").trim();
  return /^[A-Za-z0-9_-]{8,64}$/.test(token) ? token : null;
}

/** PWA-4 */
export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(500),
  p256dh: z.string().min(1).max(200),
  auth: z.string().min(1).max(100),
});

/** NOTE-2: one message lists every item for that person. */
export function oneDigest<T extends { patronId: number; title: string }>(rows: T[]): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const row of rows) groups.set(row.patronId, [...(groups.get(row.patronId) ?? []), row]);
  return groups;
}

/** TOPIC-3: a candidate is kept only when it is already a real heading. */
export function subjectCandidates(input: {
  lcSubjects: string[];
  classHeadings: string[];
  modelHeadings: string[];
  known: string[];
}): { heading: string; source: string }[] {
  const known = new Set(input.known.map((heading) => normaliseHeading(heading)));
  const rows = [
    ...input.lcSubjects.map((heading) => ({ heading, source: "lc-record" })),
    ...input.classHeadings.map((heading) => ({ heading, source: "lc-class" })),
    ...input.modelHeadings.map((heading) => ({ heading, source: "model" })),
  ];
  return rows.filter((row) => row.heading.trim() && known.has(normaliseHeading(row.heading)));
}

/** TOPIC-5: a cancelled or renamed heading comes back as the replacement. */
export function headingDrift(local: string, remote: string | null): string | null {
  if (!remote?.trim()) return null;
  return normaliseHeading(local) === normaliseHeading(remote) ? null : remote.trim();
}

/** TOPIC-8: records with no subjects, in id order, one batch at a time. */
export function backfillBatch(records: { id: number; subjects: string[] }[], afterId: number, size: number): number[] {
  return records
    .filter((record) => record.id > afterId && record.subjects.length === 0)
    .sort((a, b) => a.id - b.id)
    .slice(0, size)
    .map((record) => record.id);
}
