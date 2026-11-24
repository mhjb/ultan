import { z } from "zod";
import {
  buildCqlQuery,
  deduplicateAndRankHits,
  defaultCopySource,
  normaliseCopyQuery,
  type CopySearchInput,
  type CopySource,
  type NormalisedCopyQuery,
  type RankedCandidate,
  type SourceHit,
} from "../domain/copy-cataloguing.ts";
import { extractRecord, marcRecordSchema, marcXmlToRecord, type MarcRecord } from "../domain/marc.ts";
import { fetchOpenLibrary } from "./openlibrary.ts";

export type CopyHit = {
  title: string;
  author: string;
  isbn: string;
  marc: MarcRecord;
};

export type SourceSearchOutcome = {
  source: { id: string; code: string; name: string; sortOrder: number };
  ok: boolean;
  timedOut: boolean;
  error: string;
  elapsedMs: number;
  hits: SourceHit[];
  fromCache?: boolean;
};

export type CatalogueSearchResult = {
  query: NormalisedCopyQuery;
  outcomes: SourceSearchOutcome[];
  candidates: RankedCandidate[];
};

export type ResponseCache = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
};

export type SourceSearchOptions = {
  fetch?: typeof fetch;
  cache?: ResponseCache | null;
  timeoutMs?: number;
  bypassCache?: boolean;
  onSourceResult?: (outcome: SourceSearchOutcome, partialCandidates: RankedCandidate[]) => void | Promise<void>;
};

/** COPY-12: adapter interface so future Z39.50 or subscription adapters slot behind the same contract. */
export interface CatalogueSourceAdapter {
  protocol: string;
  search(query: NormalisedCopyQuery, source: CopySource, options?: SourceSearchOptions): Promise<SourceSearchOutcome>;
}

const MAX_XML_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 6_000;
const CACHE_TTL_SECONDS = 24 * 60 * 60;
const querySchema = z.string().min(1).max(200);
const cachedHitsSchema = z.array(
  z.object({
    title: z.string(),
    author: z.string(),
    isbn: z.string(),
    marc: marcRecordSchema,
  }),
);

/** Read response text up to a strict byte limit so oversized remote XML cannot exhaust Worker memory. */
export async function readTextWithLimit(response: Response, maxBytes: number = MAX_XML_BYTES): Promise<string> {
  if (!response.body) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw new Error(`Response exceeded ${Math.round(maxBytes / 1024)} KB limit.`);
    }
    return new TextDecoder().decode(buffer);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`Response exceeded ${Math.round(maxBytes / 1024)} KB limit.`);
    }
    chunks.push(value);
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

/** Parse MARCXML (including prefixed tags such as marc:record / mx:datafield) and validate via Zod. */
export function hitsFromMarcXml(xml: string): CopyHit[] {
  const chunks = xml
    .split(/<(?:\w+:)?record(?=[\s>])/)
    .slice(1)
    .map((chunk) => `<record${chunk.split(/<\/(?:\w+:)?record>/)[0] ?? ""}</record>`);
  const hits: CopyHit[] = [];
  for (const chunk of chunks) {
    if (!chunk.includes('tag="245"') && !chunk.includes("tag='245'")) continue;
    try {
      const parsed = marcXmlToRecord(chunk);
      const valid = marcRecordSchema.safeParse(parsed);
      if (!valid.success) continue;
      const marc = valid.data;
      const extracted = extractRecord(marc);
      if (!extracted.title.trim()) continue;
      hits.push({ title: extracted.title.trim(), author: extracted.author.trim(), isbn: extracted.isbns[0] ?? "", marc });
    } catch {
      continue;
    }
  }
  return hits;
}

function defaultCache(): ResponseCache | null {
  try {
    const storage = (globalThis as { caches?: { default?: ResponseCache } }).caches;
    return storage?.default ?? null;
  } catch {
    return null;
  }
}

function cacheRequestFor(source: CopySource, cql: string): Request {
  const url = new URL("https://sru-cache.internal/v1/search");
  url.searchParams.set("source", source.id);
  url.searchParams.set("schema", source.schema);
  url.searchParams.set("q", cql);
  return new Request(url.toString(), { method: "GET" });
}

