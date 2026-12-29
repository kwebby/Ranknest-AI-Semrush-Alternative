/**
 * What create_carousel and create_thumbnail ask the same way on their setup card: which brand (the
 * user's Brand Voices), and which colours (the brand's, the template's, a curated palette or
 * their own). A social piece asks about template, colours and brand before it is
 * made, never decided by the model in text.
 *
 * Any of the user's ready Brand Voices can be picked, not only this chat's property's: the
 * user chose it on the card, so a client's brand on the agency's own chat is their call. The
 * chat's own property is only the default.
 *
 * Also what the image tools (create_carousel, create_thumbnail and the creative family) say an
 * image costs, and the choice card that doubles as an image spend's approval.
 *
 * Server-only (through the services).
 */

import { parseCustomColors, type RunChoice, type RunChoiceField, type RunChoiceOption, type SpendKind } from "@/lib/ai/agent/protocol";
import type { ImageModel } from "@/lib/ai/image-models";
import type { BrandSummary } from "@/lib/brand/types";
import { askToSpend, clean, skipped, stopped } from "./kit";
import type { ToolServices } from "./services";
import type { SpendAsk, ToolContext, ToolResult } from "./types";

/** An option id as a card may carry it (runs.ts cleanChoice drops any other). */
export const OPTION_ID_RE = /^[A-Za-z0-9 _.:@/+-]{1,120}$/;
const HEX_RE = /^#[0-9a-f]{6}$/i;

