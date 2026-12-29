/**
 * Content formats — the section skeletons the AI writer fills in.
 *
 * Every property starts on this built-in set and can override it per-property
 * (stored in brand_brains.formats, see lib/brand/store). `formatPrompt` renders one
 * format into the numbered outline that gets pasted into the writing prompt, so the
 * exact wording of `guidance` is behaviour, not documentation.
 *
 * Pure data — client-safe.
 */

import type { ContentFormat } from "./types";

const BUILT_IN_FORMATS: ContentFormat[] = [
  {
    id: "fmt_blog",
    name: "Blog post",
    type: "blog",
    isSocial: false,
    sections: [
      {
        id: "b_intro",
        kind: "intro",
        heading: "Introduction",
        guidance: "Hook in the first line, state who it's for, preview what they'll get. 60–120 words.",
        minWords: 60,
      },
      {
        id: "b_h2_1",
        kind: "h2",
        heading: "{{H2 — main subtopic}}",
        guidance: "A core subtopic from the research. Cover it concretely with specifics, examples, and data.",
        minWords: 150,
      },
      {
        id: "b_h2_2",
        kind: "h2",
        heading: "{{H2 — main subtopic}}",
        guidance: "Another subtopic competitors cover or a gap they miss. Add original value.",
        minWords: 150,
      },
      {
        id: "b_h2_3",
        kind: "h2",
        heading: "{{H2 — main subtopic}}",
        guidance: "A third angle: comparison, how-to, or pitfalls.",
        minWords: 150,
      },
      {
        id: "b_faq",
        kind: "faq",
        heading: "FAQ",
        guidance:
          "4–6 real questions people ask (from SERP 'people also ask' + AI engines), each answered in 2–4 sentences.",
        minWords: 120,
      },
      {
        id: "b_cta",
        kind: "cta",
        heading: "Call to action",
        guidance: "One clear next step in the brand voice, linking to a relevant product/page.",
        minWords: 30,
      },
    ],
  },
  {
    id: "fmt_pricing",
    name: "Pricing page",
    type: "pricing",
    isSocial: false,
    sections: [
      {
        id: "p_hero",
        kind: "intro",
        heading: "Hero",
        guidance: "Value proposition + the one-line promise. Confident, benefit-led.",
        minWords: 30,
      },
      {
        id: "p_plans",
        kind: "body",
        heading: "Plans",
        guidance: "Describe each tier: who it's for, headline price, what's included, the standout benefit.",
        minWords: 120,
      },
      {
        id: "p_compare",
        kind: "body",
        heading: "Why us",
        guidance: "Differentiators vs alternatives, grounded in the research.",
        minWords: 80,
      },
      {
        id: "p_faq",
        kind: "faq",
        heading: "Pricing FAQ",
        guidance: "Billing, refunds, upgrades, guarantees — the objections buyers have.",
        minWords: 100,
      },
      {
        id: "p_cta",
        kind: "cta",
        heading: "Call to action",
        guidance: "Strong close with the primary action.",
        minWords: 20,
      },
    ],
  },
  {
    id: "fmt_linkedin",
    name: "LinkedIn post",
    type: "social_linkedin",
    isSocial: true,
    constraints: {
      maxChars: 3000,
      notes: "Short lines, lots of line breaks, 1 idea. End with a question or CTA. 0–3 relevant hashtags.",
    },
    sections: [
      {
        id: "l_hook",
        kind: "intro",
        heading: "Hook",
        guidance: "A scroll-stopping first line (≤ 12 words).",
      },
      {
        id: "l_body",
        kind: "body",
        heading: "Body",
        guidance: "The insight/story in short punchy lines, generous line breaks.",
      },
      {
        id: "l_cta",
        kind: "cta",
        heading: "CTA",
        guidance: "A question or single call to action.",
      },
    ],
  },
  {
    id: "fmt_x",
    name: "X / Twitter",
    type: "social_x",
    isSocial: true,
    constraints: {
      maxChars: 280,
      notes: "Single post under 280 chars OR a numbered thread. Punchy, no fluff.",
    },
    sections: [
      {
        id: "x_post",
        kind: "body",
        heading: "Post / thread",
        guidance: "One sharp post under 280 chars, or a 3–6 tweet thread if the idea needs it.",
      },
    ],
  },
  {
    id: "fmt_instagram",
    name: "Instagram caption",
    type: "social_instagram",
    isSocial: true,
    constraints: {
      maxChars: 2200,
      notes: "Warm, visual, emoji-aware (respect brand emoji policy). 3–8 hashtags at the end.",
    },
    sections: [
      {
        id: "i_hook",
        kind: "intro",
        heading: "Hook",
        guidance: "First line that earns the 'more' tap.",
      },
      {
        id: "i_body",
        kind: "body",
        heading: "Caption",
        guidance: "Conversational body matching the brand voice.",
      },
      {
        id: "i_cta",
        kind: "cta",
        heading: "CTA + tags",
        guidance: "Call to action + 3–8 relevant hashtags.",
      },
    ],
  },
];

/** Deep-ish copy so callers (and the editor UI) can mutate without touching the constant. */
export function defaultFormats(): ContentFormat[] {
  return BUILT_IN_FORMATS.map((f) => ({ ...f, sections: f.sections.map((s) => ({ ...s })) }));
}

/** Look one up by id, display name, or type — whatever the caller happens to have. */
export function findFormat(formats: ContentFormat[], query: string | null | undefined): ContentFormat | null {
  if (!query) return null;
  const needle = query.toLowerCase().trim();
  return (
    formats.find(
      (f) => f.id.toLowerCase() === needle || f.name.toLowerCase() === needle || f.type === needle,
    ) ?? null
  );
}

/** Render a format as the numbered outline block that goes into the writing prompt. */
export function formatPrompt(format: ContentFormat): string {
  const lines = format.sections.map((s, i) => {
    const kind = s.kind === "h2" ? "H2" : s.kind.toUpperCase();
    const min = s.minWords ? ` (≥${s.minWords} words)` : "";
    return `${i + 1}. [${kind}] ${s.heading}${min} — ${s.guidance}`;
  });
  const c = format.constraints;
  const constraints = c ? `\nConstraints: ${c.maxChars ? `≤${c.maxChars} chars. ` : ""}${c.notes ?? ""}` : "";
  return `Format "${format.name}" (${format.isSocial ? "social, single short piece" : "long-form"}):
${lines.join("\n")}${constraints}`;
}
