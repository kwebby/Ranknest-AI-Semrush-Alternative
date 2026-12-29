/**
 * "Use my Claude plan": Claude Code's failures as plain words.
 * Every error this module throws is a `PlanError` (source "claude") whose
 * message is a complete sentence the UI shows as it is. Free text from Claude Code (a result line,
 * stderr) is only ever quoted through `scrub`: cut to 200 characters with anything token-shaped removed.
 *
 * What went wrong maps onto the shared PlanErrorCode like this:
 *   not-signed-in, not-installed, plan-limit, model-not-in-plan, unsupported-input, network, timeout
 *                                 → the same code
 *   other + "unknown option"      → update-required      other + "too long" → too-long
 *   unavailable (busy / 5xx)      → busy                 cancelled          → canceled
 *   bad-reply, anything else      → internal
 *   account (on hold, billing)    → internal, marked so the service can tell it apart (isAccountError)
 *   not macOS                     → unsupported-platform
 *
 * Server-only.
 */

import { PlanError, type PlanErrorCode } from "../types";
import { scrub } from "./redact";

export { scrub };

const SOURCE = "claude" as const;

/** Where the user manages this in RanknestAI (the "Where AI runs" card, Settings → API keys & models). */
const WHERE = "Settings → API keys & models";

export const MESSAGES = {
  notInstalled: `Claude Code isn't installed on this Mac. Install it from Anthropic's page, then choose My Claude plan again in ${WHERE}.`,
  notMac: "My Claude plan is available on macOS only.",
  notSignedIn: `Claude Code isn't signed in. In ${WHERE}, choose Open Terminal to sign in.`,
  account: "Your Claude account can't be used for this right now. Check it on claude.ai.",
  timeout: "Your Claude plan didn't answer in time. Try again.",
  unavailable: "Your Claude plan is busy right now. Try again in a moment.",
  network: "Claude Code could not reach Anthropic. Check your internet connection.",
  badReply: "Your Claude plan sent a reply RanknestAI couldn't read. Try again.",
  unknownOption:
    "Your Claude Code version doesn't support a setting RanknestAI needs. Update Claude Code.",
  pdf: "Reading PDFs needs an OpenRouter or OpenAI key.",
  webImage: "Pictures from a web address need an OpenRouter or OpenAI key.",
  imageType: "Your Claude plan reads PNG, JPEG, GIF and WebP pictures only.",
  tools: `AI chat's live tools don't run on your Claude plan. Ask without them, or choose your ChatGPT plan or an API key in ${WHERE}.`,
  tooLong: "This request is too long for Claude Code. Try a shorter one.",
  broken: `Claude Code didn't start. Check it in ${WHERE}.`,
  cancelled: "Claude Code was stopped.",
  retryBusy: "Your Claude plan is busy, retrying…",
  retryLimit: "Your Claude plan's limit was hit, retrying…",
  retryOther: "Claude Code is retrying…",
} as const;

export function claudeError(
  code: PlanErrorCode,
  message: string,
  extra: { resetsAt?: string | null; httpStatus?: number } = {},
): PlanError {
  return new PlanError(SOURCE, code, message, extra);
}

/** Account problems (on hold, org disabled, billing) have no code of their own in the contract. */
const ACCOUNT_ERRORS = new WeakSet<object>();

export function accountError(extra: { httpStatus?: number } = {}): PlanError {
  const err = claudeError("internal", MESSAGES.account, extra);
  ACCOUNT_ERRORS.add(err);
  return err;
}

export function isAccountError(err: unknown): boolean {
  return typeof err === "object" && err !== null && ACCOUNT_ERRORS.has(err);
}

export function modelNotInPlanMessage(modelName: string): string {
  return `${modelName} isn't available on your Claude plan. Pick another model in ${WHERE}.`;
}

/** "Claude Code stopped with an error: …" with Claude Code's own line scrubbed and cut. */
export function otherMessage(detail: string): string {
  const line = scrub(detail);
  return line
    ? `Claude Code stopped with an error: ${line}`
    : "Claude Code stopped with an error. Try again.";
}

/* ───────────── plan limits ───────────── */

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

