// What the tests here share: one brand voice, and ways to read and press what a component returned.
import assert from "node:assert/strict";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import type { BrandBrain } from "@/lib/brand/types";
import { BrandDetail } from "../BrandBrainView";

export const MINE = "sc-domain:example.com";

export const BRAIN: BrandBrain = {
  property: MINE,
  name: "Example Outdoors",
  status: "ready",
  oneLiner: "Honest outdoor gear guides.",
  voice: { summary: "Calm.", tone: ["clear"], casing: "", sentenceShape: "", person: "", emoji: "", do: [], dont: [], headlines: [] },
  colors: { brand: [{ name: "Amber", hex: "#d97b29", role: "brand" }], neutrals: [], semantic: [], gradients: [] },
  fonts: { sans: "Inter", families: [] },
  tokens: { radii: [], shadows: [], spacing: [], type: [] },
  extraction: null,
  bannedWords: ["delve"],
  customWords: ["synergy", "leverage"],
  allowedWords: ["robust"],
  logoUrl: "https://example.com/logo.svg",
  faviconUrl: null,
  screenshotUrl: "data:image/png;base64,xx",
  designMd: "# Example",
  applyVoice: true,
  applyBanned: true,
  formats: [],
  builtAt: null,
  updatedAt: null,
};

export const open = (property = MINE) =>
  mount(BrandDetail, { property, name: "Example", onBack() {} }, new Map<unknown, unknown>([[SearchParamsContext, new URLSearchParams()]]));

export type El = ReactElement<Record<string, unknown>>;

/** Every element in what a component returned, in the order it's drawn, including those passed as props (such as `actions`). */
export function elements(node: ReactNode, out: El[] = []): El[] {
  if (Array.isArray(node)) for (const n of node) elements(n, out);
  else if (isValidElement<Record<string, unknown>>(node)) {
    out.push(node);
    for (const value of Object.values(node.props)) if (value && typeof value === "object") elements(value as ReactNode, out);
  }
  return out;
}

export const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** Everything a component returned says. */
export const says = (page: ReactNode) => words(renderToStaticMarkup(page as ReactElement));
export const button = (page: ReactNode, name: string) => elements(page).find((e) => e.type === "button" && words(renderToStaticMarkup(e)) === name);
export const buttons = (page: ReactNode) => elements(page).filter((e) => e.type === "button").map((e) => words(renderToStaticMarkup(e)));

export function press(el: El | undefined, name: "onClick" | "onConfirm" | "onCancel" = "onClick") {
  assert.ok(el, `something with ${name}`);
  assert.ok(!el.props.disabled, "it isn't disabled");
  (el.props[name] as () => void)();
}

/** Types into the field with this value. */
export function type(page: ReactNode, from: string, to: string) {
  const field = elements(page).find((e) => (e.type === "input" || e.type === "textarea") && e.props.value === from);
  assert.ok(field, `a field with ${from}`);
  (field.props.onChange as (e: unknown) => void)({ target: { value: to } });
}

/** The ways a route can fail, and what the page has to make of each. */
export const FAILURES = {
  "a site that isn't connected any more": { answer: () => Response.json({ error: "unknown_property" }, { status: 404 }), says: (undone: string) => `example.com isn't connected any more, so nothing was ${undone}.` },
  "sites that can't be checked": {
    answer: () => Response.json({ error: "sites_unavailable" }, { status: 503 }),
    says: (undone: string) => `RanknestAI couldn't check which sites your Google account has, so nothing was ${undone}. Try again, or reconnect Google under Properties.`,
  },
  "a server error": { answer: () => new Response("<h1>Internal Server Error</h1>", { status: 500 }), says: () => "That didn't work. Try again." },
  "a 404 about something else": { answer: () => Response.json({ error: "not_ready" }, { status: 404 }), says: () => "That didn't work. Try again." },
  "no connection": {
    answer: (): Response => {
      throw new TypeError("Failed to fetch");
    },
    says: () => "That didn't work. Try again.",
  },
};
