/**
 * What Query Fan-Out's routes share about paid work (./paid): whose it is, and their answers to its
 * refusals. Server-only.
 */

import type { NextResponse } from "next/server";
import { bad, failure } from "./http";
import { PaidRefused, cardToken, type ApprovedAi, type PaidOwner } from "./paid";
import { ReportKept } from "./report";
import { FanoutRefused } from "./service";

/** The checked site in a request as an owner of paid work. Null with none: General owns no paid work, and none is bought for it. */
export function ownerOf(ctx: { scope: string; property: string | null; ownTarget: string }): PaidOwner | null {
  return ctx.scope && ctx.property && ctx.ownTarget ? { scope: ctx.scope, property: ctx.property, target: ctx.ownTarget } : null;
}

/** The token of the price card that was approved, from a request. */
export const cardOf = (value: unknown): string | undefined => (value === undefined || value === null ? undefined : String(value).slice(0, 80));

/** What the price question showed about its AI calls, from a request. A size that isn't a number was never approved. */
export const approvedOf = (body: Record<string, unknown>): ApprovedAi => ({
  ...(body.approvedModel === undefined ? {} : { model: String(body.approvedModel) }),
  ...(body.approvedTokens === undefined ? {} : { tokens: Number(body.approvedTokens) || 0 }),
});

const STATUS: Record<PaidRefused["code"], number> = { waiting: 409, full: 409, busy: 409, stale: 409, unknown_work: 404, unsure: 503 };
const isPaidCode = (code: string): code is PaidRefused["code"] => Object.hasOwn(STATUS, code);

/** A refusal or a kept result as a route's answer. `otherwise` answers any other error. A new card comes with a new price. */
export function answerPaid(err: unknown, otherwise: (err: unknown) => NextResponse = failure): NextResponse {
  if (err instanceof PaidRefused || (err instanceof FanoutRefused && isPaidCode(err.code))) {
    return bad(err.code, err.message, STATUS[err.code as PaidRefused["code"]], { ...(err.work ? { work: err.work } : {}), card: cardToken() });
  }
  if (err instanceof FanoutRefused && err.quote) return bad(err.code, err.message, 409, { quote: err.quote, card: cardToken() });
  if (err instanceof ReportKept) return bad(err.code, err.message, err.code === "unsaved" ? 500 : 502, { work: err.work });
  return otherwise(err);
}
