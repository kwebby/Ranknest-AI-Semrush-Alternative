import { type NextRequest, NextResponse } from "next/server";
import { listProjects, saveProject } from "@/lib/thumbs/projects-store";
import type { ThumbSpec } from "@/lib/thumbs/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET  /api/thumbs/projects        → recent projects with their variants
 * POST /api/thumbs/projects        → create or update (the wizard saves on every step)
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const perPage = Math.min(Math.max(Number(q.get("perPage")) || 20, 1), 100);
  const page = Math.max(Number(q.get("page")) || 0, 0);
  const { projects, total } = await listProjects({
    limit: perPage,
    offset: page * perPage,
    search: q.get("q") ?? undefined,
  });
  return NextResponse.json({
    projects,
    total,
    page,
    perPage,
    pageCount: Math.max(1, Math.ceil(total / perPage)),
  });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { id?: string; spec?: ThumbSpec } | null;
  if (!body?.spec) return NextResponse.json({ error: "spec_required" }, { status: 400 });
  const project = await saveProject({ id: body.id ?? null, spec: body.spec });
  if (!project) return NextResponse.json({ error: "db_unavailable" }, { status: 503 });
  return NextResponse.json({ project });
}
