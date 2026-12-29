/**
 * Server-side social-platform detection and URL harvesting.
 *
 * Deliberately a standalone copy of the patterns in components/flow/social.tsx: that
 * module also exports React icons, and dragging JSX into the API routes' bundle just
 * to reuse eight regexes is not worth it. Keep the two lists in sync.
 *
 * Server-only.
 */

const SOCIAL_PLATFORMS = [
  "x",
  "youtube",
  "instagram",
  "linkedin",
  "pinterest",
  "facebook",
  "bluesky",
  "threads",
];

/** Loose patterns so a node can be matched from a format id, name or platform. */
const PLATFORM_PATTERNS: [RegExp, string][] = [
  [/bluesky|bsky/i, "bluesky"],
  [/threads/i, "threads"],
  [/pinterest|\bpin(?:terest)?\b/i, "pinterest"],
  [/youtube|shorts|yt[\s_-]/i, "youtube"],
  [/instagram|reel|carousel|\big\b/i, "instagram"],
  [/linkedin/i, "linkedin"],
  [/facebook|\bfb\b/i, "facebook"],
  [/twitter|tweet|(^|[^a-z])x([^a-z]|$)|social_x|x[\s_-]?(post|thread)/i, "x"],
];

export interface PlatformHints {
  platform?: string;
  formatName?: string;
  contentType?: string;
  formatId?: string;
}

/** An explicit platform wins; otherwise the format's id/name/type is pattern-matched. */
export function detectPlatform(hints: PlatformHints | null): string | null {
  if (!hints) return null;
  if (hints.platform && SOCIAL_PLATFORMS.includes(hints.platform)) return hints.platform;
  const haystack = [hints.platform, hints.formatName, hints.contentType, hints.formatId]
    .filter(Boolean)
    .join(" ");
  if (!haystack.trim()) return null;
  for (const [re, platform] of PLATFORM_PATTERNS) if (re.test(haystack)) return platform;
  return null;
}

/**
 * The first `max` distinct URLs in a blob of text. Trailing punctuation is stripped
 * because these come from prose ("see https://example.com/post.") and would otherwise
 * be fetched with the sentence's full stop attached.
 */
export function extractUrls(text: string, max = 4): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const match of (text || "").matchAll(/https?:\/\/[^\s)<>"'`]+/gi)) {
    const url = match[0].replace(/[.,;:!?)\]]+$/, "");
    if (!seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
    if (urls.length >= max) break;
  }
  return urls;
}
