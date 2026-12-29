/**
 * Signing in to and out of the ChatGPT plan:
 *   browser  PKCE + the loopback (loopback.ts). The Next server cannot open a browser, so the authorize
 * URL is returned in `pending.url` and the page opens it in a new tab;
 * `openExternal` stays a dependency for tests.
 *   device   the short code (deviceCode.ts), polled in the background; `pending.url` is OpenAI's page
 *            and `pending.userCode` the code the person types there.
 * One sign-in at a time: a new one (or cancelSignIn, signOut, dispose) stops the pending one, and a
 * stopped attempt's late result is ignored. Nothing returned here ever carries a token, a verifier, a
 * device id or an authorization code (the device's user code is meant to be read, so it is shown).
 * Server-only.
 */

import type { ChatGptPlanStatus, PlanErrorCode } from "../types";
import { isPlanError } from "../types";
import { DEVICE_REDIRECT_URI } from "./constants";
import { pollDeviceCode, requestDeviceCode, type DeviceCodeStart } from "./deviceCode";
import { MESSAGES, planError } from "./errors";
import { planLabel } from "./jwt";
import { startLoopback, type Loopback } from "./loopback";
import { authorizeUrl, exchangeCode, revokeToken, type FetchLike } from "./oauth";
import { createPkce, createState, type RandomBytes } from "./pkce";
import { scrub } from "./redact";
import type { PlanTokenBundle, TokenStore } from "./tokenStore";

export type SignInMethod = "browser" | "device";

/**
 * The contract's status plus two optional extras the UI may use: `code` (why the last sign-in failed,
 * e.g. "port-busy" → offer the code) and `memoryOnly` (no key to encrypt the sign-in on this computer).
 */
export type ChatGptPlanStatusView = ChatGptPlanStatus & { code?: PlanErrorCode; memoryOnly?: boolean };

export interface ServiceDeps {
  fetch: FetchLike;
  tokens: TokenStore;
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** Opens OpenAI's page. In the Next server this is a no-op: the UI opens `pending.url`. */
  openExternal(url: string): Promise<unknown>;
  random?: RandomBytes;
  ports: readonly number[];
  loopbackIdleMs: number;
  /** The signed-in account changed (the model list is then read again). */
  onAccountChanged(): void;
}

type Pending =
  | { method: "browser"; url: string; startedAt: string }
  | { method: "device"; userCode: string; verificationUrl: string; expiresAt: string | null; startedAt: string };

interface Attempt {
  id: number;
  controller: AbortController;
  loopback: Loopback | null;
  pending: Pending | null;
}

export class ChatGptPlanServiceImpl {
  private attempt: Attempt | null = null;
  private seq = 0;
  private lastError: { message: string; code: PlanErrorCode } | null = null;
  private readonly deps: ServiceDeps;

  constructor(deps: ServiceDeps) {
    this.deps = deps;
  }

  /** A sign-in is waiting for the person. */
  isSigningIn(): boolean {
    return !!this.attempt?.pending;
  }

  async status(): Promise<ChatGptPlanStatusView> {
    let bundle: PlanTokenBundle | null = null;
    try {
      bundle = await this.deps.tokens.get();
    } catch {
      bundle = null;
    }
    const pending = this.attempt?.pending ?? null;
    const state: ChatGptPlanStatus["state"] = pending
      ? "signing-in"
      : bundle
        ? "signed-in"
        : this.lastError
          ? "error"
          : "signed-out";
    const out: ChatGptPlanStatusView = { state };
    if (bundle) {
      if (bundle.email) out.email = bundle.email;
      const plan = planLabel(bundle.planType);
      if (plan) out.plan = plan;
      if (this.deps.tokens.memoryOnly) {
        out.memoryOnly = true;
        out.message = MESSAGES.memoryOnly;
      }
    }
    if (pending) {
      out.pending =
        pending.method === "browser"
          ? { method: "browser", url: pending.url }
          : {
              method: "device",
              url: pending.verificationUrl,
              userCode: pending.userCode,
              ...(pending.expiresAt ? { expiresAt: pending.expiresAt } : {}),
            };
    }
    if (state === "error" && this.lastError) {
      out.message = this.lastError.message;
      out.code = this.lastError.code;
    }
    return out;
  }

