"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Combine } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Segmented, type SegmentedOption } from "@/components/v2/Segmented";
import { DEFAULT_ENGINE, ENGINE_LABEL, ENGINE_PARAM, ENGINE_STORAGE_KEY, ENGINES, isEngine, parseEngine, type Engine } from "@/lib/search/engine";

/**
 * The Google / Bing / Both switch on Performance and every search report. Each choice
 * shows the engine's official logo and its name; "Both" merges the two (lib/search/merge).
 *
 *   const [engine, setEngine] = useEngine();
 *   <EngineToggle value={engine} onChange={setEngine} />
 *
 * `disabled` greys out choices that can't be shown yet (Bing before its key is saved), with a title
 * that says why.
 */

/** Segmented takes an icon component: these draw the engines' logos at its 16 px. */
function GoogleLogo({ className }: { className?: string }) {
  return (
    <span aria-hidden className={`inline-flex ${className ?? ""}`}>
      <BrandIcon name="google" size={16} showTitle={false} />
    </span>
  );
}
function BingLogo({ className }: { className?: string }) {
  return (
    <span aria-hidden className={`inline-flex ${className ?? ""}`}>
      <BrandIcon name="bing" size={16} showTitle={false} />
    </span>
  );
}

const ICONS = { google: GoogleLogo, bing: BingLogo, both: Combine } as const;
const TITLES: Record<Engine, string> = {
  google: "Google Search Console",
  bing: "Bing Webmaster Tools",
  both: "Google and Bing added together",
};

/** The three choices, for a page that builds its own control (PageTools views, a menu). */
export const ENGINE_OPTIONS: readonly SegmentedOption<Engine>[] = ENGINES.map((value) => ({
  value,
  label: ENGINE_LABEL[value],
  icon: ICONS[value],
  title: TITLES[value],
}));

export function EngineToggle({
  value,
  onChange,
  size = "md",
  disabled,
  className,
}: {
  value: Engine;
  onChange: (engine: Engine) => void;
  size?: "sm" | "md" | "lg";
  /** Choices that can't be picked now, and why (shown on hover). */
  disabled?: Partial<Record<Engine, string>>;
  className?: string;
}) {
  const options = ENGINE_OPTIONS.map((o) => {
    const why = disabled?.[o.value];
    return why ? { ...o, disabled: true, title: why } : o;
  });
  return <Segmented label="Search engine" options={options} value={value} onChange={onChange} size={size} className={className} />;
}

/** Tells every useEngine on the page that another one changed the engine. */
const ENGINE_EVENT = "rn:engine";

/** The engine to show: the address's ?engine= wins, then the one remembered, then `fallback`. */
export function pickEngine(param: string | null | undefined, stored: string | null | undefined, fallback: Engine = DEFAULT_ENGINE): Engine {
  const fromParam = typeof param === "string" ? param.trim().toLowerCase() : "";
  if (isEngine(fromParam)) return fromParam;
  return parseEngine(stored, fallback);
}

function readStored(): string | null {
  try {
    return window.localStorage.getItem(ENGINE_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * The page's engine: `?engine=` in the address, else the one picked last (localStorage `rn.engine`),
 * else Google. Setting it writes both, so the tab reopens on it and the next page starts with it.
 * Google, the usual one, leaves the address without the parameter.
 */
export function useEngine(fallback: Engine = DEFAULT_ENGINE): [Engine, (next: Engine) => void] {
  // Null outside the app router (a test, a page that isn't in it): then only the remembered one counts.
  const params = useSearchParams() as ReturnType<typeof useSearchParams> | null;
  const param = params?.get(ENGINE_PARAM) ?? null;
  const [stored, setStored] = useState<string | null>(null);

  // Read after the first render, so the server's HTML and the first client render agree.
  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(() => {
      if (alive) setStored(readStored());
    });
    const changed = () => setStored(readStored());
    const onStorage = (e: StorageEvent) => {
      if (e.key === ENGINE_STORAGE_KEY) changed();
    };
    window.addEventListener(ENGINE_EVENT, changed);
    window.addEventListener("storage", onStorage);
    return () => {
      alive = false;
      window.removeEventListener(ENGINE_EVENT, changed);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const set = useCallback((next: Engine) => {
    try {
      window.localStorage.setItem(ENGINE_STORAGE_KEY, next);
    } catch {
      /* storage off: the address still carries it */
    }
    try {
      const url = new URL(window.location.href);
      if (next === DEFAULT_ENGINE) url.searchParams.delete(ENGINE_PARAM);
      else url.searchParams.set(ENGINE_PARAM, next);
      // Next keeps useSearchParams in step with replaceState, without loading the page again.
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    } catch {
      /* no address to keep it in */
    }
    setStored(next);
    window.dispatchEvent(new Event(ENGINE_EVENT));
  }, []);

  return [pickEngine(param, stored, fallback), set];
}
