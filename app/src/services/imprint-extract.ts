import { z } from "zod";
import type { Database } from "../db/database.ts";
import { setting } from "../db/queries.ts";
import {
  IMPRINT_JSON_SCHEMA,
  IMPRINT_SYSTEM_PROMPT,
  estimateExtractionCost,
  imprintExtractionSchema,
  sanitizeExtraction,
  type ImprintExtraction,
  type PhotoSlot,
} from "../domain/imprint.ts";

export type VisionConfig = {
  provider: string;
  model: string;
  gatewayUrl: string;
  monthlyCapNzd: number;
  nzdPerUsd: number;
  inputUsdPerM: number;
  outputUsdPerM: number;
};

export type MonthlySpend = {
  month: string;
  totalNzd: number;
  calls: number;
};

const openAiResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
        }),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
    })
    .optional(),
});

function parseNumberSetting(raw: string | null, fallback: number, min = 0): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

export async function loadVisionConfig(db: Database, defaults: { gatewayUrl?: string } = {}): Promise<VisionConfig> {
  const provider = (await setting(db, "vision_provider"))?.trim() || "openai";
  const model = (await setting(db, "vision_model"))?.trim() || "gpt-6-luna";
  const gatewayUrl =
    (await setting(db, "vision_gateway_url"))?.trim() ||
    defaults.gatewayUrl?.trim() ||
    "https://api.openai.com/v1";
  const monthlyCapNzd = parseNumberSetting(await setting(db, "vision_monthly_cap_nzd"), 2, 0);
  const nzdPerUsd = parseNumberSetting(await setting(db, "vision_nzd_per_usd"), 1.7, 0.1);
  const inputUsdPerM = parseNumberSetting(await setting(db, "vision_input_usd_per_m"), 0.1, 0);
  const outputUsdPerM = parseNumberSetting(await setting(db, "vision_output_usd_per_m"), 0.5, 0);
  return { provider, model, gatewayUrl, monthlyCapNzd, nzdPerUsd, inputUsdPerM, outputUsdPerM };
}

