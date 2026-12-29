/**
 * Asks one of the app's routes. When something goes wrong, the user gets the server's own words, and
 * never a code ("unknown_property") or an empty answer that looks like a real one. No React here.
 */

export type Answer<T> = { data: T; problem?: undefined } | { data?: undefined; problem: string };

const NO_ANSWER = "The app didn’t answer. Check that it’s still running, then try again.";

/** What a route says to the user (`message`), or null. One word isn't a sentence: it's a code. */
export function messageIn(json: unknown): string | null {
  const message = (json as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" && /\S\s+\S/.test(message) ? message.trim() : null;
}

/** `otherwise` is what to say when the route refused without saying why. */
export async function ask<T extends object>(url: string, otherwise: string, init?: RequestInit): Promise<Answer<T>> {
  try {
    const res = await fetch(url, init);
    const json = (await res.json().catch(() => null)) as T | null;
    return res.ok && json && typeof json === "object" ? { data: json } : { problem: messageIn(json) ?? otherwise };
  } catch {
    return { problem: NO_ANSWER };
  }
}

export const postJson = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Starts a background job (POST /api/flow/job): its id, or why it didn't start. */
export async function startJob(body: Record<string, unknown>): Promise<Answer<{ jobId: string }>> {
  const otherwise = "This couldn’t be started. Try again.";
  const { data, problem } = await ask<{ jobId?: unknown }>("/api/flow/job", otherwise, postJson(body));
  if (problem !== undefined) return { problem };
  return typeof data.jobId === "string" && data.jobId ? { data: { jobId: data.jobId } } : { problem: messageIn(data) ?? otherwise };
}

/**
 * Why a job that started didn't finish, in words. The job list is kept in memory, so a job that isn't
 * there any more ended when the app restarted.
 */
export const jobProblem = (error: string | null | undefined): string =>
  !error || error === "failed" ? "This didn’t finish. Try again." : error === "lost job" || error === "not_found" ? "The app restarted before this was done. Try again." : error;
