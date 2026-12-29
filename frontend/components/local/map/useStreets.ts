"use client";

import { useEffect, useState } from "react";
import type { StreetLayer } from "@/lib/local/streets";

/** Round box sizes, so the street layer is fetched (and cached) once for nearby radii. */
const STEPS = [1, 2, 3, 5, 8, 12, 20, 30];

/** The street layer around a point, `km` each way (rounded up to a step). Null while it loads. */
export function useStreets(lat: number | null, lng: number | null, km: number): StreetLayer | null {
  const step = STEPS.find((s) => s >= km) ?? STEPS[STEPS.length - 1];
  const [layer, setLayer] = useState<{ key: string; layer: StreetLayer } | null>(null);
  const key = lat === null || lng === null ? "" : `${lat.toFixed(4)},${lng.toFixed(4)},${step}`;
  useEffect(() => {
    if (!key) return;
    let live = true;
    const [la, ln] = key.split(",");
    fetch(`/api/local/streets?lat=${la}&lng=${ln}&km=${step}`)
      .then((r) => (r.ok ? (r.json() as Promise<StreetLayer>) : null))
      .then((l) => {
        if (live && l) setLayer({ key, layer: l });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [key, step]);
  return layer && layer.key === key ? layer.layer : null;
}
