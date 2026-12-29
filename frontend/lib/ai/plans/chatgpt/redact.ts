/**
 * The scrubber every plan error path uses before any text from a provider reaches a message or a
 * log line.
 *
 * It masks: JWTs (eyJ….….…), `Bearer …`, `sk-…` keys, the value after a secret-named field in JSON or
 * query form (`access_token`, `refresh_token`, `id_token`, `authorization_code`, `code_verifier`,
 * `device_auth_id`, `user_code`, `api_key`, `token`, and `code=`/`state=` in a query), random-looking
 * runs (32+ URL-safe characters mixing letters and digits, or 48+ of any), and any exact secret string
 * the caller passes. Then it collapses whitespace and cuts to `max` characters.
 *
 * Server-only.
 */

const JWT = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g;
const BEARER = /\bBearer\s+[^\s"',;]+/gi;
const SK = /\bsk-[A-Za-z0-9_-]{6,}/g;
const NAMED =
  /((?:access|refresh|id)_token|authorization_code|code_verifier|code_challenge|device_auth_id|user_code|api[_-]?key|\btoken)(["']?\s*[:=]\s*["']?)[^\s"'&,}]+/gi;
const QUERY = /([?&](?:code|state)=)[^\s&#"']+/gi;
const LONG_RUN = /[A-Za-z0-9_-]{32,}/g;
const MASK = "[redacted]";

function randomLooking(run: string): boolean {
  return run.length >= 48 || (/[0-9]/.test(run) && /[A-Za-z]/.test(run));
}

/** Text safe to show or log: secrets masked, whitespace collapsed, at most `max` characters. */
export function scrub(text: unknown, max = 200, secrets: readonly (string | null | undefined)[] = []): string {
  let out = typeof text === "string" ? text : text instanceof Error ? text.message : String(text ?? "");
  for (const secret of secrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join(MASK);
  }
  out = out
    .replace(JWT, MASK)
    .replace(BEARER, `Bearer ${MASK}`)
    .replace(SK, MASK)
    .replace(NAMED, (_m, name: string, sep: string) => `${name}${sep}${MASK}`)
    .replace(QUERY, (_m, name: string) => `${name}${MASK}`)
    .replace(LONG_RUN, (run) => (randomLooking(run) ? MASK : run))
    .replace(/\s+/g, " ")
    .trim();
  if (out.length > max) out = `${out.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
  return out;
}

/** True when the text still holds something token-shaped (tests use it). */
export function looksSecret(text: string): boolean {
  return new RegExp(JWT.source).test(text) || new RegExp(BEARER.source, "i").test(text);
}
