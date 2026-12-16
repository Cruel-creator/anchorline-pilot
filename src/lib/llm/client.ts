// The only module that imports @google/genai (D-10). Every call, including calls that throw or
// return invalid JSON, writes exactly one llm_usage row in a finally block (COST-01).
import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { getDb } from "@/db/client";
import { llmUsage } from "@/db/schema/reporting";
import { systemClock, type Clock } from "@/lib/clock";
import { getGeminiEnv } from "@/lib/env";
import { safeErrorText } from "@/lib/redact";
import { MODEL_PRICES, THOUGHTS_IN_OUTPUT, costUsd, type ModelPrice } from "./pricing";

export interface InteractionLike {
  output_text?: string;
  status?: string;
  usage?: {
    total_input_tokens?: number;
    total_output_tokens?: number;
    total_thought_tokens?: number;
    total_cached_tokens?: number;
    total_tokens?: number;
  };
}

/** The slice of GoogleGenAI used here, so tests can pass a fake. */
export interface GeminiAi {
  interactions: { create(params: Record<string, unknown>): Promise<InteractionLike> };
  models: { get(params: { model: string }): Promise<unknown> };
}

export interface GeminiDeps {
  ai: GeminiAi;
  db: Pick<ReturnType<typeof getDb>, "insert">;
  clock: Clock;
  /** Test seam: defaults to MODEL_PRICES. */
  prices?: Record<string, ModelPrice>;
  /** Test seam: defaults to THOUGHTS_IN_OUTPUT. */
  thoughtsInOutput?: boolean;
}

