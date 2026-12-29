/**
 * The ChatGPT plan's sign-in on this computer:
 *   - one bundle `{ v: 1, accessToken, refreshToken, idToken, expiresAt, accountId, email, planType,
 *     obtainedAt }`, stored as ONE encrypted string through a `PlanSecretStore` (RanknestAI: the
 *     AES-256-GCM file of secrets.ts), which never writes plain: without a key the bundle lives in this
 *     module's memory until the server stops (`memoryOnly`)
 *   - refreshed single-flight before a call when less than 5 minutes (or 20 % of its lifetime) remain,
 *     without an expiry after 8 days, and once after a 401 (`force`)
 *   - a permanent refusal of the refresh (invalid_grant and friends) removes it → 'signed-out-by-provider'
 * Tokens never leave this module except as the Authorization header built in codexClient.ts and
 * planProvider.ts. Server-only.
 */

import { REFRESH_MARGIN_MS, REFRESH_WITHOUT_EXPIRY_MS } from "./constants";
import { MESSAGES, isSignedOutError, planError } from "./errors";
import { planClaims } from "./jwt";
import { isPlanError } from "../types";
import { refreshTokens, type FetchLike, type TokenReply } from "./oauth";

export interface PlanTokenBundle {
  v: 1;
  accessToken: string;
  refreshToken: string | null;
  idToken: string | null;
  /** The access token's expiry, ISO (from `expires_in`, else its `exp`). */
  expiresAt: string | null;
  accountId: string | null;
  email: string | null;
  planType: string | null;
  obtainedAt: string;
}

/** Where the bundle is kept at rest (secrets.ts in the app; an in-memory stand-in in tests). */
export interface PlanSecretStore {
  get(): Promise<string | null>;
  /** `stored: false` = nothing was written (no encryption key, or `null` cleared it). */
  store(value: string | null): Promise<{ stored: boolean }>;
}

export interface TokenStoreDeps {
  secrets: PlanSecretStore;
  fetch: FetchLike;
  now(): number;
}

const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** A stored string back to a bundle, or null when it is not one of ours. */
export function parseBundle(text: string | null): PlanTokenBundle | null {
  if (!text) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (!json || typeof json !== "object") return null;
  const r = json as Record<string, unknown>;
  const accessToken = s(r.accessToken);
  if (r.v !== 1 || !accessToken) return null;
  return {
    v: 1,
    accessToken,
    refreshToken: s(r.refreshToken),
    idToken: s(r.idToken),
    expiresAt: s(r.expiresAt),
    accountId: s(r.accountId),
    email: s(r.email),
    planType: s(r.planType),
    obtainedAt: s(r.obtainedAt) ?? new Date(0).toISOString(),
  };
}

/** The bundle for a token reply (a refresh keeps what the reply leaves out). */
export function bundleOf(reply: TokenReply, prev: PlanTokenBundle | null, now: number): PlanTokenBundle {
  const idToken = reply.idToken ?? prev?.idToken ?? null;
  const claims = planClaims(idToken, reply.accessToken);
  const expiresAt = reply.expiresIn ? new Date(now + reply.expiresIn * 1000).toISOString() : claims.expiresAt;
  return {
    v: 1,
    accessToken: reply.accessToken,
    refreshToken: reply.refreshToken ?? prev?.refreshToken ?? null,
    idToken,
    expiresAt,
    accountId: claims.accountId ?? prev?.accountId ?? null,
    email: claims.email ?? prev?.email ?? null,
    planType: claims.planType ?? prev?.planType ?? null,
    obtainedAt: new Date(now).toISOString(),
  };
}

/** Whether the bundle should be refreshed before a call. */
export function needsRefresh(b: PlanTokenBundle, now: number): boolean {
  const obtained = Date.parse(b.obtainedAt);
  const expires = b.expiresAt ? Date.parse(b.expiresAt) : NaN;
  if (Number.isFinite(expires)) {
    const lifetime = Number.isFinite(obtained) ? Math.max(0, expires - obtained) : 0;
    return expires - now < Math.max(REFRESH_MARGIN_MS, lifetime * 0.2);
  }
  return !Number.isFinite(obtained) || now - obtained > REFRESH_WITHOUT_EXPIRY_MS;
}

