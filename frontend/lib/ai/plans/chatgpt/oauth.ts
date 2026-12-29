/**
 * The OAuth requests of "Use my ChatGPT plan", shaped as
 * the openai/codex source proves: the authorize URL, the authorization-code exchange (form-encoded), the
 * refresh (JSON) and the revocation (JSON). Every request goes to OpenAI's sign-in host only, with
 * `redirect: 'error'`, and never logs a body. Server-only.
 */

import {
  AUTHORIZE_URL,
  CODEX_CLIENT_ID,
  ORIGINATOR,
  REVOKE_TIMEOUT_MS,
  REVOKE_URL,
  SCOPES,
  TOKEN_TIMEOUT_MS,
  TOKEN_URL,
  isOpenAiUrl,
} from "./constants";
import { MESSAGES, errorFields, errorFromFetch, planError } from "./errors";

/** `fetch`, looked up by the caller at call time (tests point it at the mock). */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TokenReply {
  accessToken: string;
  refreshToken: string | null;
  idToken: string | null;
  /** Seconds, when the token endpoint said. */
  expiresIn: number | null;
}

/** OpenAI's authorize URL for one browser sign-in. Scopes and every value are %20/%-encoded, never '+'. */
export function authorizeUrl(o: { redirectUri: string; challenge: string; state: string }): string {
  const params: [string, string][] = [
    ["response_type", "code"],
    ["client_id", CODEX_CLIENT_ID],
    ["redirect_uri", o.redirectUri],
    ["scope", SCOPES],
    ["code_challenge", o.challenge],
    ["code_challenge_method", "S256"],
    ["state", o.state],
    // Protocol flags the Codex client sends (organisations in the ID token; the short consent flow).
    ["id_token_add_organizations", "true"],
    ["codex_cli_simplified_flow", "true"],
    ["originator", ORIGINATOR],
  ];
  const query = params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  return `${AUTHORIZE_URL}?${query}`;
}

/** One POST to OpenAI's sign-in host. Returns status and text; throws 'network'/'timeout'/abort. */
export async function postAuth(
  fetchFn: FetchLike,
  url: string,
  body: { form?: Record<string, string>; json?: Record<string, string> },
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ status: number; text: string }> {
  if (!isOpenAiUrl(url)) throw planError("internal", MESSAGES.signInFailed);
  const combined = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const init: RequestInit = { method: "POST", redirect: "error", signal: combined };
  if (body.form) {
    init.headers = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
    init.body = Object.entries(body.form)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
  } else {
    init.headers = { "content-type": "application/json", accept: "application/json" };
    init.body = JSON.stringify(body.json ?? {});
  }
  try {
    const res = await fetchFn(url, init);
    const text = await res.text();
    return { status: res.status, text };
  } catch (err) {
    if (signal?.aborted) throw signal.reason ?? err;
    throw errorFromFetch(err);
  }
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function tokenReplyOf(text: string, requireRefresh: boolean): TokenReply | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRec(json)) return null;
  const accessToken = str(json.access_token);
  if (!accessToken) return null;
  const refreshToken = str(json.refresh_token);
  if (requireRefresh && !refreshToken) return null;
  const expiresIn =
    typeof json.expires_in === "number" && Number.isFinite(json.expires_in) && json.expires_in > 0
      ? json.expires_in
      : null;
  return { accessToken, refreshToken, idToken: str(json.id_token), expiresIn };
}

/** Exchanges an authorization code (browser or device flow) for tokens. Form-encoded, 30 s. */
export async function exchangeCode(
  fetchFn: FetchLike,
  o: { code: string; redirectUri: string; verifier: string },
  signal?: AbortSignal,
): Promise<TokenReply> {
  const { status, text } = await postAuth(
    fetchFn,
    TOKEN_URL,
    {
      form: {
        grant_type: "authorization_code",
        client_id: CODEX_CLIENT_ID,
        code: o.code,
        redirect_uri: o.redirectUri,
        code_verifier: o.verifier,
      },
    },
    TOKEN_TIMEOUT_MS,
    signal,
  );
  if (status >= 200 && status < 300) {
    const reply = tokenReplyOf(text, true);
    if (reply) return reply;
    throw planError("internal", MESSAGES.signInFailed, { httpStatus: status });
  }
  if (status >= 500) throw planError("busy", MESSAGES.unavailable, { httpStatus: status });
  throw planError("internal", MESSAGES.signInFailed, { httpStatus: status });
}

const PERMANENT_REFRESH = new Set([
  "invalid_grant",
  "refresh_token_expired",
  "refresh_token_reused",
  "refresh_token_invalidated",
]);

/**
 * A new access token for a refresh token (JSON, as Codex sends it). A permanent refusal (401, 400
 * invalid_grant, an expired/reused/invalidated refresh token) throws 'signed-out-by-provider'; anything
 * else throws a transient code ('network', 'timeout', 'busy', 'internal').
 */
export async function refreshTokens(fetchFn: FetchLike, refreshToken: string, signal?: AbortSignal): Promise<TokenReply> {
  const { status, text } = await postAuth(
    fetchFn,
    TOKEN_URL,
    { json: { client_id: CODEX_CLIENT_ID, grant_type: "refresh_token", refresh_token: refreshToken } },
    TOKEN_TIMEOUT_MS,
    signal,
  );
  if (status >= 200 && status < 300) {
    const reply = tokenReplyOf(text, false);
    if (reply) return reply;
    throw planError("internal", MESSAGES.badReply, { httpStatus: status });
  }
  const f = errorFields(text);
  const code = (f.code ?? f.type ?? "").toLowerCase();
  if (status === 401 || PERMANENT_REFRESH.has(code) || (status === 400 && f.text.includes("invalid_grant")))
    throw planError("signed-out-by-provider", MESSAGES.signedOut, { httpStatus: status });
  if (status >= 500) throw planError("busy", MESSAGES.unavailable, { httpStatus: status });
  throw planError("internal", MESSAGES.signInFailed, { httpStatus: status });
}

/** Revokes one token at OpenAI (10 s, best effort). True when OpenAI confirmed. Never throws. */
export async function revokeToken(
  fetchFn: FetchLike,
  token: string,
  kind: "refresh_token" | "access_token",
): Promise<boolean> {
  const json: Record<string, string> = { token, token_type_hint: kind };
  if (kind === "refresh_token") json.client_id = CODEX_CLIENT_ID;
  try {
    const { status } = await postAuth(fetchFn, REVOKE_URL, { json }, REVOKE_TIMEOUT_MS);
    return status >= 200 && status < 300;
  } catch {
    return false;
  }
}
