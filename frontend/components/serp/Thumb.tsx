"use client";

import { useState, type ReactNode } from "react";
import { pictureUrl } from "@/lib/pictures/url";

/**
 * A result's picture: a video's thumbnail or a product's photo. It comes through this app, so the page
 * never contacts the site it's on. Without one, or when it won't load, `icon` shows in the same box.
 */
export function Thumb({ src, icon, fit = "cover", className }: { src: string | null | undefined; icon: ReactNode; fit?: "cover" | "contain"; /** The box's size. */ className: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const url = pictureUrl(src);
  const box = `shrink-0 overflow-hidden rounded-md border border-line ${className}`;
  if (!url || failed === url) {
    return (
      <span aria-hidden data-no-picture className={`flex items-center justify-center bg-raise text-ink3 [&_svg]:size-5 ${box}`}>
        {icon}
      </span>
    );
  }
  return (
    <span className={`block ${fit === "contain" ? "bg-white" : "bg-raise"} ${box}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- it comes through the app's own picture route */}
      <img src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed(url)} className={`h-full w-full ${fit === "contain" ? "object-contain" : "object-cover"}`} />
    </span>
  );
}
