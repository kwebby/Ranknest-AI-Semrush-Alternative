/**
 * The models a ChatGPT plan offers:
 * GET {codex}/models?client_version=0.999.0 (constants MODEL_CATALOG_CLIENT_VERSION: the backend drops
 * models whose `minimal_client_version` is above it) with the account's headers → `{ models: [{ slug,
 * display_name, description, visibility, priority, context_window, input_modalities, … }] }`. Only
 * `visibility: "list"` entries are offered, sorted by priority; the first is the plan's default (as Codex
 * picks it). When the list cannot be read, a built-in list stands in (`live: false`, "may not be on your
 * plan"). Its slugs, names and context sizes are facts read from openai/codex
 * `codex-rs/models-manager/models.json` (Apache-2.0; no code copied). Server-only.
 */

import type { PlanModel } from "../types";

export interface CodexModel {
  slug: string;
  name: string;
  description?: string;
  contextLength?: number;
  seesImages: boolean;
}

export const BUILT_IN_MODELS: readonly CodexModel[] = [
  { slug: "gpt-6-astra", name: "GPT-6 Astra", contextLength: 272_000, seesImages: true },
  { slug: "gpt-6-sol", name: "GPT-6 Sol", contextLength: 272_000, seesImages: true },
  { slug: "gpt-6-luna", name: "GPT-6 Luna", contextLength: 272_000, seesImages: true },
  { slug: "gpt-5.6-sol", name: "GPT-5.6 Sol", contextLength: 272_000, seesImages: true },
  { slug: "gpt-5.6-terra", name: "GPT-5.6 Terra", contextLength: 272_000, seesImages: true },
  { slug: "gpt-5.6-luna", name: "GPT-5.6 Luna", contextLength: 272_000, seesImages: true },
  { slug: "gpt-5.5", name: "GPT-5.5", contextLength: 272_000, seesImages: true },
];

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
/** A model id the backend could know: never a path, a URL or an OpenRouter "author/model" id. */
export const SLUG = /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,99}$/;

/** 'GPT-6-Astra' → 'GPT-6 Astra' (a readable name from the list's own display name). */
function niceName(display: string, slug: string): string {
  const name = display.trim() || slug;
  return name.replace(/^(GPT-\d+(?:\.\d+)?)-(?=[A-Za-z])/, "$1 ").slice(0, 80);
}

/** The backend's list → the models we offer, best first. Unreadable entries are skipped. */
export function mapCodexModels(json: unknown): CodexModel[] {
  const list = isRec(json) && Array.isArray(json.models) ? json.models : [];
  const rows: { m: CodexModel; priority: number; index: number }[] = [];
  list.forEach((raw, index) => {
    if (!isRec(raw)) return;
    const slug = typeof raw.slug === "string" ? raw.slug.trim() : "";
    if (!SLUG.test(slug)) return;
    if (raw.visibility !== undefined && raw.visibility !== "list") return;
    const display = typeof raw.display_name === "string" ? raw.display_name : "";
    const modalities = Array.isArray(raw.input_modalities) ? raw.input_modalities : null;
    const context =
      typeof raw.context_window === "number" && raw.context_window > 0 ? Math.floor(raw.context_window) : undefined;
    const m: CodexModel = { slug, name: niceName(display, slug), seesImages: modalities ? modalities.includes("image") : true };
    if (typeof raw.description === "string" && raw.description.trim()) m.description = raw.description.trim().slice(0, 160);
    if (context) m.contextLength = context;
    const priority = typeof raw.priority === "number" ? raw.priority : Number.MAX_SAFE_INTEGER;
    rows.push({ m, priority, index });
  });
  rows.sort((a, b) => a.priority - b.priority || a.index - b.index);
  return rows.map((r) => r.m);
}

/** Plan models in the shared contract's shape (bare ids; the first is the plan's default). */
export function toPlanModels(models: readonly CodexModel[], live: boolean): PlanModel[] {
  return models.map((m, i) => {
    const model: PlanModel = { id: m.slug, name: m.name, live };
    if (m.contextLength) model.contextLength = m.contextLength;
    if (i === 0) model.isDefault = true;
    return model;
  });
}