/** A path on this app, the only kind of image a card may show. */
export const sameOrigin = (url: string | null | undefined): string | undefined =>
  typeof url === "string" && /^\/(?![/\\])[^\s"'<>\\]{0,499}$/.test(url) ? url : undefined;

export const hexes = (colors: readonly unknown[] | null | undefined, max = 5): string[] =>
  (colors ?? []).filter((c): c is string => typeof c === "string" && HEX_RE.test(c)).map((c) => c.toLowerCase()).slice(0, max);

/* ───────────────────────────── brands ───────────────────────────── */

export const brandOptionId = (property: string): string => `brand:${property}`;

/** The user's ready Brand Voices a card can offer (a half-built one never reaches a prompt). */
export async function readyBrands(s: ToolServices): Promise<BrandSummary[]> {
  const all = await s.listBrains().catch(() => [] as BrandSummary[]);
  return all.filter((b) => b.status === "ready" && OPTION_ID_RE.test(brandOptionId(b.property)));
}

/**
 * The brand field: every ready Brand Voice (swatch, logo, one line) and "No brand". Defaults to
 * this chat's property's Brand Voice when it is ready, else "No brand". Null when the user has
 * no Brand Voice at all (a field with one choice is no choice).
 */
export function brandField(brands: readonly BrandSummary[], opts: { property: string | null | undefined; preferNone?: boolean }): RunChoiceField | null {
  if (!brands.length) return null;
  const options: RunChoiceOption[] = brands.slice(0, 59).map((b) => {
    const logo = sameOrigin(b.logoUrl);
    const colors = hexes(b.swatch);
    return {
      id: brandOptionId(b.property),
      label: clean(b.name || b.property, 80),
      ...(b.oneLiner ? { detail: clean(b.oneLiner, 200) } : {}),
      ...(colors.length ? { colors } : {}),
      ...(logo ? { imageUrl: logo } : {}),
    };
  });
  options.push({ id: "none", label: "No brand", detail: "No Brand Voice: the template's or the chosen colours only." });
  const own = opts.property ? brandOptionId(opts.property) : "";
  const preselected = !opts.preferNone && own && options.some((o) => o.id === own) ? own : "none";
  return { key: "brand", label: "Brand", kind: "brand", options, default: preselected };
}

/** The property behind a brand answer, or null for "No brand" (or no brand field). */
export const brandOf = (value: string | undefined): string | null => (value && value.startsWith("brand:") ? value.slice("brand:".length) || null : null);

/* ───────────────────────────── colours ───────────────────────────── */

/** A few tasteful palettes for when neither the brand's nor the template's colours are wanted. */
export const CURATED_PALETTES: readonly { id: string; label: string; colors: string[] }[] = [
  { id: "palette:mono", label: "Monochrome", colors: ["#111111", "#ffffff", "#9ca3af"] },
  { id: "palette:editorial", label: "Editorial red", colors: ["#f5f3ee", "#111111", "#e63946"] },
  { id: "palette:midnight", label: "Midnight & lime", colors: ["#0b1020", "#f5f5f0", "#c6f432"] },
  { id: "palette:ocean", label: "Ocean blue", colors: ["#f2f7ff", "#0b2545", "#2f80ed", "#8ecae6"] },
  { id: "palette:forest", label: "Forest & cream", colors: ["#14352a", "#f3eee2", "#7fb77e"] },
  { id: "palette:sunset", label: "Sunset coral", colors: ["#fff4ec", "#1f1d2b", "#ff6b4a", "#ffb547"] },
];

/**
 * The colours field: the brand's (when a brand field is on the card), the template's, the curated
 * palettes, and up to five of the user's own. "brand" is the default when a brand is preselected.
 */
export function colorsField(opts: { brand: RunChoiceField | null; template: { key: string; label: string; detail: string } }): RunChoiceField {
  const options: RunChoiceOption[] = [
    ...(opts.brand ? [{ id: "brand", label: "Brand colours", detail: "The picked Brand Voice's palette.", colorsFrom: "brand" }] : []),
    { id: "template", label: opts.template.label, detail: opts.template.detail, colorsFrom: opts.template.key },
    ...CURATED_PALETTES.map((p) => ({ id: p.id, label: p.label, colors: [...p.colors] })),
  ];
  const preselected = opts.brand && opts.brand.default !== "none" ? "brand" : "template";
  return { key: "colors", label: "Colours", kind: "palette", options, default: preselected, allowCustom: true, hint: "Or pick up to five of your own." };
}

/** What a colours answer means: one of the picked sources, or exact colours. */
export type ColorsChoice = { kind: "brand" } | { kind: "template" } | { kind: "exact"; colors: string[]; label: string };

export function colorsOf(value: string | undefined): ColorsChoice {
  if (value === "brand") return { kind: "brand" };
  const curated = CURATED_PALETTES.find((p) => p.id === value);
  if (curated) return { kind: "exact", colors: [...curated.colors], label: curated.label };
  const custom = value ? parseCustomColors(value) : null;
  if (custom?.length) return { kind: "exact", colors: custom, label: `your colours (${custom.join(", ")})` };
  return { kind: "template" };
}

/* ───────────────────────────── what images cost ───────────────────────────── */

export const dollars = (n: number): string => (n < 0.1 ? `$${n.toFixed(3)}` : `$${n.toFixed(2)}`);

/**
 * What a spend card says `n` images cost on `model`: "about $0.57 for 3 ($0.19 an image at high
 * quality)". OpenAI's listed rate is its high-quality one (lib/ai/image-models), so below high the
 * card says "at most" instead of guessing a lower figure — a wrong price is worse than none. Other
 * models are listed at one price whatever quality they accept.
 */
export function imageCostWords(model: ImageModel, n: number, quality?: string | null): string {
  if (model.pricePerImage == null) return "this model's price is not listed";
  const approx = model.priceUnit === "token" || model.priceUnit === "megapixel" ? "≈" : "";
  const total = `${approx}${dollars(model.pricePerImage * n)}`;
  const each = `${approx}${dollars(model.pricePerImage)}`;
  if (model.provider !== "openai") return `about ${total} for ${n} (${each} an image)`;
  const q = String(quality ?? "").toLowerCase();
  if (q === "high") return `about ${total} for ${n} (${each} an image at high quality)`;
  return `at most ${total} for ${n} (${each} an image is the high-quality rate; ${q === "low" || q === "medium" ? q : "the default quality"} costs less)`;
}

/** "with GPT Image 2 on your OpenAI key" / "with Nano Banana through OpenRouter". */
export const imageModelWords = (model: Pick<ImageModel, "name" | "provider">): string =>
  `with ${model.name} ${model.provider === "openai" ? "on your OpenAI key" : "through OpenRouter"}`;

/* ───────────────────────────── a card that is also the spend ───────────────────────────── */

/**
 * A choice card that is also a spend's approval (`spend` on the card puts the confirm card's cost
 * line above its button): the user sets the last options and approves the spend in one step.
 *
 * Unlike askChoice there is no default where no card can be shown — nobody said yes, so nothing is
 * spent. A reporter that can confirm but not show choice cards gets a plain confirm card instead
 * (the fields keep their defaults); one that can do neither refuses as askToSpend does. Cancel,
 * a timeout or the answer's limit of paid calls is the same "Skipped" / "limit" result a confirm
 * card gives; Stop is stopped().
 */
export async function askSpendChoice(
  ctx: ToolContext,
  choice: Omit<RunChoice, "id" | "tool"> & { spend: SpendKind },
): Promise<Record<string, string> | ToolResult> {
  const defaults = Object.fromEntries(choice.fields.map((f) => [f.key, f.default]));
  const ask: SpendAsk = { title: choice.title, detail: choice.detail ?? "", spend: choice.spend };
  if (!ctx.report?.choose || ctx.report.canAsk === false) return (await askToSpend(ctx, [ask])) ?? defaults;
  let values: Record<string, string> | null = null;
  try {
    values = await ctx.report.choose(choice);
  } catch {
    values = null;
  }
  if (ctx.signal?.aborted) return stopped();
  if (!values) return skipped(ask, ctx.report.overSpendLimit?.() ? "limit" : "declined");
  return { ...defaults, ...values };
}
