/**
 * POST /api/brand/update { property, name?, customWords?, allowedWords?,
 *                          applyVoice?, applyBanned?, voice? } → { brain }
 *
 * Patch semantics: only keys present with the right type are written, so the client
 * can send a single field. Word lists are trimmed and de-duplicated here rather than
 * in the store, because that's the only place user-typed lists enter the system.
 */

import { type NextRequest, NextResponse } from "next/server";
import { updateBrain } from "@/lib/brand/store";
import { recordBrandVoice } from "@/lib/brain/activity";
import type { BrandVoice } from "@/lib/brand/types";
import { siteToChange } from "../site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const wordList = (value: unknown): string[] | undefined =>
  Array.isArray(value)
    ? Array.from(new Set(value.map((w) => String(w).trim()).filter(Boolean)))
    : undefined;

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as {
    property?: string | null;
    name?: unknown;
    customWords?: unknown;
    allowedWords?: unknown;
    applyVoice?: unknown;
    applyBanned?: unknown;
    voice?: BrandVoice;
  };

  const { property, refused } = await siteToChange(body.property);
  if (refused) return refused;

  const brain = await updateBrain(property, {
    name: typeof body.name === "string" ? body.name.trim() : undefined,
    customWords: wordList(body.customWords),
    allowedWords: wordList(body.allowedWords),
    applyVoice: typeof body.applyVoice === "boolean" ? body.applyVoice : undefined,
    applyBanned: typeof body.applyBanned === "boolean" ? body.applyBanned : undefined,
    voice: body.voice,
  });
  // Refreshes the current build's node (renamed, tone edited) — an edit is not a new build.
  recordBrandVoice(brain);

  return NextResponse.json({ brain });
}
