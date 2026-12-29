/**
 * The one-shot loopback server that receives OpenAI's redirect after the browser sign-in. It runs
 * inside the Next server process.
 *
 *   - listens on 127.0.0.1 AND ::1 on the same port (so `localhost`, the redirect URI's host, reaches
 *     us whichever address it resolves to) on 1455, else 1457 (the fallback OpenAI's redirect
 *     allow-list also names). A port counts as taken when either address is in use
 *     (so another app on [::1]:1455 cannot get the redirect); a
 *     machine without IPv6 loopback listens on 127.0.0.1 alone. Every port taken → PlanError
 *     'port-busy' (the UI offers the code)
 *   - accepts only `GET /auth/callback` with a loopback Host header (DNS-rebinding guard); other paths 404
 *   - checks `state` in constant time BEFORE reading `code` or `error` (a mismatch is answered 400 and
 *     ignored, as Codex does); an `error=` is shown in plain words
 *   - one valid callback settles it and closes the server; so does the idle timeout or close()
 *   - the page it returns is static (no script, no token), `Cache-Control: no-store`
 *
 * Server-only.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { CALLBACK_PATH, redirectUriFor } from "./constants";
import { MESSAGES, planError } from "./errors";
import { safeEqual } from "./pkce";

export interface Loopback {
  port: number;
  redirectUri: string;
  /** The authorization code, or a PlanError (canceled, timeout, the provider's refusal). */
  result: Promise<{ code: string }>;
  close(): void;
}

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  connection: "close",
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** The static page the browser shows after the redirect. */
export function callbackPage(ok: boolean, message: string): string {
  const title = ok ? "You're signed in" : "Sign-in did not finish";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{font:16px/1.5 -apple-system,system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1d1d1f;background:#fff}@media(prefers-color-scheme:dark){body{color:#f5f5f7;background:#1d1d1f}}h1{font-size:1.4rem;margin:0 0 .5rem}</style></head><body><h1>${title}</h1><p>${escapeHtml(message)}</p></body></html>`;
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException): void => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off("error", onError);
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ port, host, exclusive: true });
  });
}

function callbackError(error: string, description: string | null): Error {
  const d = (description ?? "").toLowerCase();
  if (error === "access_denied" && d.includes("missing_codex_entitlement"))
    return planError("internal", MESSAGES.noEntitlement);
  if (error === "access_denied")
    return planError("canceled", "You didn't allow the sign-in on OpenAI's page, so nothing changed.");
  return planError("internal", MESSAGES.signInFailed);
}

export async function startLoopback(o: { ports: readonly number[]; state: string; idleMs: number }): Promise<Loopback> {
  let resolveResult!: (v: { code: string }) => void;
  let rejectResult!: (e: unknown) => void;
  const result = new Promise<{ code: string }>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  // A result nobody awaits (a replaced sign-in) must not become an unhandled rejection.
  result.catch(() => undefined);

  const servers: Server[] = [];
  let port = 0;
  let done = false;
  let timer: NodeJS.Timeout | null = null;

  const closeAll = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    for (const s of servers) {
      s.close();
      s.closeAllConnections?.();
    }
  };
  const finish = (outcome: { code: string } | Error): void => {
    if (done) return;
    done = true;
    if (outcome instanceof Error) rejectResult(outcome);
    else resolveResult(outcome);
  };

  const allowedHosts = (): Set<string> => new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);

  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    const send = (status: number, ok: boolean, message: string, after?: () => void): void => {
      res.writeHead(status, PAGE_HEADERS);
      res.end(callbackPage(ok, message), after);
    };
    if (done) return send(410, false, "This sign-in has already finished. You can close this tab.");
    if (req.method !== "GET") return send(405, false, "Not allowed.");
    const host = String(req.headers.host ?? "").toLowerCase();
    if (!allowedHosts().has(host)) return send(400, false, "Bad request.");
    let url: URL;
    try {
      url = new URL(req.url ?? "/", `http://localhost:${port}`);
    } catch {
      return send(400, false, "Bad request.");
    }
    if (url.pathname !== CALLBACK_PATH) return send(404, false, "Not found.");
    const q = url.searchParams;
    const state = q.get("state") ?? "";
    if (!state || !safeEqual(state, o.state)) return send(400, false, MESSAGES.stateMismatch);
    const error = q.get("error");
    if (error) {
      const err = callbackError(error, q.get("error_description"));
      return send(200, false, err.message, () => {
        finish(err);
        closeAll();
      });
    }
    const code = q.get("code");
    if (!code) {
      const err = planError("internal", MESSAGES.signInFailed);
      return send(200, false, err.message, () => {
        finish(err);
        closeAll();
      });
    }
    // Settle before the page is flushed: the exchange starts at once; the tab can be closed.
    finish({ code });
    send(200, true, "You can close this tab and go back to RanknestAI.", closeAll);
  };

  let lastError: NodeJS.ErrnoException | null = null;
  const taken = (err: NodeJS.ErrnoException | null): boolean => err?.code === "EADDRINUSE" || err?.code === "EACCES";
  for (const candidate of o.ports) {
    const primary = createServer(handler);
    try {
      port = await listen(primary, candidate, "127.0.0.1");
    } catch (err) {
      lastError = err as NodeJS.ErrnoException;
      primary.close();
      if (!taken(lastError)) break;
      continue;
    }
    // The same port on ::1, so `localhost` reaches us whichever address it resolves to. Another app
    // holding [::1]:port could receive the redirect instead, so that counts as taken (next port); a
    // machine without IPv6 loopback just keeps the IPv4 listener.
    const v6 = createServer(handler);
    try {
      await listen(v6, port, "::1");
      servers.push(primary, v6);
      break;
    } catch (err) {
      v6.close();
      if (!taken(err as NodeJS.ErrnoException)) {
        servers.push(primary);
        break;
      }
      lastError = err as NodeJS.ErrnoException;
      primary.close();
    }
  }
  if (!servers.length) {
    if (lastError && !taken(lastError)) throw planError("internal", MESSAGES.signInFailed);
    throw planError("port-busy", MESSAGES.portBusy);
  }

  timer = setTimeout(() => {
    finish(planError("timeout", MESSAGES.signInTimeout));
    closeAll();
  }, o.idleMs);
  timer.unref?.();

  return {
    port,
    redirectUri: redirectUriFor(port),
    result,
    close(): void {
      finish(planError("canceled", MESSAGES.canceled));
      closeAll();
    },
  };
}
