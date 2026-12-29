import { NextResponse } from "next/server";
import { ThumbRefused, type ThumbResult } from "./paint";
import { getProject } from "./projects-store";

/** What Thumb AI's routes answer when nothing was started or changed. Server-only. */
export function thumbRefusal(err: ThumbRefused): NextResponse {
  return NextResponse.json({ error: err.code, message: err.message, detail: err.message, errors: [err.message], ...err.more }, { status: err.status });
}

/**
 * What they answer when a run has ended. Some images and a problem can come together: what was made is
 * saved, and the problem says what has to happen next. With only a problem, 409 means nothing was started.
 */
export async function thumbAnswer(result: ThumbResult, joined: boolean): Promise<NextResponse> {
  const { made, errors, problem, provider, model, projectId } = result;
  const about = { provider, model, ...(joined ? { joined: true } : {}) };
  if (made.length) {
    // Partial success is reported, not hidden: 2 of 3 is a usable result the user should
    // know about rather than silently receive.
    return NextResponse.json({ project: await getProject(projectId), partial: errors.length ? errors : undefined, ...(problem ? { problem } : {}), ...about });
  }
  if (problem) {
    const { code, message, token, started } = problem;
    return NextResponse.json({ error: code, message, detail: message, errors, ...(token ? { token } : {}), projectId, ...about }, { status: started ? 502 : 409 });
  }
  // Every error, not just the first: with 3 variations the failures can differ, and
  // seeing only one hides the pattern.
  const detail = errors[0] ?? (result.stoppedAt !== null ? "It was stopped before an image was made." : "generation_failed");
  return NextResponse.json({ error: "generation_failed", detail, errors: errors.length ? errors : [detail], projectId, ...about }, { status: 502 });
}

/** The same for anything a run or a request throws. */
export function thumbError(err: unknown, projectId?: string | null): NextResponse {
  if (err instanceof ThumbRefused) return thumbRefusal(err);
  const detail = (err as Error).message || "generation_failed";
  return NextResponse.json({ error: "generation_failed", detail, errors: [detail], ...(projectId ? { projectId } : {}) }, { status: 502 });
}
