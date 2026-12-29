/**
 * PKCE (RFC 7636, S256) and the sign-in `state` for the browser sign-in. The
 * verifier and state live only in the one attempt's memory; neither is ever logged or
 * returned by a route (the state rides in the authorize URL, as OAuth requires). Server-only.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export type RandomBytes = (size: number) => Buffer;

export interface Pkce {
  verifier: string;
  challenge: string;
}

export function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

/** S256 challenge of a verifier. */
export function challengeOf(verifier: string): string {
  return base64Url(createHash("sha256").update(verifier, "ascii").digest());
}

/** 64 random bytes → an 86-character verifier (as Codex makes it; RFC 7636 allows 43–128). */
export function createPkce(random: RandomBytes = randomBytes): Pkce {
  const verifier = base64Url(random(64));
  return { verifier, challenge: challengeOf(verifier) };
}

/** 32 random bytes, base64url. */
export function createState(random: RandomBytes = randomBytes): string {
  return base64Url(random(32));
}

/** Constant-time string comparison (digests first, so the lengths do not leak either). */
export function safeEqual(a: string, b: string): boolean {
  const da = createHash("sha256").update(String(a)).digest();
  const db = createHash("sha256").update(String(b)).digest();
  return timingSafeEqual(da, db) && a.length === b.length;
}
