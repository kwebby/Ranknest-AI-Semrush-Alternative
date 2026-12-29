"use client";

import { useEffect, useState } from "react";

/**
 * Countries + languages for the SEO tool location pickers.
 *
 * /api/locations returns a few thousand rows and never changes within a session, so
 * the payload is memoised in a module-level variable: the first mounted picker pays
 * the fetch, every later one reads the cache synchronously.
 */

export interface LocationEntry {
  name: string;
  code: string;
}

export interface LocationsData {
  countries: LocationEntry[];
  languages: LocationEntry[];
}

let cached: LocationsData | null = null;

export function useLocations(): LocationsData {
  const [data, setData] = useState<LocationsData | null>(cached);

  useEffect(() => {
    if (cached) return;
    fetch("/api/locations")
      .then((r) => r.json())
      .then((json: LocationsData & { error?: string }) => {
        if (json && !json.error && Array.isArray(json.countries)) {
          cached = json;
          setData(json);
        }
      })
      .catch(() => {});
  }, []);

  return data ?? { countries: [], languages: [] };
}