function expired(b: PlanTokenBundle, now: number): boolean {
  const expires = b.expiresAt ? Date.parse(b.expiresAt) : NaN;
  return Number.isFinite(expires) && expires <= now;
}

export class TokenStore {
  private memory: PlanTokenBundle | null = null;
  private loaded = false;
  private loading: Promise<PlanTokenBundle | null> | null = null;
  private refreshing: Promise<PlanTokenBundle> | null = null;
  /** Bumped by every sign-in and sign-out, so a refresh that finishes afterwards is dropped. */
  private generation = 0;
  /** This computer could not encrypt the sign-in: it is kept in memory only, until the server stops. */
  memoryOnly = false;
  private readonly deps: TokenStoreDeps;

  constructor(deps: TokenStoreDeps) {
    this.deps = deps;
  }

  /** The current sign-in (read once from the encrypted file, then kept in memory). */
  async get(): Promise<PlanTokenBundle | null> {
    if (this.loaded) return this.memory;
    if (!this.loading) {
      const generation = this.generation;
      this.loading = (async () => {
        let text: string | null = null;
        try {
          text = await this.deps.secrets.get();
        } catch {
          text = null;
        }
        if (generation === this.generation && !this.loaded) {
          this.memory = parseBundle(text);
          this.loaded = true;
        }
        return this.memory;
      })().finally(() => {
        this.loading = null;
      });
    }
    return this.loading;
  }

  /** A new sign-in (from the browser or the code). */
  async replace(reply: TokenReply): Promise<PlanTokenBundle> {
    this.generation++;
    return this.write(bundleOf(reply, null, this.deps.now()));
  }

  /** Signs out on this computer: the file and the memory copy go, whatever happens. */
  async clear(): Promise<void> {
    this.generation++;
    this.memory = null;
    this.loaded = true;
    this.memoryOnly = false;
    try {
      await this.deps.secrets.store(null);
    } catch {
      // The memory copy is gone; a stale encrypted file is retried on the next sign-out.
    }
  }

  /**
   * A bundle good for a call: refreshed first when due (or always with `force`, after a 401). Throws
   * 'not-signed-in' when there is no sign-in, 'signed-out-by-provider' when OpenAI refused the refresh
   * for good (the sign-in is then removed); a transient refresh failure keeps using a token that has
   * not expired yet.
   */
  async fresh(opts: { force?: boolean } = {}): Promise<PlanTokenBundle> {
    const b = await this.get();
    if (!b) throw planError("not-signed-in", MESSAGES.notSignedIn);
    const now = this.deps.now();
    if (!opts.force && !needsRefresh(b, now)) return b;
    if (!b.refreshToken) {
      if (opts.force || expired(b, now)) {
        await this.clear();
        throw planError("signed-out-by-provider", MESSAGES.signedOut);
      }
      return b;
    }
    if (!this.refreshing) {
      const generation = this.generation;
      const refreshToken = b.refreshToken;
      this.refreshing = (async () => {
        try {
          const reply = await refreshTokens(this.deps.fetch, refreshToken);
          if (generation !== this.generation) throw planError("not-signed-in", MESSAGES.notSignedIn);
          return await this.write(bundleOf(reply, b, this.deps.now()));
        } catch (err) {
          if (isSignedOutError(err) && generation === this.generation) await this.clear();
          throw err;
        }
      })().finally(() => {
        this.refreshing = null;
      });
    }
    try {
      return await this.refreshing;
    } catch (err) {
      if (isPlanError(err) && !isSignedOutError(err) && !opts.force && !expired(b, now)) return b;
      throw err;
    }
  }

  private async write(bundle: PlanTokenBundle): Promise<PlanTokenBundle> {
    this.memory = bundle;
    this.loaded = true;
    let stored = false;
    try {
      stored = (await this.deps.secrets.store(JSON.stringify(bundle))).stored;
    } catch {
      stored = false;
    }
    this.memoryOnly = !stored;
    return bundle;
  }
}
