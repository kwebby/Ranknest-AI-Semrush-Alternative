/**
 * The template library, distilled from the same study as the scores (lib/x/score/model.data).
 *
 * Seeded on first read so a fresh install has a full library without a migration step. The
 * seed is structural only — the study's word-level findings are a 2026 AI-news vocabulary and
 * do not transfer to other niches.
 */

import { NextResponse } from "next/server";
import { listTemplates, seedTemplates } from "@/lib/x/profiles";
import { X_TEMPLATE_SEED } from "@/lib/x/templates/seed";

export const dynamic = "force-dynamic";

export async function GET() {
  let templates = await listTemplates();
  if (!templates.length && X_TEMPLATE_SEED.length) {
    await seedTemplates(
      X_TEMPLATE_SEED.map((t) => ({
        slug: t.slug, name: t.name, shape: t.shape, description: t.description,
        skeleton: t.skeleton, example: t.example, bestFormat: t.bestFormat,
        reachLift: t.reachLift, savesLift: t.savesLift, sampleN: t.sampleN,
        significant: t.significant,
      })),
    );
    templates = await listTemplates();
  }
  return NextResponse.json({ templates });
}
