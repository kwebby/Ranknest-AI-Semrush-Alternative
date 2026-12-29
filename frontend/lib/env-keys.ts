/**
 * The provider keys Settings → API keys & models saves, and which of them are set.
 *
 * One list for the two readers that must agree: the Settings env route (GET answers the form with
 * this `present` map, POST writes the fields to .env.local) and AI chat's app_status, which tells
 * the user "set" or "not set" for each. Only booleans ever leave here — never a value, so a key
 * can't end up in chat history, the Brain or a backup by way of a status answer.
 *
 * Server-only.
 */

import { readEnvFile } from "@/lib/env-file";

/** Settings form field → env var written to .env.local. */
const FIRST_KEYS = {
  gscClientId: "GOOGLE_CLIENT_ID",
  gscClientSecret: "GOOGLE_CLIENT_SECRET",
  dataforseoLogin: "DATAFORSEO_USERNAME",
  dataforseoPassword: "DATAFORSEO_PASSWORD",
  openrouter: "OPENROUTER_API_KEY",
  openai: "OPENAI_API_KEY",
  googleApiKey: "GOOGLE_API_KEY",
} as const;

/**
 * Keys added later (Bing Webmaster Tools' API key; the Google Maps Platform key for the Local maps' tiles,
 * lib/local/tiles; the X API token for live X data, lib/x/providers/x-api). Readers written before them may
 * not list them. None is in backups unless lib/backup lists it.
 */
const LATER_KEYS = {
  bingWebmaster: "BING_WEBMASTER_API_KEY",
  googleMaps: "GOOGLE_MAPS_API_KEY",
  xApi: "X_BEARER_TOKEN",
} as const;

export const SECRET_KEYS = { ...FIRST_KEYS, ...LATER_KEYS } as const;

export type SecretEnvName = (typeof SECRET_KEYS)[keyof typeof SECRET_KEYS];
type FirstEnvName = (typeof FIRST_KEYS)[keyof typeof FIRST_KEYS];

export const SECRET_ENV_NAMES: SecretEnvName[] = Object.values(SECRET_KEYS);

/**
 * Which keys exist (the environment wins over the user's file, as envValue reads them). Never their
 * values. Every key is in the answer; the later ones are optional in its type, so code (and tests)
 * that lists the first ones still fits.
 */
export async function presentKeys(): Promise<Record<FirstEnvName, boolean> & Partial<Record<SecretEnvName, boolean>>> {
  const file = await readEnvFile();
  const present = {} as Record<SecretEnvName, boolean>;
  for (const name of SECRET_ENV_NAMES) present[name] = !!(process.env[name] || file[name]);
  return present;
}
