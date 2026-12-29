/** Working out which website a piece of text means, and which letter stands in for its icon. Safe in the browser and on the server. */

/** Websites whose official logo the app already has: no need to fetch one. The names are BrandIcon's. */
const LOGOS: Record<string, string> = {
  "google.com": "google", "youtube.com": "youtube", "youtu.be": "youtube", "x.com": "x", "twitter.com": "x", "t.co": "x",
  "instagram.com": "instagram", "facebook.com": "facebook", "linkedin.com": "linkedin", "pinterest.com": "pinterest", "reddit.com": "reddit",
  "tiktok.com": "tiktok", "threads.net": "threads", "bsky.app": "bluesky", "quora.com": "quora", "medium.com": "medium",
  "openai.com": "chatgpt", "chatgpt.com": "chatgpt", "claude.ai": "claude", "anthropic.com": "claude", "gemini.google.com": "gemini", "perplexity.ai": "perplexity",
};

/** File endings. Written without "https://", a name that ends in one is a file, though some (.zip, .md) are web endings too. */
const FILE = /\.(?:svgz?|png|jpe?g|jfif|gif|webp|avif|ico|bmp|tiff?|heic|css|scss|less|m?jsx?|cjs|tsx?|json[l5]?|xml|rss|atom|x?html?|php\d?|aspx?|jsp|pdf|txt|csv|tsv|xlsx?|docx?|pptx?|odt|rtf|md|mdx|ya?ml|toml|ini|log|sql|map|wasm|woff2?|ttf|otf|eot|zip|gz|tgz|rar|7z|tar|dmg|exe|pkg|mp[34]|m4[av]|mov|webm|avi|wav|ogg|flac)$/i;

/**
 * The host a site, URL or Search Console property names ("https://www.example.com/a" → "example.com"),
 * or null when the text isn't a public website: an ordinary word, a path ("/api.example.com/x"), a file
 * name ("logo.svg"), an IP address or a local name. With "https://" in front, it's always an address.
 */
export function siteHost(site: string | null | undefined): string | null {
  const raw = (site ?? "").trim().replace(/^sc-domain:/i, "");
  if (!raw || raw.length > 2048 || /\s/.test(raw) || raw.includes("@")) return null;
  const full = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(raw);
  // A path on some site, or a relative one. Never read its first part as a website.
  if (!full && /^[/\\.?#]/.test(raw)) return null;
  if (!full && FILE.test(raw.split(/[/?#]/)[0].replace(/:\d+$/, ""))) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw.replace(/^\/\//, "")}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  if (host.length > 253 || !/^(?=.{4,})([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(host)) return null;
  if (/\.(localhost|local|internal|lan|home\.arpa|intranet|corp)$/.test(host)) return null;
  return host;
}

/** The app's own logo for a host, matching the whole host or a subdomain of it (never "t.co" inside "reddit.com"). */
export function siteLogo(host: string): string | null {
  let best = "";
  for (const domain of Object.keys(LOGOS)) if ((host === domain || host.endsWith(`.${domain}`)) && domain.length > best.length) best = domain;
  // Google's other sites (docs, news, a blog …) have icons of their own.
  if (best === "google.com" && host !== "google.com") return null;
  return best ? LOGOS[best] : null;
}

export const siteLetter = (host: string): string => (host.match(/[a-z0-9]/i)?.[0] ?? "?").toUpperCase();

/** One of six letter colours, always the same for a host. All have at least 4.5:1 contrast with white. */
const TONES = ["#0f7a43", "#2a6fcb", "#7a4bb5", "#a8407a", "#b4501f", "#0c7489"];
export function siteTone(host: string): string {
  let h = 0;
  for (let i = 0; i < host.length; i += 1) h = (h * 31 + host.charCodeAt(i)) >>> 0;
  return TONES[h % TONES.length];
}

// Common endings only: "Node.js", "report.pdf" and "e.g." are not websites.
const ENDINGS = "com|org|net|io|co|ai|app|dev|shop|store|blog|info|biz|edu|gov|uk|us|in|de|fr|es|it|nl|ca|au|jp|br|eu|me|tv|xyz|site|online|tech|news|example";
const IN_TEXT = new RegExp(`https?://[^\\s<>"'\`)\\]]+|(?<![\\w@/\\\\.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:${ENDINGS})(?:/[^\\s<>"'\`)\\]]*)?(?![\\w@-])`, "gi");

/** Splits text into plain parts and website parts, in order. Punctuation after an address stays in the text. */
export function splitSites(text: string): { text: string; host: string | null }[] {
  const out: { text: string; host: string | null }[] = [];
  let from = 0;
  for (const m of text.matchAll(IN_TEXT)) {
    const found = m[0].replace(/[.,;:!?…]+$/, ""), host = siteHost(found);
    if (!host) continue;
    if (m.index > from) out.push({ text: text.slice(from, m.index), host: null });
    out.push({ text: found, host });
    from = m.index + found.length;
  }
  if (from < text.length) out.push({ text: text.slice(from), host: null });
  return out;
}
