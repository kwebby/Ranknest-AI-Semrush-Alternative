/**
 * X Master's requests to the app. None of them throws: a change that didn't happen always comes back
 * with a reason to show, and a list that couldn't be read is never mistaken for an empty one.
 */

export type Sent<T> =
  | { ok: true; status: number; data: T; reason: null }
  /** `status` 0: no answer came back, so it may or may not have happened. `data` is what the app said, if anything. */
  | { ok: false; status: number; data: T | null; reason: string };

export const NO_ANSWER = "RanknestAI didn't answer, so this may not have been done. Check that it's still running, then try again.";

/**
 * Sends a change, a file, or anything that can cost money. `place` says where a paid result goes (ids only),
 * so it's still put there if this page is left before it arrives (lib/x/paid). "GET" is only for a paid
 * read: use `read` for anything that's free.
 */
export async function send<T extends object>(
  method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: object | FormData, place?: string,
): Promise<Sent<T>> {
  let res: Response;
  let data: (T & { error?: unknown; message?: unknown }) | null;
  const form = body instanceof FormData;
  const headers = { ...(body && !form ? { "content-type": "application/json" } : {}), ...(place ? { "x-rn-place": place } : {}) };
  try {
    res = await fetch(url, {
      method,
      ...(method === "GET" ? { cache: "no-store" as const } : {}),
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(body ? { body: form ? body : JSON.stringify(body) } : {}),
    });
  } catch {
    return { ok: false, status: 0, data: null, reason: NO_ANSWER };
  }
  try {
    data = await res.json();
  } catch {
    // A page isn't an answer: a request the app sends somewhere else (to sign in, say) ends in one, with status 200.
    if (res.ok && /\bhtml\b/i.test(res.headers.get("content-type") ?? "")) {
      return { ok: false, status: res.status, data: null, reason: "RanknestAI couldn't do that: it answered with a page instead. Try again." };
    }
    // An answer cut off half-way may be a change that worked.
    return { ok: false, status: res.ok ? 0 : res.status, data: null, reason: res.ok ? NO_ANSWER : `RanknestAI couldn't do that (error ${res.status}). Try again.` };
  }
  if (res.ok && data && typeof data === "object" && !data.error) return { ok: true, status: res.status, data, reason: null };
  const said = [data?.message, data?.error].find((x) => typeof x === "string" && x.trim()) as string | undefined;
  return { ok: false, status: res.status, data: data && typeof data === "object" ? data : null, reason: said ?? `RanknestAI couldn't do that (error ${res.status}). Try again.` };
}

/** Null when something was deleted, else why it wasn't. Only the app saying it's done counts. */
export async function remove(url: string): Promise<string | null> {
  const r = await send<{ ok?: boolean }>("DELETE", url);
  return r.ok ? (r.data.ok === true ? null : "RanknestAI didn't say whether that was deleted. Check, then try again.") : r.reason;
}

/** Reads something, or null when it couldn't be read. Keep what's on screen then: it isn't empty. */
export async function read<T extends object>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    const data = (await res.json()) as (T & { error?: unknown }) | null;
    return res.ok && data && typeof data === "object" && !data.error ? data : null;
  } catch {
    return null;
  }
}
