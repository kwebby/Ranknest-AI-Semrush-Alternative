/**
 * Every failure of the ChatGPT plan as a `PlanError` in plain words.
 * Provider bodies are parsed for their fields; free text is scrubbed and cut
 * to 200 characters (redact.ts) and never carries a token or a header.
 *
 * What went wrong maps onto the shared contract (lib/ai/plans/types.ts) like this:
 *   signed-out (no sign-in)            → not-signed-in
 *   signed-out (OpenAI refused/401)    → signed-out-by-provider
 *   unavailable                        → busy
 *   cancelled                          → canceled
 *   account, bad-reply, other          → internal (the message says what happened)
 *   context_length_exceeded            → too-long
 *   plan-limit, model-not-in-plan, timeout, network, port-busy, unsupported-input: unchanged
 *
 * Server-only.
 */

import { PlanError, isPlanError, type PlanErrorCode } from "../types";
import { scrub } from "./redact";

const SOURCE = "chatgpt" as const;
const WHERE = "Settings → API keys & models";

export const MESSAGES = {
  signedOut: `You're signed out of your ChatGPT plan. Sign in again in ${WHERE}.`,
  notSignedIn: `Sign in to your ChatGPT plan in ${WHERE}.`,
  finishSignIn: "Finish signing in to your ChatGPT plan.",
  timeout: "Your ChatGPT plan didn't answer in time. Try again.",
  network: "Could not reach ChatGPT. Check your internet connection.",
  interrupted: "The connection to ChatGPT was interrupted. Try again.",
  unavailable: "ChatGPT is busy right now. Try again in a moment.",
  portBusy: "Another app is using the sign-in port. Use a code instead.",
  pdf: "Your ChatGPT plan can't read files here. Use an OpenRouter or OpenAI key for that.",
  webImage: "Pictures from web links can't be sent to your ChatGPT plan. Add the picture from this computer instead.",
  badReply: "Your ChatGPT plan sent a reply RanknestAI couldn't read. Try again.",
  account: "Your ChatGPT account can't be used for this right now. Check it on chatgpt.com.",
  notIncluded: `Your ChatGPT plan doesn't include Codex, which this sign-in uses. Check your plan on chatgpt.com, or switch to an OpenRouter or OpenAI key in ${WHERE}.`,
  tooLong: `This request is too long for the model on your ChatGPT plan. Shorten it or pick another model in ${WHERE}.`,
  declined: "ChatGPT declined this request.",
  signInTimeout: "The sign-in took too long, so it was stopped. Try again.",
  codeExpired: "The code expired before it was used. Get a new code and try again.",
  deviceUnavailable: "Signing in with a code isn't available right now. Use the browser sign-in instead.",
  noEntitlement:
    "Your ChatGPT workspace doesn't allow Codex, which this sign-in uses. Ask your workspace admin, or use an OpenRouter or OpenAI key.",
  stateMismatch: "The sign-in reply didn't match this sign-in, so it was ignored. Try again.",
  signInFailed: "Signing in to your ChatGPT plan didn't work. Try again.",
  canceled: "The sign-in was cancelled.",
  memoryOnly:
    "This computer has no key to encrypt the sign-in, so it is kept only until RanknestAI quits.",
} as const;

export function planError(
  code: PlanErrorCode,
  message: string,
  extra: { resetsAt?: string | null; httpStatus?: number } = {},
): PlanError {
  return new PlanError(SOURCE, code, message, extra);
}

/** The two "no usable sign-in" codes. */
export function isSignedOutCode(code: PlanErrorCode | null | undefined): boolean {
  return code === "not-signed-in" || code === "signed-out-by-provider";
}

export function isSignedOutError(err: unknown): err is PlanError {
  return isPlanError(err) && isSignedOutCode(err.code);
}

/* ── Plan-limit wording ─────── */

/** "about 5 minutes", "about 2 hours", "about 3 days". */
export function formatResetIn(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 90) return "about a minute";
  const m = Math.round(s / 60);
  if (m < 90) return `about ${m} minutes`;
  const h = Math.round(s / 3600);
  if (h < 36) return `about ${h} hour${h === 1 ? "" : "s"}`;
  const d = Math.round(s / 86400);
  return `about ${d} day${d === 1 ? "" : "s"}`;
}

/** The plain message for the plan's usage limit ("resets in about 2 hours" when the plan said when). */
export function planLimitMessage(resetsAt: string | null, now: Date = new Date()): string {
  const at = resetsAt ? Date.parse(resetsAt) : NaN;
  const when = Number.isFinite(at) ? ` It resets in ${formatResetIn((at - now.getTime()) / 1000)}.` : " Try again later.";
  return `You've reached your ChatGPT plan's usage limit.${when} You can switch to an OpenRouter or OpenAI key in ${WHERE}.`;
}

/** 'gpt-6-sol' → 'GPT-6 Sol', 'gpt-4o' → 'GPT-4o', 'default' → 'Plan default'. */
export function planModelLabel(model: string): string {
  if (!model || model === "default") return "Plan default";
  return model
    .split("-")
    .map((part, i) => (i === 0 && /^gpt$/i.test(part) ? "GPT" : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(" ")
    .replace(/^GPT (\d)/, "GPT-$1");
}

/* ── Error bodies ───────────────────────────────────────────────────────────────────────────── */

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown): number | undefined => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return undefined;
};

/** The fields of an error body in any of the shapes the backend uses. */
export interface ErrorFields {
  type?: string;
  code?: string;
  message?: string;
  param?: string;
  planType?: string;
  resetsAt?: number;
  resetsInSeconds?: number;
  /** Every text of the body, lower-cased, for "does it name X" checks. */
  text: string;
}

