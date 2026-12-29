/**
 * Where to get each API key. One place, for Settings, the first-run guide and System status.
 *
 * These are only the pages people open. The addresses the app itself calls are in each provider's own client
 * (lib/dataforseo/client.ts, for one).
 */

export const PROVIDER_LINKS = {
  dataforseo: "https://app.dataforseo.com/",
  openai: "https://platform.openai.com/api-keys",
  openrouter: "https://openrouter.ai/keys",
  google: "https://console.cloud.google.com/apis/credentials",
  /** YouTube Data API v3 — a plain API key, not the OAuth client above. */
  youtube: "https://console.cloud.google.com/apis/library/youtube.googleapis.com",
  /** X's developer console: the app's token, its credits, and a limit on what it can spend. */
  x: "https://console.x.com",
} as const;

export type ProviderLinkKey = keyof typeof PROVIDER_LINKS;
