/**
 * The launcher (scripts/start.mjs) as the server sees it.
 *
 * A few things can't be done from inside the server: replacing its own database after a restore,
 * installing or stopping the optional crawler, and reading the log. The launcher is the parent
 * process, so it does them. It listens on 127.0.0.1 with a new secret each time it starts, and passes
 * both down in SEOFY_LAUNCHER_URL and SEOFY_LAUNCHER_TOKEN.
 *
 * Without a launcher (`next start` run by hand) launcher() is null, and the pages that need it say how
 * to start the app. Server-only.
 */

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** What the launcher said about the optional crawler. The same states lib/diagnostics/crawler.ts reads. */
export interface CrawlerStatusInfo {
  state: string;
  detail?: string;
  at?: string;
}

export interface LauncherStatus {
  /** Changes each time the server is started again, so a page can tell a restart has happened. */
  runId: string;
  dataDir: string;
  /** True when RANKNEST_DATA_DIR chose the folder. */
  custom: boolean;
  crawler: CrawlerStatusInfo;
}

/** The launcher's address and secret, or null. Never anything but plain http on 127.0.0.1. */
export function launcher(): { url: string; token: string } | null {
  const token = (process.env.SEOFY_LAUNCHER_TOKEN ?? "").trim();
  if (!TOKEN_RE.test(token)) return null;
  try {
    const u = new URL((process.env.SEOFY_LAUNCHER_URL ?? "").trim());
    const plain = u.protocol === "http:" && u.hostname === "127.0.0.1" && !!u.port && u.pathname === "/";
    return plain && !u.search && !u.hash && !u.username && !u.password ? { url: u.origin, token } : null;
  } catch {
    return null;
  }
}

export const NO_LAUNCHER = "Start RanknestAI with `npm start` to use this.";

export class LauncherError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "LauncherError";
  }
}

/** One call to the launcher. Throws a LauncherError with a sentence the page can show. */
export async function askLauncher<T>(path: string, body?: unknown, timeoutMs = 15_000): Promise<T> {
  const at = launcher();
  if (!at) throw new LauncherError(NO_LAUNCHER, 503);
  let res: Response;
  try {
    res = await fetch(`${at.url}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${at.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch {
    throw new LauncherError("The launcher didn't answer. Restart RanknestAI and try again.", 503);
  }
  const json = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
  if (!res.ok || !json) throw new LauncherError(json?.message || "The launcher couldn't do that.", res.ok ? 502 : res.status);
  return json;
}
