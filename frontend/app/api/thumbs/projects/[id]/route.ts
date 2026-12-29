import { NextResponse } from "next/server";
import { deleteProject, getProject } from "@/lib/thumbs/projects-store";
import { forgetThumb } from "@/lib/brain/activity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = await getProject(id);
  if (!project) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({ project });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  await deleteProject(id);
  // A deleted thumbnail is forgotten by the Brain too.
  await forgetThumb(id);
  return NextResponse.json({ ok: true });
}
