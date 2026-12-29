import { NextResponse } from "next/server";
import type { RenderSlideError } from "./render";

/** What a route answers when a slide's image wasn't made or saved. Server-only. */
export function renderSlideRefusal(err: RenderSlideError): NextResponse {
  // The older codes have no sentence of their own: their message is the code.
  const message = err.code !== "image_failed" && err.message !== err.code ? { message: err.message } : {};
  return NextResponse.json({ error: err.code === "image_failed" ? err.message : err.code, ...message, ...err.more }, { status: err.status });
}
