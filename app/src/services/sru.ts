import { z } from "zod";
import { defaultCopySource, type CopySource } from "../domain/finish.ts";
import { extractRecord, marcXmlToRecord, type MarcRecord } from "../domain/marc.ts";

export type CopyHit = {
  title: string;
  author: string;
  isbn: string;
  marc: MarcRecord;
};

const querySchema = z.string().min(1).max(200);

export function hitsFromMarcXml(xml: string): CopyHit[] {
  const chunks = xml.split(/<record\b/).slice(1).map((chunk) => `<record${chunk.split("</record>")[0] ?? ""}</record>`);
  const hits: CopyHit[] = [];
  for (const chunk of chunks) {
    if (!chunk.includes("tag=\"245\"") && !chunk.includes("tag='245'")) continue;
    try {
      const marc = marcXmlToRecord(chunk);
      const extracted = extractRecord(marc);
      hits.push({ title: extracted.title.trim(), author: extracted.author.trim(), isbn: extracted.isbns[0] ?? "", marc });
    } catch {
      continue;
    }
  }
  return hits;
}

export async function searchLibraryOfCongress(rawQuery: string, fetchImpl: typeof fetch = fetch, source: CopySource = defaultCopySource): Promise<CopyHit[]> {
  const query = querySchema.parse(rawQuery.trim());
  const isbn = query.replace(/[^0-9Xx]/g, "");
  const index = isbn.length >= 10 ? source.isbnIndex : source.titleIndex;
  const term = isbn.length >= 10 ? isbn : query.replaceAll('"', "");
  const url = new URL(source.baseUrl);
  url.searchParams.set("operation", "searchRetrieve");
  url.searchParams.set("version", "1.2");
  url.searchParams.set("recordSchema", source.schema);
  url.searchParams.set("maximumRecords", "5");
  url.searchParams.set("query", `${index}="${term}"`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  let response: Response;
  try {
    response = await fetchImpl(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) return [];
  return hitsFromMarcXml(await response.text());
}

const authoritySchema = z.string().min(1).max(300);

/** AUTH-5: Library of Congress Name Authority File. */
export async function searchNameAuthorities(heading: string, fetchImpl: typeof fetch = fetch): Promise<{ heading: string; marc: MarcRecord }[]> {
  const url = new URL("https://lx2.loc.gov/sru/authorities");
  url.searchParams.set("operation", "searchRetrieve");
  url.searchParams.set("version", "1.2");
  url.searchParams.set("recordSchema", "marcxml");
  url.searchParams.set("maximumRecords", "5");
  url.searchParams.set("query", `bath.personalName="${authoritySchema.parse(heading).replaceAll('"', "")}"`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  let response: Response;
  try {
    response = await fetchImpl(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) return [];
  return hitsFromMarcXml(await response.text()).map((hit) => ({ heading: hit.author || hit.title, marc: hit.marc }));
}