/** The plain message for the plan's usage limit ("resets in about 2 hours" when Claude said when). */
export function planLimitMessage(resetsAt: string | null, now: Date = new Date()): string {
  const at = resetsAt ? Date.parse(resetsAt) : NaN;
  const when = Number.isFinite(at)
    ? ` It resets in ${formatResetIn((at - now.getTime()) / 1000)}.`
    : " Try again later.";
  return `You've reached your Claude plan's usage limit.${when} You can choose where AI runs in ${WHERE}.`;
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/**
 * The reset time a limit message names, as ISO, or null. Two shapes are known: the older
 * `Claude AI usage limit reached|<epoch seconds>` and today's `… · resets 3:45pm` / `resets Mon 12:00am`
 * (code.claude.com/docs/en/errors "Usage limits"), read as local time at the next such moment.
 */
export function parseResetsAt(text: string, now: Date = new Date()): string | null {
  const epoch = /\|\s*(\d{9,11})\b/.exec(text);
  if (epoch) {
    const ms = Number(epoch[1]) * 1000;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  const m =
    /\bresets?\s+(?:at\s+)?(?:(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(
      text,
    );
  if (!m) return null;
  let hour = Number(m[2]) % 12;
  if (m[4].toLowerCase() === "pm") hour += 12;
  const minute = m[3] ? Number(m[3]) : 0;
  if (minute > 59) return null;
  const at = new Date(now.getTime());
  at.setHours(hour, minute, 0, 0);
  if (m[1]) {
    const want = DAYS.indexOf(m[1].toLowerCase());
    let add = (want - at.getDay() + 7) % 7;
    if (add === 0 && at.getTime() <= now.getTime()) add = 7;
    at.setDate(at.getDate() + add);
  } else if (at.getTime() <= now.getTime()) {
    at.setDate(at.getDate() + 1);
  }
  return at.toISOString();
}

/* ───────────── classifying a failed run ───────────── */

/** What a failed run left behind (every field optional; the classifier reads what is there). */
export interface FailureEvidence {
  /** The last `system/api_retry` event's `error` category, or an assistant message's `error`. */
  errorCategory?: string | null;
  /** The result's text (`result`), its `errors[]` joined, or an assistant error message's text. */
  text?: string | null;
  /** The first 2 KB of stderr. */
  stderr?: string | null;
  /** `api_error_status` on the result, or `error_status` on the last retry. */
  httpStatus?: number | null;
  /** The model's name for the model-not-in-plan message ('Sonnet', 'Claude Code default'). */
  modelName: string;
  now?: Date;
}

const AUTH_TEXT =
  /not logged in|please run \/login|run \/login|login expired|invalid api key|authentication required|oauth token (?:revoked|has expired|refresh failed)|could not resolve authentication|claude login not accepted|failed to authenticate|invalid auth token|sign in again/i;
const ACCOUNT_TEXT =
  /account is on hold|organization has been disabled|organization has disabled|credit balance is too low|billing/i;
const LIMIT_TEXT =
  /usage limit|hit your (?:\w+ )?limit|limit reached|rate limit|request rejected \(429\)|\b429\b/i;
const MODEL_TEXT =
  /model[^.\n]{0,80}(?:not found|not available|isn't available|does not exist|not supported)|invalid model|model_not_found|unknown model/i;
const BUSY_TEXT = /overloaded|\b529\b|\b50[0-4]\b|internal server error|high load|temporarily/i;
const NETWORK_TEXT =
  /unable to connect|connection refused|can't reach the api|no internet|enotfound|econnrefused|econnreset|etimedout|socket is closed|ssl certificate/i;
const TOO_LONG_TEXT = /prompt is too long|input is too long|context limit reached/i;
const UNKNOWN_OPTION_TEXT = /unknown option|unknown argument|too many arguments|error: option '/i;

/** The one PlanError a failed Claude Code run maps to (the order of the checks matters). */
export function classifyFailure(e: FailureEvidence): PlanError {
  const category = (e.errorCategory ?? "").trim();
  const text = [e.text, e.stderr].filter((s) => typeof s === "string" && s).join("\n");
  const httpStatus = typeof e.httpStatus === "number" ? e.httpStatus : undefined;
  const extra = httpStatus !== undefined ? { httpStatus } : {};

  if (UNKNOWN_OPTION_TEXT.test(e.stderr ?? "")) return claudeError("update-required", MESSAGES.unknownOption);
  if (category === "authentication_failed" || AUTH_TEXT.test(text))
    return claudeError("not-signed-in", MESSAGES.notSignedIn, extra);
  if (
    category === "oauth_org_not_allowed" ||
    category === "account_on_hold" ||
    category === "billing_error" ||
    ACCOUNT_TEXT.test(text)
  )
    return accountError(extra);
  if (category === "model_not_found" || MODEL_TEXT.test(text))
    return claudeError("model-not-in-plan", modelNotInPlanMessage(e.modelName), extra);
  if (category === "rate_limit" || httpStatus === 429 || LIMIT_TEXT.test(text)) {
    const resetsAt = parseResetsAt(text, e.now);
    return claudeError("plan-limit", planLimitMessage(resetsAt, e.now), { ...extra, resetsAt });
  }
  if (TOO_LONG_TEXT.test(text)) return claudeError("too-long", MESSAGES.tooLong, extra);
  if (
    category === "overloaded" ||
    category === "server_error" ||
    (httpStatus !== undefined && httpStatus >= 500) ||
    BUSY_TEXT.test(text)
  )
    return claudeError("busy", MESSAGES.unavailable, extra);
  if (NETWORK_TEXT.test(text)) return claudeError("network", MESSAGES.network, extra);
  return claudeError("internal", otherMessage(e.text || e.stderr || ""), extra);
}

/** The progress line for a `system/api_retry` event (shown while Claude Code retries by itself). */
export function retryLine(category: string): string {
  if (category === "rate_limit") return MESSAGES.retryLimit;
  if (category === "overloaded" || category === "server_error") return MESSAGES.retryBusy;
  return MESSAGES.retryOther;
}

/** Retry categories that never succeed on a retry: the run is stopped at once. */
export const FATAL_RETRY_CATEGORIES: ReadonlySet<string> = new Set([
  "authentication_failed",
  "oauth_org_not_allowed",
  "account_on_hold",
  "billing_error",
  "model_not_found",
]);