export async function monthlyVisionSpend(db: Database, now: Date): Promise<MonthlySpend> {
  const month = now.toISOString().slice(0, 7);
  const row = await db.get<{ total: number | null; calls: number | null }>(
    "select coalesce(sum(cost_nzd), 0) as total, count(*) as calls from ai_usage where month = ?",
    [month],
  );
  return {
    month,
    totalNzd: Number((row?.total ?? 0).toFixed(4)),
    calls: row?.calls ?? 0,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const SLOT_LABELS: Record<PhotoSlot, string> = {
  title_page: "Photo 1 (title_page): Title page",
  imprint_page: "Photo 2 (imprint_page): Back of title page / copyright / CIP page",
  cover_spine: "Photo 3 (cover_spine): Cover or spine",
  unknown: "Book photograph",
};

export type ExtractImprintResult =
  | {
      ok: true;
      extraction: ImprintExtraction;
      usage: {
        model: string;
        inputTokens: number;
        outputTokens: number;
        costUsd: number;
        costNzd: number;
      };
    }
  | {
      ok: false;
      status: number;
      message: string;
    };

/** IMG-3 & IMG-6: call vision model via Cloudflare AI Gateway, validate JSON, log token cost only, discard photos. */
export async function extractFromImprintPhotos(
  db: Database,
  input: {
    photos: { slot: PhotoSlot; bytes: Uint8Array; type: string }[];
    actor: string;
    now: Date;
    apiKey?: string;
    gatewayUrl?: string;
    gatewayToken?: string;
    modelOverride?: string;
    fetch?: typeof fetch;
  },
): Promise<ExtractImprintResult> {
  if (input.photos.length === 0) {
    return { ok: false, status: 400, message: "Upload at least one photograph of the book." };
  }
  const apiKey = input.apiKey?.trim();
  if (!apiKey) {
    return { ok: false, status: 503, message: "Photo extraction is not configured (missing VISION_API_KEY)." };
  }
  const config = await loadVisionConfig(db, { gatewayUrl: input.gatewayUrl });
  const model = input.modelOverride?.trim() || config.model;
  const spend = await monthlyVisionSpend(db, input.now);
  if (config.monthlyCapNzd > 0 && spend.totalNzd >= config.monthlyCapNzd) {
    return {
      ok: false,
      status: 429,
      message: `Monthly photo extraction cap reached (NZ$${spend.totalNzd.toFixed(2)} / NZ$${config.monthlyCapNzd.toFixed(2)}).`,
    };
  }

  const userContent: ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string; detail: "high" } })[] = [
    {
      type: "text",
      text: "Extract the printed bibliographic fields from these book photographs. Identify each field's source slot and confidence.",
    },
  ];
  for (const photo of input.photos.slice(0, 3)) {
    const mime = /^image\/(jpeg|png|webp)$/i.test(photo.type) ? photo.type : "image/jpeg";
    userContent.push({ type: "text", text: SLOT_LABELS[photo.slot] });
    userContent.push({
      type: "image_url",
      image_url: {
        url: `data:${mime};base64,${bytesToBase64(photo.bytes)}`,
        detail: "high",
      },
    });
  }

  const endpoint = `${config.gatewayUrl.replace(/\/$/, "")}/chat/completions`;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${apiKey}`,
  };
  if (input.gatewayToken?.trim()) {
    headers["cf-aig-authorization"] = `Bearer ${input.gatewayToken.trim()}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  const fetchImpl = input.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        reasoning_effort: "low",
        messages: [
          { role: "system", content: IMPRINT_SYSTEM_PROMPT },
          { role: "user", content: userContent },
        ],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "imprint_extraction",
            strict: true,
            schema: IMPRINT_JSON_SCHEMA,
          },
        },
      }),
    });
  } catch (error) {
    const aborted = controller.signal.aborted;
    return {
      ok: false,
      status: 504,
      message: aborted ? "Photo extraction timed out." : `Photo extraction request failed: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    return { ok: false, status: 502, message: `Vision model returned HTTP ${response.status}.` };
  }

  const rawPayload: unknown = await response.json().catch(() => null);
  const outer = openAiResponseSchema.safeParse(rawPayload);
  const content = outer.success ? (outer.data.choices[0]?.message.content ?? "") : "";
  if (!outer.success || !content) {
    return { ok: false, status: 502, message: "Vision model returned an empty or unexpected response." };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(content);
  } catch {
    return { ok: false, status: 502, message: "Vision model output was not valid JSON." };
  }

  const validated = imprintExtractionSchema.safeParse(parsedJson);
  if (!validated.success) {
    return { ok: false, status: 502, message: "Vision model output did not match the extraction schema." };
  }

  const extraction = sanitizeExtraction(validated.data);
  const inputTokens = outer.data.usage?.prompt_tokens ?? outer.data.usage?.input_tokens ?? 0;
  const outputTokens = outer.data.usage?.completion_tokens ?? outer.data.usage?.output_tokens ?? 0;
  const { costUsd, costNzd } = estimateExtractionCost(
    { inputTokens, outputTokens },
    { inputUsdPerM: config.inputUsdPerM, outputUsdPerM: config.outputUsdPerM, nzdPerUsd: config.nzdPerUsd },
  );

  // IMG-6: keep only model, token counts and cost — never store images.
  await db.run(
    `insert into ai_usage (at, month, actor, provider, model, input_tokens, output_tokens, cost_usd, cost_nzd)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.now.toISOString(),
      input.now.toISOString().slice(0, 7),
      input.actor,
      config.provider,
      model,
      inputTokens,
      outputTokens,
      costUsd,
      costNzd,
    ],
  );

  return {
    ok: true,
    extraction,
    usage: { model, inputTokens, outputTokens, costUsd, costNzd },
  };
}
