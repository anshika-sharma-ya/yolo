// One place that talks to an AI model. Providers are tried in order (Claude, Groq, Gemini) among those with a key set;
// if one fails (quota, billing, outage) the next one is tried. Every caller also has an offline fallback.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

type Provider = "claude" | "groq" | "gemini";
const providers = (): Provider[] => [
  ...(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN ? (["claude"] as const) : []),
  ...(process.env.GROQ_API_KEY ? (["groq"] as const) : []),
  ...(process.env.GEMINI_API_KEY ? (["gemini"] as const) : []),
];
export const aiName = (): Provider | null => providers()[0] ?? null;
export const hasAI = () => aiName() !== null;

/** An AI call failed (quota, billing, outage): log why; the caller then uses its built-in fallback. */
export function aiFailed(e: unknown) {
  console.warn(`AI unavailable, using built-in rules: ${(e as Error).message}`);
}

/** Asks the configured models, in order, for JSON matching `schema`. Throws only if every one fails. */
export async function askAI<S extends z.ZodTypeAny>(schema: S, system: string, user: string, maxTokens = 8000): Promise<z.infer<S>> {
  let last: unknown = new Error("No AI key is set");
  for (const p of providers()) {
    try {
      if (p === "groq") return await askGroq(schema, system, user, maxTokens);
      if (p === "gemini") return await askGemini(schema, system, user, maxTokens);
      return await askClaude(schema, system, user, maxTokens);
    } catch (e) {
      last = e;
      console.warn(`${p} failed, trying the next AI provider: ${(e as Error).message}`);
    }
  }
  throw last;
}

async function askClaude<S extends z.ZodTypeAny>(schema: S, system: string, user: string, maxTokens: number): Promise<z.infer<S>> {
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

/** Groq's strict mode: every property required, additionalProperties false, no length keywords. */
export function toStrictSchema(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(toStrictSchema);
  if (!s || typeof s !== "object") return s;
  const o = { ...(s as Record<string, unknown>) };
  for (const k of ["$schema", "minItems", "maxItems", "minLength", "maxLength", "format", "pattern", "default"]) delete o[k];
  if (o.type === "object" && o.properties) {
    o.required = Object.keys(o.properties as object);
    o.additionalProperties = false;
  }
  for (const k of Object.keys(o)) o[k] = toStrictSchema(o[k]);
  return o;
}

async function askGroq<S extends z.ZodTypeAny>(schema: S, system: string, user: string, maxTokens: number): Promise<z.infer<S>> {
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.GROQ_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: process.env.GROQ_MODEL ?? "openai/gpt-oss-120b",
      max_completion_tokens: maxTokens,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: toStrictSchema(z.toJSONSchema(schema)) } },
    }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Groq ${res.status}: ${j.error?.message ?? res.statusText}${res.status === 429 ? " (free-tier rate limit, try again in a minute)" : ""}`);
  // the model proposes; zod checks the shape before anything uses it
  const parsed = schema.safeParse(JSON.parse(j.choices?.[0]?.message?.content || "null"));
  if (!parsed.success) throw new Error("Groq's answer didn't have the expected shape.");
  return parsed.data;
}
