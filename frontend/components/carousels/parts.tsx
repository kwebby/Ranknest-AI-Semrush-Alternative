"use client";

import { useEffect, useId, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { Check, Clock, ImageOff, Plus, X, type LucideIcon } from "lucide-react";
import { useModal } from "@/components/kb/useModal";
import { PageTools } from "@/components/v2/PageTools";
import { pictureUrl } from "@/lib/pictures/url";

/** The parts that Carousels, Thumb AI and the llms.txt generator share. */

export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
/** The dotted board behind pictures. */
export const DOTS = "bg-bg bg-[radial-gradient(var(--dots)_1px,transparent_1px)] bg-[size:20px_20px]";
/** The frame around a picture you can pick. */
export const frame = (on: boolean) => `border ${on ? "border-acc outline outline-acc" : "border-line2"}`;

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Nov 24, 2026", or nothing when there's no date. */
export function shortDate(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";
}

/* ── pictures ── */

/**
 * Where to load one of this tool's own pictures from (a slide, a thumbnail, a template, an upload), or
 * null. SAFETY: the address comes from saved data that AI chat can change, so it's never used as written.
 * Only saved picture files and pictures in the address itself come back. Use this for links, downloads
 * and exports too: any other address in the app could start a paid search, or a job.
 */
export const ownPicture = (address: string | null | undefined): string | null => pictureUrl(address, { untrusted: true });

/** A picture, or a plain stand-in when there's nothing safe to show or it doesn't load. */
export function Picture({
  src,
  alt = "",
  className = "",
  style,
  stand,
  eager = false,
}: {
  /** What ownPicture or pictureUrl returned, never a saved address. */
  src: string | null;
  alt?: string;
  className?: string;
  style?: CSSProperties;
  /** Shown instead of the picture. */
  stand?: ReactNode;
  eager?: boolean;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  if (!src || broken === src) {
    return (
      <>
        {stand ?? (
          <span role={alt ? "img" : undefined} aria-label={alt || undefined} className={`flex items-center justify-center bg-raise text-ink3 ${className}`} style={style}>
            <ImageOff aria-hidden className="size-4" />
          </span>
        )}
      </>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- saved files from the app's own routes
    <img src={src} alt={alt} loading={eager ? undefined : "lazy"} decoding="async" draggable={false} onError={() => setBroken(src)} className={className} style={style} />
  );
}

/* ── page furniture ── */

export interface ToolLink {
  href: string;
  label: string;
  icon: LucideIcon;
}

export const CAROUSEL_LINKS: readonly ToolLink[] = [
  { href: "/ai/carousels", label: "New", icon: Plus },
  { href: "/ai/carousels/recent", label: "Recent", icon: Clock },
];

/** Links to a tool's own pages, under its title. `current` is the address of the one on screen. */
export function ToolLinks({ label, links, current, children }: { label: string; links: readonly ToolLink[]; current?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <nav aria-label={label} className="-mx-1 flex min-w-0 gap-1 overflow-x-auto px-1 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {links.map(({ href, label: name, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            aria-current={href === current ? "page" : undefined}
            className={`flex shrink-0 items-center gap-1.5 rounded-md px-3 py-[7px] text-xs ${FOCUS} ${href === current ? "bg-line font-medium text-ink" : "text-ink2 hover:text-ink"}`}
          >
            <Icon aria-hidden className="size-3.5 shrink-0" />
            {name}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}

/** A titled box in a form. */
export function Panel({ title, note, action, flush = false, className = "", children }: { title: string; note?: ReactNode; action?: ReactNode; /** No padding around the content. */ flush?: boolean; className?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={`min-w-0 rounded-lg border border-line bg-panel text-xs ${className}`}>
      <div className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 pt-3.5 ${flush ? "pb-2" : ""}`}>
        <div className="min-w-0">
          <h2 id={id} className="text-xs font-semibold text-ink">
            {title}
          </h2>
          {note && <p className="mt-0.5 text-ink2">{note}</p>}
        </div>
        {action}
      </div>
      {flush ? children : <div className="flex flex-col gap-3 px-4 pt-3 pb-4">{children}</div>}
    </section>
  );
}

/** One message across the page: what happened, and what to do about it. */
export function Notice({ role = "status", onDismiss, actions, className = "", children }: { role?: "status" | "alert"; onDismiss?: () => void; actions?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <div role={role} className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line2 bg-raise px-3 py-2 text-xs text-ink ${className}`}>
      <div className="min-w-52 flex-1 [overflow-wrap:anywhere]">{children}</div>
      {(actions || onDismiss) && (
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          {onDismiss && (
            <button type="button" onClick={onDismiss} aria-label="Dismiss" title="Dismiss" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
              <X aria-hidden />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** A message in the middle of the page when there's nothing to show. */
export function Blank({ icon: Icon, title, role, children }: { icon?: LucideIcon; title?: string; role?: "status" | "alert"; children?: ReactNode }) {
  return (
    <div role={role} className="flex flex-col items-center gap-2.5 rounded-lg border border-line bg-panel px-5 py-9 text-center text-xs text-ink2">
      {Icon && <Icon aria-hidden className={`size-6 text-ink3 ${role === "status" ? "animate-spin motion-reduce:animate-none" : ""}`} />}
      {title && <h2 className="text-[13px] font-semibold text-ink [overflow-wrap:anywhere]">{title}</h2>}
      {children}
    </div>
  );
}

/** How far along something is. `value` is 0 to 100, or null when nobody knows yet. */
export function Meter({ value, label, live = false }: { value: number | null; label: string; /** It's moving now. */ live?: boolean }) {
  return (
    <span
      role={live ? "progressbar" : "img"}
      aria-label={label}
      {...(live ? { "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": value ?? undefined } : {})}
      className="block h-1.5 w-full overflow-hidden rounded-full bg-line"
    >
      <span className="block h-full rounded-r-full bg-acc transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${value ?? 8}%` }} />
    </span>
  );
}

/* ── the steps, and the bar along the bottom ── */

export function Steps({ steps, current, onStep }: { steps: readonly { label: string; open: boolean }[]; current: number; onStep: (index: number) => void }) {
  return (
    <div role="group" aria-label="Steps" className="flex flex-wrap gap-1.5">
      {steps.map((s, i) => (
        <button
          key={s.label}
          type="button"
          aria-pressed={i === current}
          aria-current={i === current ? "step" : undefined}
          disabled={!s.open}
          onClick={() => onStep(i)}
          className={`rn-chip ${FOCUS}`}
        >
          {i < current ? <Check aria-label="Done:" role="img" /> : <span className="font-semibold tabular-nums">{i + 1}</span>}
          {s.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A page's own bar along the bottom, instead of the floating toolbar. It raises the small corner buttons
 * so they're always above it, however tall it gets in a small window. With a details panel beside or
 * below the page (`panel`), the corner is the panel's, and the buttons go back to the bottom.
 */
export function StepBar({ panel = false, children }: { panel?: boolean; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  // One row of 32 px controls: the design's 74 px.
  const [height, setHeight] = useState(50);
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const sizes = new ResizeObserver(() => setHeight(Math.ceil(el.getBoundingClientRect().height)));
    sizes.observe(el);
    return () => sizes.disconnect();
  }, []);
  return (
    <>
      <PageTools bar={false} corner={panel ? undefined : height + 24} />
      <div ref={bar} data-step-bar className="mx-4 mb-3.5 flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs">
        {children}
      </div>
    </>
  );
}

/* ── the details panel ── */

export function DetailSection({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 border-b border-line px-4 pt-3 pb-4 text-xs last:border-b-0">
      {title && <h2 className="font-semibold text-ink">{title}</h2>}
      {children}
    </section>
  );
}

/** The panel's first lines: what kind of thing it is, and its name. */
export function DetailHead({ kind, name, onClose }: { kind: ReactNode; name: ReactNode; onClose?: () => void }) {
  return (
    <DetailSection>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] leading-4 text-ink2">{kind}</p>
          <p className="text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">{name}</p>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close this panel" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm -mr-2">
            <X aria-hidden />
          </button>
        )}
      </div>
    </DetailSection>
  );
}

/** Labels and values, one row each. Empty values are left out. */
export function DetailRows({ rows }: { rows: [label: string, value: ReactNode][] }) {
  return (
    <dl className="flex flex-col gap-2">
      {rows
        .filter(([, value]) => value !== "" && value !== null && value !== undefined)
        .map(([label, value]) => (
          <div key={label} className="flex justify-between gap-2.5 rounded-[5px] bg-raise px-2 py-1.5">
            <dt className="shrink-0 text-ink2">{label}</dt>
            <dd className="min-w-0 text-right text-ink tabular-nums [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

/** A link to where something is put right: the connected sites, or the API keys. */
export function FixLink({ fix }: { fix: "sites" | "keys" }) {
  return (
    <Link href={fix === "sites" ? "/properties" : "/settings/keys"} className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`}>
      {fix === "sites" ? "Properties" : "API keys & models"}
    </Link>
  );
}

/* ── dialogs ── */

/**
 * The layer for this section's dialogs. It's above the floating buttons (z-95), which could otherwise
 * open the mini chat on top of one, and below ConfirmDialog (z-98).
 */
export const DIALOG_LAYER = "z-[96]";

/**
 * A dialog. The focus stays inside, Escape closes it (leave out `onClose` when it can't be closed), and
 * the focus then goes back to where it was. Draw it next to the page's Frame, not inside it.
 */
export function Dialog({
  title,
  note,
  onClose,
  footer,
  wide = false,
  children,
}: {
  title: ReactNode;
  note?: ReactNode;
  onClose?: () => void;
  footer?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useModal(box, { onClose });
  return (
    <div className={`rn-scrim ${DIALOG_LAYER} flex items-center justify-center p-4`} role="presentation">
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        className={`rn-dialog flex max-h-full w-full flex-col overflow-hidden text-xs focus:outline-none ${wide ? "max-w-[1000px]" : "max-w-[560px]"}`}
      >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-2.5">
          <div className="min-w-0">
            <h2 id={id} className="text-[13px] leading-5 font-semibold text-ink">
              {title}
            </h2>
            {note && <p className="text-[11px] leading-4 text-ink2">{note}</p>}
          </div>
          {onClose && (
            <button type="button" onClick={onClose} aria-label="Close" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
              <X aria-hidden />
            </button>
          )}
        </header>
        {children}
        {footer && <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line px-4 py-3">{footer}</footer>}
      </div>
    </div>
  );
}

/* ── small controls ── */

/** An on/off choice with its label beside it. */
export function Tick({ children, className = "", ...input }: ComponentProps<"input"> & { children: ReactNode }) {
  return (
    <label className={`flex cursor-pointer items-start gap-2 text-xs text-ink ${className}`}>
      <input {...input} type="checkbox" className={`mt-px size-3.5 shrink-0 cursor-pointer accent-acc ${FOCUS}`} />
      <span className="min-w-0">{children}</span>
    </label>
  );
}

/** A colour you can pick. The tick is drawn on its own plate, so it shows on any colour. */
export function Swatch({ hex, on, size = 28, onClick }: { hex: string; on: boolean; size?: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={hex}
      aria-label={`Colour ${hex}`}
      aria-pressed={on}
      style={{ backgroundColor: hex, width: size, height: size }}
      className={`relative shrink-0 cursor-pointer rounded-md border ${FOCUS} ${on ? "border-acc outline outline-acc" : "border-line2"}`}
    >
      {on && (
        <span aria-hidden className="absolute inset-0 m-auto flex size-3.5 items-center justify-center rounded-full bg-panel text-acc-ink">
          <Check className="size-2.5" strokeWidth={3} />
        </span>
      )}
    </button>
  );
}