export function errorFields(body: unknown): ErrorFields {
  let json: unknown = body;
  if (typeof body === "string") {
    try {
      json = JSON.parse(body);
    } catch {
      return { message: body, text: body.toLowerCase() };
    }
  }
  const root = isRec(json) ? json : {};
  const inner = isRec(root.error)
    ? root.error
    : isRec(root.response) && isRec(root.response.error)
      ? root.response.error
      : root;
  const detail = root.detail;
  const detailText =
    typeof detail === "string"
      ? detail
      : isRec(detail)
        ? (str(detail.message) ?? JSON.stringify(detail))
        : Array.isArray(detail)
          ? JSON.stringify(detail)
          : undefined;
  const fields: ErrorFields = {
    type: str(inner.type),
    code: str(inner.code) ?? (typeof root.error === "string" ? root.error : undefined),
    message:
      str(inner.message) ??
      detailText ??
      str(root.error_description) ??
      str(root.message) ??
      (typeof root.error === "string" ? root.error : undefined),
    param: str(inner.param),
    planType: str(inner.plan_type),
    resetsAt: num(inner.resets_at),
    resetsInSeconds: num(inner.resets_in_seconds),
    text: "",
  };
  fields.text = [fields.type, fields.code, fields.message, fields.param, detailText]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return fields;
}

/** When a usage limit resets, ISO, from `resets_at` (epoch seconds) or `resets_in_seconds`. */
export function resetsAtOf(f: ErrorFields, now: number): string | null {
  if (f.resetsAt && f.resetsAt > 1_000_000_000) return new Date(f.resetsAt * 1000).toISOString();
  if (f.resetsInSeconds !== undefined && f.resetsInSeconds >= 0)
    return new Date(now + f.resetsInSeconds * 1000).toISOString();
  return null;
}

export function isUsageLimit(f: ErrorFields): boolean {
  return f.type === "usage_limit_reached" || f.code === "usage_limit_reached";
}

export function modelNotInPlan(model: string, httpStatus?: number): PlanError {
  return planError(
    "model-not-in-plan",
    `${planModelLabel(model)} isn't available on your ChatGPT plan. Pick another model in ${WHERE}.`,
    { httpStatus },
  );
}

export function namesModelProblem(f: ErrorFields): boolean {
  const t = f.text;
  if (f.code === "model_not_found" || f.type === "model_not_found") return true;
  if (f.param === "model") return true;
  return (
    /\bmodel\b/.test(t) &&
    /(not supported|not found|does not exist|not available|unsupported model|no access|isn't available)/.test(t)
  );
}

function limitError(f: ErrorFields, now: number, httpStatus?: number): PlanError {
  const resetsAt = resetsAtOf(f, now);
  return planError("plan-limit", planLimitMessage(resetsAt, new Date(now)), { resetsAt, httpStatus });
}

/** A `response.failed` / `error` event's error (or a JSON error body) as a PlanError. */
export function errorFromFields(f: ErrorFields, ctx: { model: string; now: number; httpStatus?: number }): PlanError {
  const httpStatus = ctx.httpStatus;
  if (isUsageLimit(f)) return limitError(f, ctx.now, httpStatus);
  const code = f.code ?? f.type;
  switch (code) {
    case "usage_not_included":
      return planError("internal", MESSAGES.notIncluded, { httpStatus });
    case "context_length_exceeded":
      return planError("too-long", MESSAGES.tooLong, { httpStatus });
    case "server_is_overloaded":
    case "server_error":
    case "overloaded":
      return planError("busy", MESSAGES.unavailable, { httpStatus });
    case "rate_limit_exceeded":
    case "slow_down":
      return limitError(f, ctx.now, httpStatus);
    case "cyber_policy":
    case "bio_policy":
    case "invalid_prompt":
    case "misalignment_policy_violation":
      return planError("internal", MESSAGES.declined, { httpStatus });
    case "insufficient_quota":
      return planError("plan-limit", planLimitMessage(null, new Date(ctx.now)), { httpStatus });
  }
  if (namesModelProblem(f)) return modelNotInPlan(ctx.model, httpStatus);
  const said = f.message ? scrub(f.message) : "";
  return planError("internal", said ? `ChatGPT couldn't answer: ${said}` : MESSAGES.badReply, { httpStatus });
}

/** An HTTP error reply of the Codex backend (a 401 is only final after one refresh: the caller's job). */
export function errorFromHttp(status: number, body: string, ctx: { model: string; now: number }): PlanError {
  const f = errorFields(body);
  const c = { ...ctx, httpStatus: status };
  if (status === 401) return planError("signed-out-by-provider", MESSAGES.signedOut, { httpStatus: status });
  if (isUsageLimit(f) || f.type === "usage_not_included" || f.code === "usage_not_included")
    return errorFromFields(f, c);
  if (status === 429) return errorFromFields({ ...f, code: f.code ?? "rate_limit_exceeded" }, c);
  if ((status === 400 || status === 404) && namesModelProblem(f)) return modelNotInPlan(ctx.model, status);
  if (status === 403) return planError("internal", MESSAGES.account, { httpStatus: status });
  if (status >= 500) return planError("busy", MESSAGES.unavailable, { httpStatus: status });
  return errorFromFields(f, c);
}

/** A fetch failure (not the caller's abort) as 'timeout' or 'network'. */
export function errorFromFetch(err: unknown): PlanError {
  const e = err as { name?: string } | null;
  if (e?.name === "TimeoutError") return planError("timeout", MESSAGES.timeout);
  return planError("network", MESSAGES.network);
}
