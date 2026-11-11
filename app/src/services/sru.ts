import { z } from "zod";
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

export async function searchLibraryOfCongress(rawQuery: string, fetchImpl: typeof fetch = fetch): Promise<CopyHit[]> {
  const query = querySchema.parse(rawQuery.trim());
  const isbn = query.replace(/[^0-9Xx]/g, "");
  const cql = isbn.length >= 10 ? `bath.isbn="${isbn}"` : `bath.title="${query.replaceAll('"', "")}"`;
  const url = new URL("https://lx2.loc.gov/sru/lcdb");
  url.searchParams.set("operation", "searchRetrieve");
  url.searchParams.set("version", "1.2");
  url.searchParams.set("recordSchema", "marcxml");
  url.searchParams.set("maximumRecords", "5");
  url.searchParams.set("query", cql);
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
