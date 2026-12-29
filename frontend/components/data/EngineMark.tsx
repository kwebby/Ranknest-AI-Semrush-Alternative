import { Combine } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { ENGINE_COLOR, ENGINE_LABEL, type Engine } from "@/lib/search/engine";

/**
 * How an engine is named anywhere in the app: its official logo and its name, never colour
 * alone. Google's colour is var(--s1) and Bing's var(--s2); the colour is only ever on a
 * chart mark or the split bar, and the words beside it say the same thing.
 *
 *   <EngineMark engine="bing" />                       [logo] Bing
 *   <EngineSplit google={18420} bing={1940} />          [logo] Google 18,420 · [logo] Bing 1,940, and a thin bar
 */

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

export function EngineMark({
  engine,
  size = 14,
  showName = true,
  className = "",
}: {
  engine: Engine;
  size?: number;
  /** false: the logo alone, still named for screen readers. */
  showName?: boolean;
  className?: string;
}) {
  const name = engine === "both" ? "Google and Bing" : ENGINE_LABEL[engine];
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 ${className}`} title={showName ? undefined : name}>
      {engine === "both" ? (
        <span aria-hidden className="inline-flex shrink-0 items-center">
          <BrandIcon name="google" size={size} showTitle={false} />
          <span className="-ml-1">
            <BrandIcon name="bing" size={size} showTitle={false} />
          </span>
        </span>
      ) : (
        <span aria-hidden className="inline-flex shrink-0">
          <BrandIcon name={engine} size={size} showTitle={false} />
        </span>
      )}
      {showName ? <span className="truncate">{engine === "both" ? "Both" : name}</span> : <span className="sr-only">{name}</span>}
    </span>
  );
}

/** A merged number's own mark: the combine sign and "Both", in ink. */
export function BothMark({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 ${className}`}>
      <Combine aria-hidden className="size-3.5 shrink-0 text-ink2" />
      <span>Both</span>
    </span>
  );
}

/**
 * One merged number's two parts: "Google 18,420 · Bing 1,940", with a thin bar below split in the
 * two engines' colours. A part that is null shows as "—" (that engine has nothing for it, or isn't
 * connected). The bar is left out when neither part is above 0, or with `bar={false}`.
 */
export function EngineSplit({
  google,
  bing,
  format = fmt,
  bar = true,
  label,
  className = "",
}: {
  google: number | null;
  bing: number | null;
  format?: (n: number) => string;
  bar?: boolean;
  /** What the numbers are, for screen readers ("Clicks"). */
  label?: string;
  className?: string;
}) {
  const g = google ?? 0;
  const b = bing ?? 0;
  const sum = g + b;
  const share = sum > 0 ? Math.round((g / sum) * 1000) / 10 : null;
  const words = `${label ? `${label}: ` : ""}Google ${google === null ? "none" : format(google)}, Bing ${bing === null ? "none" : format(bing)}`;
  return (
    <span className={`inline-flex min-w-0 flex-col gap-1 ${className}`}>
      <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-ink2 tabular-nums">
        <span className="sr-only">{words}</span>
        <span aria-hidden className="inline-flex items-center gap-1">
          <BrandIcon name="google" size={12} showTitle={false} />
          <span>Google</span>
          <span className="text-ink">{google === null ? "—" : format(google)}</span>
        </span>
        <span aria-hidden className="text-ink3">·</span>
        <span aria-hidden className="inline-flex items-center gap-1">
          <BrandIcon name="bing" size={12} showTitle={false} />
          <span>Bing</span>
          <span className="text-ink">{bing === null ? "—" : format(bing)}</span>
        </span>
      </span>
      {bar && share !== null && (
        <span
          role="img"
          aria-label={`Google ${share}%, Bing ${Math.round((100 - share) * 10) / 10}%`}
          className="flex h-1 w-full min-w-16 overflow-hidden rounded-full bg-sunk"
        >
          {g > 0 && <span className="h-full" style={{ width: `${share}%`, background: ENGINE_COLOR.google }} />}
          {b > 0 && <span className="h-full" style={{ width: `${100 - share}%`, background: ENGINE_COLOR.bing }} />}
        </span>
      )}
    </span>
  );
}
