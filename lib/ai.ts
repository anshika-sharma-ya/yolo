// One place that talks to an AI model: Claude if ANTHROPIC_API_KEY is set, otherwise Gemini if GEMINI_API_KEY is set.
// Every caller has an offline fallback, so yolo still works with neither.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

const claudeKey = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
export const aiName = (): "claude" | "gemini" | null => (claudeKey() ? "claude" : process.env.GEMINI_API_KEY ? "gemini" : null);
export const hasAI = () => aiName() !== null;

/** An AI call failed (quota, billing, outage): log why; the caller then uses its built-in fallback. */
export function aiFailed(e: unknown) {
  console.warn(`AI unavailable, using built-in rules: ${(e as Error).message}`);
}

/** Asks the configured model for JSON matching `schema`. Throws if it refuses or returns nothing usable. */
export async function askAI<S extends z.ZodTypeAny>(schema: S, system: string, user: string, maxTokens = 8000): Promise<z.infer<S>> {
  if (aiName() === "gemini") return askGemini(schema, system, user, maxTokens);
  const res = await new Anthropic().beta.messages.parse({
    model: process.env.YOLO_MODEL ?? "claude-opus-5-5",
    max_tokens: maxTokens,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    messages: [{ role: "user", content: user }],
    output_config: { format: betaZodOutputFormat(schema) },
  });
  if (res.stop_reason === "refusal" || !res.parsed_output) throw new Error("The AI couldn't answer this one.");
  return res.parsed_output;
}

/** Gemini's schema dialect has no anyOf: turn zod's nullable `anyOf [X, null]` into `type: [X, "null"]`, drop `$schema`. */
export function toGeminiSchema(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(toGeminiSchema);
  if (!s || typeof s !== "object") return s;
  const o = { ...(s as Record<string, unknown>) };
  delete o.$schema;
  const any = o.anyOf as Record<string, unknown>[] | undefined;
  if (any?.length === 2 && any.some((x) => x.type === "null")) {
    const other = any.find((x) => x.type !== "null")!;
    delete o.anyOf;
    return toGeminiSchema({ ...other, ...o, type: [other.type, "null"] });
  }
  for (const k of Object.keys(o)) o[k] = toGeminiSchema(o[k]);
  return o;
}

async function askGemini<S extends z.ZodTypeAny>(schema: S, system: string, user: string, maxTokens: number): Promise<z.infer<S>> {
  const model = process.env.GEMINI_MODEL ?? "gemini-3.8-flash";
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": process.env.GEMINI_API_KEY!, "content-type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { maxOutputTokens: maxTokens, responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: toGeminiSchema(z.toJSONSchema(schema)) } } },
    }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${j.error?.message ?? res.statusText}${res.status === 429 ? " (free-tier limit reached, try again in a minute)" : ""}`);
  const text = j.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "";
  // the model proposes; zod checks the shape before anything uses it
  const parsed = schema.safeParse(JSON.parse(text || "null"));
  if (!parsed.success) throw new Error("Gemini's answer didn't have the expected shape.");
  return parsed.data;
}
