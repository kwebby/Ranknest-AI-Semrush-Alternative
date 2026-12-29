/**
 * The shapes a run request may carry, checked before anything starts. A malformed field used to
 * get as far as the loop: a non-string model id failed on `.trim()` (a 500), and a `null` in
 * `references` ended the run with "Cannot read properties of null (reading 'type')", which the
 * user then read as the answer.
 *
 * Pure: no runtime imports.
 */

import type { ChatReference } from "@/lib/ai/chat";

const MAX_REFERENCES = 20;

const shortString = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;

/** A reference the loop can use: a tool by name, or a past conversation by id. */
export function isChatReference(r: unknown): r is ChatReference {
  if (!r || typeof r !== "object" || Array.isArray(r)) return false;
  const ref = r as Record<string, unknown>;
  if (ref.type === "tool") return shortString(ref.name, 64);
  if (ref.type === "conversation") return shortString(ref.id, 200);
  return false;
}

/** The well-formed references, each reduced to its known fields (labels and titles made strings). */
export function cleanReferences(raw: unknown): ChatReference[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatReference[] = [];
  for (const r of raw) {
    if (!isChatReference(r)) continue;
    if (r.type === "tool") out.push({ type: "tool", name: r.name.trim(), label: String(r.label ?? r.name).slice(0, 120) });
    else out.push({ type: "conversation", id: r.id.trim(), title: String(r.title ?? "").slice(0, 200) });
    if (out.length >= MAX_REFERENCES) break;
  }
  return out;
}

/** `references` is absent or an array (its entries are filtered, not judged). */
export const referencesShapeOk = (raw: unknown): boolean => raw == null || Array.isArray(raw);

/** The picker's choice: absent/null, or { provider?: string, model: string }. */
export function modelChoiceOk(raw: unknown): boolean {
  if (raw == null) return true;
  if (typeof raw !== "object" || Array.isArray(raw)) return false;
  const m = raw as Record<string, unknown>;
  if (m.model != null && typeof m.model !== "string") return false;
  if (m.provider != null && typeof m.provider !== "string") return false;
  return typeof m.model !== "string" || m.model.length <= 200;
}
