import { type NextRequest, NextResponse } from "next/server";
import { siteOrNone } from "@/lib/gsc/requestSite";
import {
  getFlowJob,
  startFactCheckJob,
  startGenerateJob,
  startOutlineJob,
  startRepurposeJob,
  startResearchJob,
} from "@/lib/flow/jobs";
import type { Depth, RepurposeTarget, ResearchDigest } from "@/lib/flow/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type JobBody = {
  kind?: string;
  property?: string | null;
  nodeId?: string | null;
  depth?: string;
  topic?: string;
  request?: string;
  source?: string;
  markdown?: string;
  formatId?: string;
  contentType?: string;
  platform?: string;
  target?: RepurposeTarget | null;
  digest?: ResearchDigest | null;
  context?: string;
  /**
   * The user agreed to the research card (GET /api/flow/research/cost): the research may spend
   * DataForSEO. Anything but `true` runs it on free results — the route never spends unasked.
   */
  paid?: boolean;
};

/**
 * POST /api/flow/job → { jobId, nodeId }
 *
 * One endpoint for all five long-running canvas actions; anything that isn't a
 * recognised `kind` is treated as a generate, which is what the "write about…" box
 * posts. The node id round-trips untouched so the client can route the result back to
 * the node that is waiting on it.
 *
 * `property` is whose Brand Voice, formats and knowledge base are used. It may be left out (none
 * are), but one that's named has to be the account's (lib/gsc/requestSite).
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as JobBody;
  const { property, refused } = await siteOrNone(body.property);
  if (refused) return refused;
  const nodeId = body.nodeId ?? null;
  const depth: Depth = body.depth === "quick" ? "quick" : "deep";
  let jobId: string;

  switch (body.kind) {
    case "research":
      if (!body.topic?.trim()) return NextResponse.json({ error: "no_topic" }, { status: 400 });
      jobId = startResearchJob(body.topic.trim(), depth, nodeId, { paid: body.paid === true });
      break;

    case "repurpose":
      if (!body.source?.trim()) return NextResponse.json({ error: "no_source" }, { status: 400 });
      jobId = startRepurposeJob(
        {
          property,
          source: body.source,
          formatId: body.formatId,
          platform: body.platform,
          target: body.target,
        },
        nodeId,
      );
      break;

    case "outline":
      if (!body.topic?.trim()) return NextResponse.json({ error: "no_topic" }, { status: 400 });
      jobId = startOutlineJob({ property, topic: body.topic.trim() }, nodeId);
      break;

    case "factcheck":
      if (!body.markdown?.trim()) return NextResponse.json({ error: "no_markdown" }, { status: 400 });
      jobId = startFactCheckJob(body.markdown, nodeId);
      break;

    default:
      if (!body.request?.trim() && !body.topic?.trim()) {
        return NextResponse.json({ error: "no_request" }, { status: 400 });
      }
      jobId = startGenerateJob(
        {
          property,
          request: body.request ?? body.topic ?? "",
          topic: body.topic,
          formatId: body.formatId,
          contentType: body.contentType,
          depth,
          digest: body.digest ?? null,
          context: body.context,
          paidResearch: body.paid === true,
        },
        nodeId,
      );
  }

  return NextResponse.json({ jobId, nodeId });
}

/** GET /api/flow/job?jobId=… → the job state the canvas polls. */
export async function GET(req: NextRequest) {
  const jobId = req.nextUrl.searchParams.get("jobId");
  if (!jobId) return NextResponse.json({ error: "no_job" }, { status: 400 });
  const job = getFlowJob(jobId);
  return job ? NextResponse.json(job) : NextResponse.json({ error: "not_found" }, { status: 404 });
}
