"use client";

import { useState, useSyncExternalStore, type ReactNode } from "react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { BRAND_ICONS } from "@/lib/brand-icons";
import { withKey } from "@/lib/pictures/key";
import { siteHost, siteLetter, siteLogo, siteTone, splitSites } from "@/lib/site-icons/host";

/**
 * A website's own icon: its official logo when the app has one, otherwise the icon from that website
 * (fetched once, by this app, with no icon service), otherwise its first letter. Shows nothing when
 * `site` isn't a public website, so any text can be passed in.
 *
 * `untrusted`: REQUIRED wherever an AI that can read the user's data wrote the address or the text
 * around it: AI chat, the mini chat, Brain answers, AI Flow, AI analyses and every Markdown answer. The
 * app then shows only an icon it already has, and never contacts a site because an AI named it: a hidden
 * instruction on a page could otherwise send private text out inside a made-up host name. If unsure, set it.
 * (Sites in Google results, backlinks, Analytics, or cited by an engine that sees only the prompt are fine without it.)
 */
export function SiteIcon({ site, size = 16, untrusted = false, className = "" }: { site: string | null | undefined; size?: number; untrusted?: boolean; className?: string }) {
  const host = siteHost(site);
  return host ? <HostIcon key={`${host} ${untrusted}`} host={host} size={size} untrusted={untrusted} className={className} /> : null;
}

const never = () => () => undefined;
/** False on the server and in the first render, so the two match. Then true. */
const usePageRunning = () => useSyncExternalStore(never, () => true, () => false);

function HostIcon({ host, size, untrusted, className }: { host: string; size: number; untrusted: boolean; className: string }) {
  const [shown, setShown] = useState(false);
  const src = usePageRunning() ? withKey(`/api/site-icon?d=${encodeURIComponent(host)}${untrusted ? "&cached=1" : ""}`) : null;
  const logo = siteLogo(host);
  if (logo && logo in BRAND_ICONS) {
    return <span aria-hidden className={`inline-flex shrink-0 align-[-0.2em] ${className}`}><BrandIcon name={logo} size={size} showTitle={false} /></span>;
  }
  return (
    <span
      aria-hidden
      // Which icons it may show, for tests: "saved" never contacts a site, "any" may fetch the icon.
      data-site-icon={untrusted ? "saved" : "any"}
      className={`relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden align-[-0.2em] font-semibold text-white ${shown ? "bg-white ring-1 ring-black/10" : ""} ${className}`}
      style={{ width: size, height: size, borderRadius: Math.max(3, Math.round(size / 4.5)), fontSize: Math.round(size * 0.58), lineHeight: 1, backgroundColor: shown ? undefined : siteTone(host) }}
    >
      {!shown && siteLetter(host)}
      {/* eslint-disable-next-line @next/next/no-img-element -- a small file from the app's own route, already the right size */}
      {src && <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        // The route sends a one-pixel image when there's no icon, so the letter stays.
        onLoad={(e) => setShown(e.currentTarget.naturalWidth > 1)}
        onError={() => setShown(false)}
        className={`absolute inset-0 m-auto object-contain ${shown ? "" : "opacity-0"}`}
        style={{ width: Math.round(size * 0.82), height: Math.round(size * 0.82) }}
      />}
    </span>
  );
}

/** A website's icon and its name on one line. Long names are cut with "…" unless `wrap` is set, and the full one shows on hover. */
export function Site({ site, children, size = 16, untrusted, wrap = false, className = "" }: { site: string; children?: ReactNode; size?: number; untrusted?: boolean; wrap?: boolean; className?: string }) {
  return (
    <span className={`inline-flex min-w-0 max-w-full items-center gap-1.5 ${className}`} title={site}>
      <SiteIcon site={site} size={size} untrusted={untrusted} />
      <span className={wrap ? "min-w-0 [overflow-wrap:anywhere]" : "min-w-0 truncate"}>{children ?? site}</span>
    </span>
  );
}

/**
 * Text that flows in a sentence, with its website's icon. The icon sits in the text's own padding, so a
 * line can never end between the two. (An icon beside the text can, and in Chrome a word joiner
 * between them doesn't stop it.) Without a website, it's just the text.
 */
export function IconText({ site, children, size = 14, untrusted, wrap = true }: { site: string | null | undefined; children: ReactNode; size?: number; untrusted?: boolean; wrap?: boolean }) {
  if (!siteHost(site)) return <>{children}</>;
  return (
    <span className={`relative ${wrap ? "[overflow-wrap:anywhere]" : ""}`} style={{ paddingLeft: size + 4 }}>
      {/* 0.6em is the middle of a line of Inter, at any text size. */}
      <span aria-hidden className="absolute top-[0.6em] left-0 flex -translate-y-1/2">
        <SiteIcon site={site} size={size} untrusted={untrusted} />
      </span>
      {children}
    </span>
  );
}

/** A sentence with an icon before every website it mentions. For text an AI wrote, pass `untrusted`. */
export function SiteText({ children, untrusted, size = 14 }: { children: string; untrusted?: boolean; size?: number }) {
  return (
    <>
      {splitSites(children).map((part, i) =>
        part.host ? (
          <IconText key={i} site={part.host} size={size} untrusted={untrusted}>
            {part.text}
          </IconText>
        ) : (
          part.text
        ),
      )}
    </>
  );
}
