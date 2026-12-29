/**
 * The country + language options every keyword/SERP tool uses: what GET /api/locations serves the
 * pages' pickers, and what AI chat's research tools check a `location` / `language` against, so a
 * chat lookup can only run where the page could.
 *
 * DataForSEO's locations_and_languages list is ~100k rows and never changes between
 * releases, so it's fetched once, cached in-process AND written to .data/locations.json
 * so a restart doesn't re-download it. Without DataForSEO credentials (demo mode) a
 * small built-in list keeps the dropdowns usable.
 *
 * Only `location_type === "Country"` is kept — DataForSEO also returns regions and
 * cities, which would make the picker unusable.
 *
 * Shared by the locations route and the chat tools. Server-only.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dataforseoConfigured, dataforseoGet } from "@/lib/dataforseo/client";

/**
 * Cache path must NOT be cwd-relative: cwd is the folder the app's code is in, which need not
 * be writable and is replaced by an update.
 */
const cacheFile = () => path.join(process.env.SEOFY_DATA_DIR || os.tmpdir(), ".data", "locations.json");

export type LocationOption = { name: string; code: string };
export type Locations = { countries: LocationOption[]; languages: LocationOption[] };

/** Demo-mode fallback — countries use their own name as the code (no location_code). */
export const FALLBACK_LOCATIONS: Locations = {
  countries: [
    "United States",
    "United Kingdom",
    "Canada",
    "Australia",
    "India",
    "Germany",
    "France",
    "Spain",
    "Brazil",
    "China",
    "Japan",
  ].map((name) => ({ name, code: name })),
  languages: (
    [
      ["English", "en"],
      ["Spanish", "es"],
      ["German", "de"],
      ["French", "fr"],
      ["Portuguese", "pt"],
      ["Hindi", "hi"],
      ["Chinese", "zh"],
      ["Japanese", "ja"],
    ] as const
  ).map(([name, code]) => ({ name, code })),
};

let cached: Locations | null = null;

export async function loadLocations(): Promise<Locations> {
  if (cached) return cached;

  try {
    cached = JSON.parse(await fs.promises.readFile(cacheFile(), "utf8")) as Locations;
    if (cached.countries.length) return cached;
  } catch {
    // no cache on disk yet
  }

  if (!(await dataforseoConfigured())) return FALLBACK_LOCATIONS;

  try {
    const [locations, languages] = await Promise.all([
      dataforseoGet<{ location_type: string; location_name: string; location_code: number }>(
        "/dataforseo_labs/locations_and_languages",
      ),
      dataforseoGet<{ language_name: string; language_code: string }>("/keywords_data/google_ads/languages"),
    ]);

    const countries = locations
      .filter((row) => row.location_type === "Country")
      .map((row) => ({ name: row.location_name, code: String(row.location_code) }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const languageOptions = languages
      .map((row) => ({ name: row.language_name, code: row.language_code }))
      .sort((a, b) => a.name.localeCompare(b.name));

    cached = {
      countries: countries.length ? countries : FALLBACK_LOCATIONS.countries,
      languages: languageOptions.length ? languageOptions : FALLBACK_LOCATIONS.languages,
    };

    await fs.promises.mkdir(path.dirname(cacheFile()), { recursive: true }).catch(() => {});
    await fs.promises.writeFile(cacheFile(), JSON.stringify(cached)).catch(() => {});
    return cached;
  } catch {
    return FALLBACK_LOCATIONS;
  }
}
