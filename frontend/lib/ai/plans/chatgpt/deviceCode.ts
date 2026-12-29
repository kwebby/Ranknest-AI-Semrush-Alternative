/**
 * The short-code sign-in, shaped as the openai/codex
 * source proves (codex-rs/login/src/device_code_auth.rs; facts only):
 *   POST {auth}/api/accounts/deviceauth/usercode  JSON {client_id}
 *        → {device_auth_id, user_code (or usercode), interval (a string of seconds)}; 404 = not enabled
 *   the person types the code on {auth}/codex/device
 *   POST {auth}/api/accounts/deviceauth/token     JSON {device_auth_id, user_code}
 *        → 403/404 while waiting; 200 {authorization_code, code_verifier} once approved
 *   then the ordinary code exchange with redirect_uri {auth}/deviceauth/callback (oauth.ts)
 * Polled at the server's pace (default 5 s; `slow_down`/429 adds 5 s) until the server's expiry, or 15
 * minutes when it gives none. The device id and codes stay in this attempt's memory only. Server-only.
 */

import { isPlanError } from "../types";
import {
  CODEX_CLIENT_ID,
  DEVICE_DEFAULT_INTERVAL_S,
  DEVICE_MAX_MS,
  DEVICE_SLOW_DOWN_S,
  DEVICE_TOKEN_URL,
  DEVICE_USERCODE_URL,
  DEVICE_VERIFICATION_URL,
  TOKEN_TIMEOUT_MS,
} from "./constants";
import { MESSAGES, errorFields, planError } from "./errors";
import { postAuth, type FetchLike } from "./oauth";

export interface DeviceCodeStart {
  deviceAuthId: string;
  userCode: string;
  verificationUrl: string;
  intervalS: number;
  /** ISO, only when OpenAI said. */
  expiresAt: string | null;
  /** When polling stops (the server's expiry, else 15 minutes from now), epoch ms. */
  deadline: number;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
function seconds(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

export async function requestDeviceCode(fetchFn: FetchLike, now: number, signal?: AbortSignal): Promise<DeviceCodeStart> {
  const { status, text } = await postAuth(
    fetchFn,
    DEVICE_USERCODE_URL,
    { json: { client_id: CODEX_CLIENT_ID } },
    TOKEN_TIMEOUT_MS,
    signal,
  );
  if (status === 404) throw planError("internal", MESSAGES.deviceUnavailable, { httpStatus: status });
  if (status >= 500) throw planError("busy", MESSAGES.unavailable, { httpStatus: status });
  if (status < 200 || status >= 300) throw planError("internal", MESSAGES.signInFailed, { httpStatus: status });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const r = isRec(json) ? json : {};
  const deviceAuthId = str(r.device_auth_id);
  const userCode = str(r.user_code) ?? str(r.usercode);
  if (!deviceAuthId || !userCode) throw planError("internal", MESSAGES.signInFailed);
  const expiresIn = seconds(r.expires_in);
  const expiresAtRaw = str(r.expires_at);
  const expiresAtMs = expiresIn
    ? now + expiresIn * 1000
    : expiresAtRaw && Number.isFinite(Date.parse(expiresAtRaw))
      ? Date.parse(expiresAtRaw)
      : null;
  return {
    deviceAuthId,
    userCode,
    verificationUrl: DEVICE_VERIFICATION_URL,
    intervalS: Math.min(60, seconds(r.interval) ?? DEVICE_DEFAULT_INTERVAL_S),
    expiresAt: expiresAtMs ? new Date(expiresAtMs).toISOString() : null,
    deadline: Math.min(expiresAtMs ?? Infinity, now + DEVICE_MAX_MS),
  };
}

export interface PollDeps {
  fetch: FetchLike;
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

/** Waits for the person to approve the code. Resolves the code and OpenAI's verifier to exchange. */
export async function pollDeviceCode(
  start: DeviceCodeStart,
  deps: PollDeps,
  signal: AbortSignal,
): Promise<{ code: string; verifier: string }> {
  let intervalS = start.intervalS;
  for (;;) {
    if (signal.aborted) throw signal.reason;
    if (deps.now() >= start.deadline) throw planError("timeout", MESSAGES.codeExpired);
    let reply: { status: number; text: string } | null = null;
    try {
      reply = await postAuth(
        deps.fetch,
        DEVICE_TOKEN_URL,
        { json: { device_auth_id: start.deviceAuthId, user_code: start.userCode } },
        TOKEN_TIMEOUT_MS,
        signal,
      );
    } catch (err) {
      if (signal.aborted) throw signal.reason ?? err;
      // A dropped connection: keep waiting until the deadline (the person may still be approving).
      if (!isPlanError(err)) throw err;
    }
    if (reply) {
      const { status, text } = reply;
      if (status >= 200 && status < 300) {
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        const r = isRec(json) ? json : {};
        const code = str(r.authorization_code);
        const verifier = str(r.code_verifier);
        if (!code || !verifier) throw planError("internal", MESSAGES.signInFailed);
        return { code, verifier };
      }
      const f = errorFields(text);
      const errCode = (f.code ?? f.type ?? "").toLowerCase();
      if (status === 429 || errCode === "slow_down") intervalS += DEVICE_SLOW_DOWN_S;
      else if (errCode === "expired_token" || status === 410)
        throw planError("timeout", MESSAGES.codeExpired, { httpStatus: status });
      else if (errCode === "access_denied") throw planError("canceled", "The code wasn't approved, so nothing changed.");
      else if (status !== 403 && status !== 404 && status < 500)
        throw planError("internal", MESSAGES.signInFailed, { httpStatus: status });
    }
    const wait = Math.min(intervalS * 1000, Math.max(0, start.deadline - deps.now()));
    await deps.sleep(wait, signal);
  }
}
