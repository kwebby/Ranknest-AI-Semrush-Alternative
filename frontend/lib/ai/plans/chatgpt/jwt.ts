/**
 * Reads the claims of OUR OWN tokens, straight from OpenAI's token endpoint over TLS: the account id for
 * the `chatgpt-account-id` header, and the email and plan for labels. No signature check: nothing here is
 * trusted for anything but those. Server-only.
 */

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The payload of a JWT, or null when it is not one. */
export function jwtPayload(token: string | null | undefined): Rec | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1]) return null;
  try {
    const json = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as unknown;
    return isRec(json) ? json : null;
  } catch {
    return null;
  }
}

export interface PlanClaims {
  email: string | null;
  accountId: string | null;
  planType: string | null;
  /** The access token's `exp`, ISO. */
  expiresAt: string | null;
}

const AUTH_CLAIM = "https://api.openai.com/auth";
const PROFILE_CLAIM = "https://api.openai.com/profile";

/** Claims from the ID token, falling back to the access token (both are ours). */
export function planClaims(idToken: string | null, accessToken: string | null): PlanClaims {
  const id = jwtPayload(idToken);
  const access = jwtPayload(accessToken);
  const authOf = (p: Rec | null): Rec | null => (p && isRec(p[AUTH_CLAIM]) ? p[AUTH_CLAIM] : null);
  const profileOf = (p: Rec | null): Rec | null => (p && isRec(p[PROFILE_CLAIM]) ? p[PROFILE_CLAIM] : null);
  const idAuth = authOf(id);
  const accessAuth = authOf(access);
  const email = str(id?.email) ?? str(profileOf(id)?.email) ?? str(access?.email) ?? str(profileOf(access)?.email);
  const accountId = str(idAuth?.chatgpt_account_id) ?? str(accessAuth?.chatgpt_account_id);
  const planType = str(idAuth?.chatgpt_plan_type) ?? str(accessAuth?.chatgpt_plan_type);
  const exp = typeof access?.exp === "number" && Number.isFinite(access.exp) ? access.exp : null;
  return {
    email,
    accountId,
    planType,
    expiresAt: exp ? new Date(exp * 1000).toISOString() : null,
  };
}

/** 'plus' → 'Plus', 'pro' → 'Pro', 'business' → 'Business'. */
export function planLabel(planType: string | null): string | null {
  if (!planType) return null;
  const clean = planType.replace(/[_-]+/g, " ").trim();
  if (!clean) return null;
  return clean.replace(/\b\w/g, (c) => c.toUpperCase());
}
