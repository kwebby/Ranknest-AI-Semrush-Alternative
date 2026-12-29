/**
 * The social formats an AI Flow document can be repurposed into — the canvas's "All socials" and
 * per-format repurpose, and AI chat's flow_repurpose — and the platforms they post to.
 *
 * `skeleton` is the instruction handed to the model — it is what makes an
 * "X thread" come back as a numbered thread rather than a blog post, so the
 * wording matters as much as any prompt in the app.
 *
 * Moved here from components/flow/social.tsx (which re-exports it, beside the platform marks it
 * draws) so server code can read the list without pulling in a component file. Client-safe: data
 * only, no imports.
 */

export type Platform = "x" | "youtube" | "instagram" | "linkedin" | "pinterest" | "facebook" | "bluesky" | "threads";

export const SOCIAL_PLATFORMS: Platform[] = [
  "x",
  "youtube",
  "instagram",
  "linkedin",
  "pinterest",
  "facebook",
  "bluesky",
  "threads",
];

export const PLATFORM_LABEL: Record<Platform, string> = {
  x: "X",
  youtube: "YouTube",
  instagram: "Instagram",
  linkedin: "LinkedIn",
  pinterest: "Pinterest",
  facebook: "Facebook",
  bluesky: "Bluesky",
  threads: "Threads",
};

export interface SocialFormat {
  id: string;
  platform: Platform;
  name: string;
  isSocial: true;
  skeleton: string;
}

export const SOCIAL_FORMATS: SocialFormat[] = [
  {
    id: "x_post",
    platform: "x",
    name: "X post",
    isSocial: true,
    skeleton:
      "A single X/Twitter post under 280 characters. One sharp idea, punchy, no fluff. At most one hashtag. Start with a '# X post' title line, then the post.",
  },
  {
    id: "x_thread",
    platform: "x",
    name: "X thread",
    isSocial: true,
    skeleton:
      "A numbered X/Twitter thread of 4–7 tweets. Tweet 1 is a scroll-stopping hook; each tweet ≤280 chars, one idea each, building to a payoff; final tweet is a CTA. Number them '1/', '2/' …. Start with a '# X thread' title line.",
  },
  {
    id: "instagram_carousel",
    platform: "instagram",
    name: "Instagram carousel",
    isSocial: true,
    skeleton:
      "An Instagram carousel of 6–9 slides. For each slide write 'Slide N:' a bold heading + 1–2 short lines (≤12 words/line). Slide 1 is the hook, the last slide is the CTA. After the slides add a short caption and 3–8 hashtags. Start with a '# Instagram carousel' title line.",
  },
  {
    id: "instagram_reel",
    platform: "instagram",
    name: "Instagram Reel script",
    isSocial: true,
    skeleton:
      "A 20–40 second Instagram Reel script. Give a HOOK (first 2 seconds), then 3–5 beats each as [On-screen text] + voiceover line, then a CTA. End with a short caption + hashtags. Punchy and visual. Start with a '# Instagram Reel script' title line.",
  },
  {
    id: "youtube_shorts",
    platform: "youtube",
    name: "YouTube Shorts script",
    isSocial: true,
    skeleton:
      "A YouTube Shorts script (≤60 seconds). Open with a 1–2 second hook, deliver 3–5 fast value beats with [Visual] cues + spoken lines, end with a subscribe/CTA. Then give a Title and Description. Start with a '# YouTube Shorts script' title line.",
  },
  {
    id: "linkedin_post",
    platform: "linkedin",
    name: "LinkedIn post",
    isSocial: true,
    skeleton:
      "A LinkedIn post. Scroll-stopping first line, short punchy lines with generous line breaks, one insight or story, end with a question or CTA. 0–3 relevant hashtags. Start with a '# LinkedIn post' title line.",
  },
  {
    id: "pinterest",
    platform: "pinterest",
    name: "Pinterest pin ideas",
    isSocial: true,
    skeleton:
      "3–5 Pinterest pin ideas. For each give a keyword-rich Pin title (≤100 chars), a 1–2 sentence keyword-optimized description with a CTA, and a one-line image idea. Optimize for search. Start with a '# Pinterest pin ideas' title line.",
  },
  {
    id: "bluesky",
    platform: "bluesky",
    name: "Bluesky post",
    isSocial: true,
    skeleton:
      "A Bluesky post under 300 characters — conversational, authentic, low fluff. If the idea needs it, a short 2–3 post thread. Start with a '# Bluesky post' title line.",
  },
  {
    id: "threads",
    platform: "threads",
    name: "Threads post",
    isSocial: true,
    skeleton:
      "A Threads post — casual and conversational, 1–3 short paragraphs or a mini thread. Hook first, plain language, light CTA. Start with a '# Threads post' title line.",
  },
];
