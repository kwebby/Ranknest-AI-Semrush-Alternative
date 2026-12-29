/**
 * Settings → API Keys. Reads which integrations are configured, and saves new keys.
 *
 * Secret VALUES are never sent to the browser — GET answers with a booleans-only
 * `present` map so the form can show "configured" without ever round-tripping a key.
 * POST takes the form's camelCase field names and writes the real env var names to
 * the user's .env.local (see lib/env-file), which every integration reads through
 * envValue() so a new key takes effect without restarting the app.
 *
 * Blank fields are ignored rather than treated as deletions: the form submits every
 * field on every save, and a masked/untouched input arrives empty.
 */

import { NextResponse, type NextRequest } from "next/server";
import { readEnvFile, writeEnvValues } from "@/lib/env-file";
// The field → env var list and the `present` map live in lib/env-keys, so AI chat's app_status
// reports exactly what this form shows as configured.
import { presentKeys, SECRET_KEYS } from "@/lib/env-keys";
import { credsSource } from "@/lib/gsc/store";
import { refuseCrossSite } from "@/lib/http/sameOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Non-secret preferences saved through the same form. AI_PROVIDER is "openrouter" | "openai" for
 * an API key, or "chatgpt" | "claude" for "Use my ChatGPT plan" / "Use my Claude plan"; with a
 * plan, AI_MODEL is that plan's bare model id or "default" (lib/ai/provider activeConfig). A plan
 * login never passes through here or .env.local — see lib/ai/plans.
 */
const PREFERENCE_KEYS = {
  aiProvider: "AI_PROVIDER",
  aiModel: "AI_MODEL",
} as const;

/** GET → which keys exist (never their values) + the current AI provider/model. */
export async function GET() {
  const file = await readEnvFile();
  const value = (key: string) => process.env[key] || file[key] || "";

  return NextResponse.json({
    present: await presentKeys(),
    credsSource: await credsSource(),
    ai: {
      provider: value("AI_PROVIDER") || "openrouter",
      model: value("AI_MODEL"),
    },
  });
}

/**
 * POST → persist the non-empty fields; answers with the env var names written.
 *
 * Guarded like every other write (lib/http/sameOrigin): this route switches where text AI runs
 * (AI_PROVIDER "chatgpt" | "claude" spends the user's own plan) and overwrites API keys, so a
 * web page on another site must not be able to send it. Every in-app caller already sends JSON
 * from the same origin.
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const updates: Record<string, string> = {};
  for (const [field, envName] of Object.entries({ ...SECRET_KEYS, ...PREFERENCE_KEYS })) {
    const value = body[field];
    if (typeof value === "string" && value.trim()) updates[envName] = value.trim();
  }

  const written = await writeEnvValues(updates);
  // What the app was started with wins over what's saved here (lib/env-file envValue), so say so instead of "saved".
  const fixed = written.filter((name) => process.env[name] && process.env[name] !== updates[name]);
  return NextResponse.json({
    ok: true,
    written,
    credsSource: await credsSource(),
    note: fixed.length
      ? `Saved, but ${fixed.join(", ")} ${fixed.length === 1 ? "is" : "are"} also in the settings RanknestAI was started with (.env.local beside package.json, or the container's environment), and those are used first. Change ${fixed.length === 1 ? "it" : "them"} there and restart.`
      : written.length
        ? "Saved on this computer. It works right away."
        : "Nothing to save (all fields empty).",
  });
}
