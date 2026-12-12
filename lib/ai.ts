// One place that talks to Claude. Every caller has an offline fallback, so yolo works without a key.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

export const hasClaude = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

/** Asks Claude for JSON matching `schema`. Throws if Claude refuses or returns nothing usable. */
export async function askClaude<S extends z.ZodTypeAny>(schema: S, system: string, user: string, maxTokens = 8000): Promise<z.infer<S>> {
  const res = await new Anthropic().beta.messages.parse({
    model: process.env.YOLO_MODEL ?? "claude-opus-5-5",
    max_tokens: maxTokens,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    messages: [{ role: "user", content: user }],
    output_config: { format: betaZodOutputFormat(schema) },
  });
  if (res.stop_reason === "refusal" || !res.parsed_output) throw new Error("Claude couldn't answer this one.");
  return res.parsed_output;
}
