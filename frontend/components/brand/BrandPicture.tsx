"use client";

import { useState, type ReactNode } from "react";
import { pictureUrl } from "@/lib/pictures/url";

/**
 * A picture from the user's own website: the brand's logo or homepage screenshot. It loads through
 * the app (pictureUrl), so the page never contacts the website. `fallback` shows when there's no
 * picture, and when it can't be loaded.
 */
export function BrandPicture({ src, alt, className, fallback }: { src: string | null | undefined; alt: string; className: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null);
  const url = pictureUrl(src);
  if (!url || failed === url) return <>{fallback}</>;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- through the app's own picture route, already the right size
    <img src={url} alt={alt} decoding="async" className={className} onError={() => setFailed(url)} />
  );
}

/** The brand's first letter, where its logo can't be shown. */
export function BrandLetter({ name, className = "" }: { name: string; className?: string }) {
  return (
    <span role="img" aria-label={`${name} (no logo)`} className={`flex shrink-0 items-center justify-center rounded-lg border border-line2 bg-raise font-semibold text-ink2 ${className}`}>
      <span aria-hidden>{(name.trim()[0] ?? "?").toUpperCase()}</span>
    </span>
  );
}
