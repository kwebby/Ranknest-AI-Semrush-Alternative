/**
 * The brand → logo registry used everywhere a third-party mark is shown (SERP engine
 * chips, AI assistant tabs, social cards, referral rows).
 *
 * SVGs live in public/brand-icons/ and are served build-time, so `file` is a plain
 * path. `copilot` has no SVG and falls back to a tinted lucide Bot instead.
 */

export interface BrandIconDef {
  file?: string;
  lucide?: string;
  color?: string;
  label: string;
}

export const BRAND_ICONS = {
  chatgpt: { file: "chatgpt.svg", label: "ChatGPT" },
  claude: { file: "claude.svg", label: "Claude" },
  perplexity: { file: "perplexity.svg", label: "Perplexity" },
  gemini: { file: "gemini.svg", label: "Gemini" },
  copilot: { lucide: "Bot", color: "#0078D4", label: "Copilot" },
  deepseek: { file: "deepseek.svg", label: "DeepSeek" },
  grok: { file: "x.svg", label: "Grok" },
  metaai: { file: "metaai.svg", label: "Meta AI" },
  mistral: { file: "mistral.svg", label: "Mistral" },
  googleai: { file: "google.svg", label: "Google AI" },
  facebook: { file: "facebook.svg", label: "Facebook" },
  x: { file: "x.svg", label: "X" },
  linkedin: { file: "linkedin.svg", label: "LinkedIn" },
  instagram: { file: "instagram.svg", label: "Instagram" },
  reddit: { file: "reddit.svg", label: "Reddit" },
  pinterest: { file: "pinterest.svg", label: "Pinterest" },
  youtube: { file: "youtube.svg", label: "YouTube" },
  tiktok: { file: "tiktok.svg", label: "TikTok" },
  whatsapp: { file: "whatsapp.svg", label: "WhatsApp" },
  telegram: { file: "telegram.svg", label: "Telegram" },
  quora: { file: "quora.svg", label: "Quora" },
  discord: { file: "discord.svg", label: "Discord" },
  medium: { file: "medium.svg", label: "Medium" },
  google: { file: "google.svg", label: "Google" },
  bing: { file: "bing.svg", label: "Bing" },
  amazon: { file: "amazon.svg", label: "Amazon" },
  yahoo: { file: "yahoo.svg", label: "Yahoo" },
  baidu: { file: "baidu.svg", label: "Baidu" },
} satisfies Record<string, BrandIconDef>;

export type BrandKey = keyof typeof BRAND_ICONS;

export const AI_BRANDS: BrandKey[] = [
  "chatgpt",
  "claude",
  "perplexity",
  "gemini",
  "copilot",
  "deepseek",
  "grok",
  "metaai",
  "mistral",
  "googleai",
];

export const SOCIAL_BRANDS: BrandKey[] = [
  "facebook",
  "x",
  "linkedin",
  "instagram",
  "reddit",
  "pinterest",
  "youtube",
  "tiktok",
  "whatsapp",
  "telegram",
  "quora",
  "discord",
  "medium",
];

/** Best-effort brand match for a free-form label, hostname or referrer URL. */
export function detectBrand(value: string): BrandKey | null {
  const v = value.toLowerCase();
  // Short names must match a whole host: "t.co" is also inside reddit.com, pinterest.com and microsoft.com,
  // and "t.me" is inside about.me.
  const rules: [RegExp, BrandKey][] = [
    [/chatgpt|openai/, "chatgpt"],
    [/perplexity/, "perplexity"],
    [/gemini|bard/, "gemini"],
    [/claude|anthropic/, "claude"],
    [/copilot/, "copilot"],
    [/deepseek/, "deepseek"],
    [/grok/, "grok"],
    [/meta\.ai/, "metaai"],
    [/mistral/, "mistral"],
    [/facebook|fb\.com|\bfb\b|lm\.facebook|l\.facebook/, "facebook"],
    [/instagram|l\.instagram/, "instagram"],
    [/linkedin|lnkd\.in/, "linkedin"],
    [/(^|[./])(x\.com|t\.co)($|[/:])|twitter/, "x"],
    [/reddit/, "reddit"],
    [/pinterest|pin\.it/, "pinterest"],
    [/youtube|youtu\.be/, "youtube"],
    [/tiktok/, "tiktok"],
    [/whatsapp|whatsapp\.com|wa\.me/, "whatsapp"],
    [/telegram|(^|[./])t\.me($|[/:])/, "telegram"],
    [/quora/, "quora"],
    [/discord/, "discord"],
    [/medium\.com/, "medium"],
  ];
  for (const [re, key] of rules) if (re.test(v)) return key;
  return null;
}