  /** Starts a sign-in (replacing a pending one) and answers the status with `pending`. Throws PlanError. */
  async startSignIn(method: SignInMethod): Promise<ChatGptPlanStatusView> {
    if (method !== "browser" && method !== "device") throw planError("internal", MESSAGES.signInFailed);
    this.stop();
    this.lastError = null;
    const attempt: Attempt = { id: ++this.seq, controller: new AbortController(), loopback: null, pending: null };
    this.attempt = attempt;
    try {
      if (method === "browser") await this.startBrowser(attempt);
      else await this.startDevice(attempt);
    } catch (err) {
      if (this.current(attempt)) {
        this.attempt = null;
        attempt.loopback?.close();
        this.fail(err);
      }
      throw isPlanError(err) ? err : planError("internal", MESSAGES.signInFailed);
    }
    return this.status();
  }

  private async startBrowser(attempt: Attempt): Promise<void> {
    const pkce = createPkce(this.deps.random);
    const state = createState(this.deps.random);
    const loopback = await startLoopback({ ports: this.deps.ports, state, idleMs: this.deps.loopbackIdleMs });
    if (!this.current(attempt)) {
      loopback.close();
      throw planError("canceled", MESSAGES.canceled);
    }
    attempt.loopback = loopback;
    const url = authorizeUrl({ redirectUri: loopback.redirectUri, challenge: pkce.challenge, state });
    attempt.pending = { method: "browser", url, startedAt: new Date(this.deps.now()).toISOString() };
    void this.finish(attempt, async (signal) => {
      const { code } = await loopback.result;
      return exchangeCode(this.deps.fetch, { code, redirectUri: loopback.redirectUri, verifier: pkce.verifier }, signal);
    });
    try {
      await this.deps.openExternal(url);
    } catch {
      // The page did not open: the UI shows the link to copy.
    }
  }

  private async startDevice(attempt: Attempt): Promise<void> {
    const start: DeviceCodeStart = await requestDeviceCode(this.deps.fetch, this.deps.now(), attempt.controller.signal);
    if (!this.current(attempt)) throw planError("canceled", MESSAGES.canceled);
    attempt.pending = {
      method: "device",
      userCode: start.userCode,
      verificationUrl: start.verificationUrl,
      expiresAt: start.expiresAt,
      startedAt: new Date(this.deps.now()).toISOString(),
    };
    void this.finish(attempt, async (signal) => {
      const { code, verifier } = await pollDeviceCode(
        start,
        { fetch: this.deps.fetch, now: this.deps.now, sleep: this.deps.sleep },
        signal,
      );
      return exchangeCode(this.deps.fetch, { code, redirectUri: DEVICE_REDIRECT_URI, verifier }, signal);
    });
  }

  /** Waits for the attempt's tokens in the background and keeps them (unless it was stopped). */
  private async finish(attempt: Attempt, obtain: (signal: AbortSignal) => ReturnType<typeof exchangeCode>): Promise<void> {
    try {
      const reply = await obtain(attempt.controller.signal);
      if (!this.current(attempt)) return;
      await this.deps.tokens.replace(reply);
      if (!this.current(attempt)) return;
      this.attempt = null;
      this.lastError = null;
      attempt.loopback?.close();
      this.deps.onAccountChanged();
    } catch (err) {
      if (!this.current(attempt)) return;
      this.attempt = null;
      attempt.loopback?.close();
      this.fail(err);
    }
  }

  async cancelSignIn(): Promise<ChatGptPlanStatusView> {
    this.stop();
    this.lastError = null;
    return this.status();
  }

  /** Revokes at OpenAI (best effort), then always forgets the sign-in on this computer. */
  async signOut(): Promise<{ revoked: boolean }> {
    this.stop();
    const bundle = await this.deps.tokens.get().catch(() => null);
    let revoked = false;
    if (bundle) {
      revoked = bundle.refreshToken
        ? await revokeToken(this.deps.fetch, bundle.refreshToken, "refresh_token")
        : await revokeToken(this.deps.fetch, bundle.accessToken, "access_token");
    }
    await this.deps.tokens.clear();
    this.lastError = null;
    this.deps.onAccountChanged();
    return { revoked };
  }

  dispose(): void {
    this.stop();
  }

  private current(attempt: Attempt): boolean {
    return this.attempt === attempt;
  }

  private stop(): void {
    const attempt = this.attempt;
    if (!attempt) return;
    this.attempt = null;
    attempt.controller.abort(planError("canceled", MESSAGES.canceled));
    attempt.loopback?.close();
  }

  private fail(err: unknown): void {
    if (isPlanError(err)) this.lastError = { message: scrub(err.message, 300), code: err.code };
    else this.lastError = { message: MESSAGES.signInFailed, code: "internal" };
  }
}
