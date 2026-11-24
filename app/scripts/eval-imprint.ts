import { existsSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { applyMigrationFiles } from "../src/db/migrate.ts";
import { openSqlite } from "../src/db/sqlite.ts";
import { PHOTO_SLOTS, type ImprintExtraction, type PhotoSlot } from "../src/domain/imprint.ts";
import { extractFromImprintPhotos } from "../src/services/imprint-extract.ts";

const evalCaseSchema = z.object({
  id: z.string().min(1),
  label: z.string().default(""),
  photos: z
    .array(
      z.object({
        slot: z.enum(PHOTO_SLOTS),
        path: z.string().min(1),
      }),
    )
    .min(1),
  expected: z.object({
    title: z.string().optional(),
    subtitle: z.string().optional(),
    author: z.string().optional(),
    publisher: z.string().optional(),
    place: z.string().optional(),
    year: z.string().optional(),
    edition: z.string().optional(),
    isbn: z.string().optional(),
    cipPresent: z.boolean().optional(),
    cipLcClass: z.string().optional(),
  }),
});

function norm(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function mimeFor(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  return "image/jpeg";
}

function compareFields(expected: z.infer<typeof evalCaseSchema>["expected"], got: ImprintExtraction) {
  const checks: { field: string; ok: boolean; want: string; actual: string }[] = [];
  const check = (field: string, want: string | undefined, actual: string | null | undefined) => {
    if (want === undefined) return;
    checks.push({ field, ok: norm(want) === norm(actual), want, actual: actual ?? "" });
  };
  check("title", expected.title, got.title.value);
  check("subtitle", expected.subtitle, got.subtitle?.value);
  check("author", expected.author, got.contributors[0]?.name);
  check("publisher", expected.publisher, got.publisher?.value);
  check("place", expected.place, got.place?.value);
  check("year", expected.year, got.year?.value);
  check("edition", expected.edition, got.edition?.value);
  check("isbn", expected.isbn, got.isbns[0]?.value);
  if (expected.cipPresent !== undefined) {
    checks.push({
      field: "cipPresent",
      ok: Boolean(got.cip?.present) === expected.cipPresent,
      want: String(expected.cipPresent),
      actual: String(Boolean(got.cip?.present)),
    });
  }
  if (expected.cipLcClass !== undefined) {
    check("cipLcClass", expected.cipLcClass, got.cip?.lcClass?.value);
  }
  const cipHallucination = expected.cipPresent === false && Boolean(got.cip?.present || got.cip?.lcClass?.value || got.cip?.subjects.length);
  return { checks, cipHallucination };
}

async function main() {
  const dirArgIndex = process.argv.indexOf("--dir");
  const evalDir = resolve(
    dirArgIndex >= 0 && process.argv[dirArgIndex + 1]
      ? process.argv[dirArgIndex + 1]!
      : fileURLToPath(new URL("../../local/imprint-eval", import.meta.url)),
  );
  const casesPath = join(evalDir, "cases.json");
  if (!existsSync(casesPath)) {
    console.error(`Eval dataset not found at ${casesPath}.`);
    console.error("Create cases.json with [{ id, label, photos: [{ slot, path }], expected: { ... } }].");
    process.exit(1);
  }
  const apiKey = process.env.VISION_API_KEY?.trim();
  if (!apiKey) {
    console.error("VISION_API_KEY environment variable is required to run eval:imprint.");
    process.exit(1);
  }

  const cases = z.array(evalCaseSchema).parse(JSON.parse(readFileSync(casesPath, "utf8")));
  const db = openSqlite();
  await applyMigrationFiles(db, fileURLToPath(new URL("../migrations", import.meta.url)));

  let totalFields = 0;
  let matchedFields = 0;
  let hallucinations = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalUsd = 0;
  let totalNzd = 0;

  for (const item of cases) {
    const photos: { slot: PhotoSlot; bytes: Uint8Array; type: string }[] = item.photos.map((photo) => {
      const fullPath = resolve(evalDir, photo.path);
      return {
        slot: photo.slot,
        bytes: new Uint8Array(readFileSync(fullPath)),
        type: mimeFor(fullPath),
      };
    });
    const res = await extractFromImprintPhotos(db, {
      photos,
      actor: "eval:imprint",
      now: new Date(),
      apiKey,
      gatewayUrl: process.env.AI_GATEWAY_URL,
      gatewayToken: process.env.AI_GATEWAY_TOKEN,
      modelOverride: process.env.VISION_MODEL,
    });
    if (!res.ok) {
      console.log(`FAIL ${item.id} (${item.label}): ${res.message}`);
      continue;
    }
    totalInputTokens += res.usage.inputTokens;
    totalOutputTokens += res.usage.outputTokens;
    totalUsd += res.usage.costUsd;
    totalNzd += res.usage.costNzd;
    const compared = compareFields(item.expected, res.extraction);
    if (compared.cipHallucination) hallucinations += 1;
    const passed = compared.checks.filter((c) => c.ok).length;
    totalFields += compared.checks.length;
    matchedFields += passed;
    console.log(
      `${item.id} (${item.label || "book"}): ${passed}/${compared.checks.length} fields, ` +
      `tokens ${res.usage.inputTokens}/${res.usage.outputTokens}, US$${res.usage.costUsd.toFixed(5)}`,
    );
    for (const check of compared.checks.filter((c) => !c.ok)) {
      console.log(`  miss ${check.field}: expected "${check.want}", got "${check.actual}"`);
    }
  }

  const pct = totalFields > 0 ? ((matchedFields / totalFields) * 100).toFixed(1) : "0.0";
  console.log(`\nSummary: ${matchedFields}/${totalFields} fields matched (${pct}%), non-CIP hallucinations: ${hallucinations}`);
  console.log(`Tokens: ${totalInputTokens} in / ${totalOutputTokens} out, total US$${totalUsd.toFixed(5)} (NZ$${totalNzd.toFixed(5)})`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