export function createGeminiDeps(): GeminiDeps {
  const env = getGeminiEnv();
  // Pasted keys often carry whitespace, a line break or wrapping quotes; none is valid in a header.
  const apiKey = env.GEMINI_API_KEY.trim().replace(/^["']+|["']+$/g, "").trim();
  const ai = new GoogleGenAI({ apiKey }) as unknown as GeminiAi;
  return { ai, db: getDb(), clock: systemClock };
}

export type ModelProbe = { available: true } | { available: false; reason: "auth" | "not-found" | "error" };

/** Looks the model ID up through the API. Does not spend tokens. */
export async function probeModel(model: string, deps: Pick<GeminiDeps, "ai">): Promise<ModelProbe> {
  try {
    await deps.ai.models.get({ model });
    return { available: true };
  } catch (err) {
    const status = typeof err === "object" && err !== null ? (err as { status?: unknown }).status : undefined;
    const message = err instanceof Error ? err.message : "";
    if (status === 401 || status === 403 || /\b(401|403)\b|UNAUTHENTICATED|PERMISSION_DENIED|API_KEY_INVALID|API key not valid/.test(message)) {
      return { available: false, reason: "auth" };
    }
    if (status === 404 || /\b404\b|NOT_FOUND/.test(message)) return { available: false, reason: "not-found" };
    return { available: false, reason: "error" };
  }
}

/** True when the API knows the model ID. */
export async function checkModelAvailable(model: string, deps: Pick<GeminiDeps, "ai">): Promise<boolean> {
  return (await probeModel(model, deps)).available;
}

export type SchemaTarget = "default" | "openapi-3.0";

export interface StructuredRequest<S extends z.ZodType> {
  callKind: string;
  model: string;
  systemInstruction: string;
  input: string;
  schema: S;
  temperature?: number;
  refType?: string;
  refId?: string;
}

export interface UsageTokens {
  input: number;
  output: number;
  thought: number;
  cached: number;
  total: number;
}

export interface StructuredResult<T> {
  ok: boolean;
  data?: T;
  invalidReason?: string;
  usage: UsageTokens;
  /** Which of input, output, thought, total the API actually reported (not defaulted to 0). */
  reported: { input: boolean; output: boolean; thought: boolean; total: boolean };
  latencyMs: number;
  finishReason: string | null;
  schemaTarget: SchemaTarget;
  usageRowId: string;
  costUsd: string;
}

const ZERO_USAGE: UsageTokens = { input: 0, output: 0, thought: 0, cached: 0, total: 0 };

function isBadRequest(err: unknown): boolean {
  if (typeof err === "object" && err !== null && "status" in err && (err as { status?: unknown }).status === 400) return true;
  const message = err instanceof Error ? err.message : "";
  return /\b400\b|INVALID_ARGUMENT/.test(message);
}

async function attempt<S extends z.ZodType>(
  req: StructuredRequest<S>,
  schemaTarget: SchemaTarget,
  price: ModelPrice,
  deps: GeminiDeps,
): Promise<StructuredResult<z.infer<S>>> {
  const started = deps.clock.now().getTime();
  const result: StructuredResult<z.infer<S>> = {
    ok: false,
    usage: ZERO_USAGE,
    reported: { input: false, output: false, thought: false, total: false },
    latencyMs: 0,
    finishReason: null,
    schemaTarget,
    usageRowId: "",
    costUsd: "0.000000000",
  };
  let error: string | null = null;
  try {
    const jsonSchema = z.toJSONSchema(req.schema, schemaTarget === "openapi-3.0" ? { target: "openapi-3.0" } : {});
    const interaction = await deps.ai.interactions.create({
      model: req.model,
      system_instruction: req.systemInstruction,
      input: req.input,
      store: false,
      generation_config: {
        thinking_level: "minimal",
        max_output_tokens: 1024,
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      },
      response_format: { type: "text", mime_type: "application/json", schema: jsonSchema },
    });
    const u = interaction.usage ?? {};
    result.usage = {
      input: u.total_input_tokens ?? 0,
      output: u.total_output_tokens ?? 0,
      thought: u.total_thought_tokens ?? 0,
      cached: u.total_cached_tokens ?? 0,
      total: u.total_tokens ?? 0,
    };
    result.reported = {
      input: typeof u.total_input_tokens === "number",
      output: typeof u.total_output_tokens === "number",
      thought: typeof u.total_thought_tokens === "number",
      total: typeof u.total_tokens === "number",
    };
    result.finishReason = interaction.status ?? null;

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(interaction.output_text ?? "");
    } catch {
      result.invalidReason = "json-parse";
      return result;
    }
    const parsed = req.schema.safeParse(parsedJson);
    if (!parsed.success) {
      // Path and code only: issue messages could echo model output.
      const issue = parsed.error.issues[0];
      result.invalidReason = `schema:${issue.path.join(".") || "root"}:${issue.code}`;
      return result;
    }
    result.ok = true;
    result.data = parsed.data;
    return result;
  } catch (err) {
    error = safeErrorText(err);
    throw err;
  } finally {
    result.latencyMs = deps.clock.now().getTime() - started;
    const cost = costUsd(req.model, result.usage, deps.thoughtsInOutput ?? THOUGHTS_IN_OUTPUT, deps.prices ?? MODEL_PRICES);
    result.costUsd = cost.toFixed(9);
    const rows = await deps.db
      .insert(llmUsage)
      .values({
        callKind: req.callKind,
        model: req.model,
        promptTokens: result.usage.input,
        outputTokens: result.usage.output,
        thinkingTokens: result.usage.thought,
        cachedTokens: result.usage.cached,
        priceInPerMtok: price.inPerMTok,
        priceOutPerMtok: price.outPerMTok,
        costUsd: result.costUsd,
        refType: req.refType ?? null,
        refId: req.refId ?? null,
        ok: result.ok,
        finishReason: result.finishReason,
        latencyMs: result.latencyMs,
        error,
      })
      .returning({ id: llmUsage.id });
    result.usageRowId = rows[0]?.id ?? "";
  }
}

/**
 * One structured Gemini call. Fails before any network call when the model has no price row.
 * A thrown API error is logged (ok false, redacted error) and then rethrown; invalid JSON or a
 * schema mismatch is logged and returned as ok false.
 */
export async function callStructured<S extends z.ZodType>(
  req: StructuredRequest<S>,
  deps: GeminiDeps,
): Promise<StructuredResult<z.infer<S>>> {
  const price = (deps.prices ?? MODEL_PRICES)[req.model];
  if (!price) throw new Error("UNKNOWN_MODEL_PRICE");
  try {
    return await attempt(req, "default", price, deps);
  } catch (err) {
    // A 400 can mean the default JSON Schema dialect was rejected (A6): retry once, openapi-3.0.
    if (isBadRequest(err)) return attempt(req, "openapi-3.0", price, deps);
    throw err;
  }
}