export const sruAdapter: CatalogueSourceAdapter = {
  protocol: "sru",
  async search(query, source, options = {}) {
    const started = Date.now();
    const sourceRef = { id: source.id, code: source.code, name: source.name, sortOrder: source.sortOrder };
    const cql = buildCqlQuery(query, source);
    if (!cql) {
      return { source: sourceRef, ok: true, timedOut: false, error: "", elapsedMs: 0, hits: [] };
    }

    const cache = options.bypassCache ? null : (options.cache === undefined ? defaultCache() : options.cache);
    const cacheKey = cache ? cacheRequestFor(source, cql) : null;
    if (cache && cacheKey) {
      try {
        const cached = await cache.match(cacheKey);
        if (cached) {
          const parsed = cachedHitsSchema.safeParse(await cached.json());
          if (parsed.success) {
            return {
              source: sourceRef,
              ok: true,
              timedOut: false,
              error: "",
              elapsedMs: Date.now() - started,
              fromCache: true,
              hits: parsed.data.map((hit) => ({ ...hit, source: sourceRef })),
            };
          }
        }
      } catch {
        // Ignore cache read failures.
      }
    }

    const url = new URL(source.baseUrl);
    url.searchParams.set("operation", "searchRetrieve");
    url.searchParams.set("version", source.version);
    url.searchParams.set("recordSchema", source.schema);
    // COPY-11: always send maximumRecords so Koha Zebra returns records instead of count only.
    url.searchParams.set("maximumRecords", "10");
    url.searchParams.set("query", cql);

    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const fetchImpl = options.fetch ?? fetch;
    try {
      const response = await fetchImpl(url, { signal: controller.signal });
      if (!response.ok) {
        return {
          source: sourceRef,
          ok: false,
          timedOut: false,
          error: `HTTP ${response.status}`,
          elapsedMs: Date.now() - started,
          hits: [],
        };
      }
      const xml = await readTextWithLimit(response, MAX_XML_BYTES);
      const rawHits = hitsFromMarcXml(xml);
      if (cache && cacheKey) {
        await cache.put(
          cacheKey,
          new Response(JSON.stringify(rawHits), {
            headers: {
              "content-type": "application/json",
              "cache-control": `public, max-age=${CACHE_TTL_SECONDS}`,
            },
          }),
        ).catch(() => undefined);
      }
      return {
        source: sourceRef,
        ok: true,
        timedOut: false,
        error: "",
        elapsedMs: Date.now() - started,
        hits: rawHits.map((hit) => ({ ...hit, source: sourceRef })),
      };
    } catch (error) {
      const isAbort =
        controller.signal.aborted ||
        (error instanceof Error && (error.name === "AbortError" || /abort/i.test(error.message)));
      return {
        source: sourceRef,
        ok: false,
        timedOut: isAbort,
        error: isAbort ? `Timed out after ${Math.round(timeoutMs / 1000)}s` : (error instanceof Error ? error.message : "Lookup failed"),
        elapsedMs: Date.now() - started,
        hits: [],
      };
    } finally {
      clearTimeout(timer);
    }
  },
};

function adapterFor(protocol: string): CatalogueSourceAdapter {
  if (protocol === "sru") return sruAdapter;
  return sruAdapter;
}

/** COPY-7: query all enabled sources in parallel with 6s timeout each, plus Open Library ISBN fallback (COPY-3). */
export async function searchCatalogueSources(
  input: CopySearchInput,
  sources: CopySource[],
  options: SourceSearchOptions = {},
): Promise<CatalogueSearchResult> {
  const query = normaliseCopyQuery(input);
  if (query.kind === "empty") {
    return { query, outcomes: [], candidates: [] };
  }
  const active = sources
    .filter((source) => source.enabled)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const accumulatedHits: SourceHit[] = [];
  const outcomes: SourceSearchOutcome[] = [];

  await Promise.all(
    active.map(async (source) => {
      const adapter = adapterFor(source.protocol);
      const outcome = await adapter.search(query, source, options);
      outcomes.push(outcome);
      if (outcome.hits.length > 0) {
        accumulatedHits.push(...outcome.hits);
      }
      if (options.onSourceResult) {
        await options.onSourceResult(outcome, deduplicateAndRankHits(accumulatedHits));
      }
    }),
  );

  // COPY-3: Open Library fallback by ISBN when SRU sources yield nothing.
  if (accumulatedHits.length === 0 && query.kind === "isbn") {
    const started = Date.now();
    const olRef = { id: "openlibrary", code: "OL", name: "Open Library", sortOrder: 999 };
    try {
      const marc = await fetchOpenLibrary(query.isbn, options.fetch);
      if (marc) {
        const extracted = extractRecord(marc);
        const hit: SourceHit = {
          source: olRef,
          title: extracted.title,
          author: extracted.author,
          isbn: extracted.isbns[0] ?? query.isbn,
          marc,
        };
        accumulatedHits.push(hit);
        const olOutcome: SourceSearchOutcome = {
          source: olRef,
          ok: true,
          timedOut: false,
          error: "",
          elapsedMs: Date.now() - started,
          hits: [hit],
        };
        outcomes.push(olOutcome);
        if (options.onSourceResult) {
          await options.onSourceResult(olOutcome, deduplicateAndRankHits(accumulatedHits));
        }
      }
    } catch {
      // Open Library fallback is best-effort.
    }
  }

  outcomes.sort((a, b) => a.source.sortOrder - b.source.sortOrder);
  return {
    query,
    outcomes,
    candidates: deduplicateAndRankHits(accumulatedHits),
  };
}

/** COPY-13: test a single configured source with a known ISBN and measure elapsed time. */
export async function testCatalogueSource(
  source: CopySource,
  isbn: string = "9780140449136",
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; count: number; elapsedMs: number; sampleTitle: string; error: string; timedOut: boolean }> {
  const query = normaliseCopyQuery({ isbn });
  const outcome = await adapterFor(source.protocol).search(query, source, {
    fetch: fetchImpl,
    bypassCache: true,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  });
  return {
    ok: outcome.ok,
    count: outcome.hits.length,
    elapsedMs: outcome.elapsedMs,
    sampleTitle: outcome.hits[0]?.title ?? "",
    error: outcome.error,
    timedOut: outcome.timedOut,
  };
}

/** COPY-1: single-source SRU helper preserved for backwards compatibility. */
export async function searchLibraryOfCongress(
  rawQuery: string,
  fetchImpl: typeof fetch = fetch,
  source: CopySource = defaultCopySource,
): Promise<CopyHit[]> {
  const clean = querySchema.parse(rawQuery.trim());
  const query = normaliseCopyQuery({ q: clean });
  const outcome = await sruAdapter.search(query, source, { fetch: fetchImpl, bypassCache: true, timeoutMs: 5000 });
  return outcome.hits.map(({ title, author, isbn, marc }) => ({ title, author, isbn, marc }));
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
  return hitsFromMarcXml(await readTextWithLimit(response, MAX_XML_BYTES)).map((hit) => ({ heading: hit.author || hit.title, marc: hit.marc }));
}
