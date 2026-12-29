"use client";

/**
 * Every picture X Master shows. The page never loads one from another site, and shows a stand-in
 * when there's nothing to show.
 *
 * - An account's photo comes from X itself, so it's loaded through the app (pictureUrl).
 * - A picture on a draft, in Media or in a chat may have been made or chosen by an AI that can read
 *   the user's data. So only the app's own saved files are shown (`untrusted`): an address on the
 *   web could carry private text out.
 */

import { useState, type CSSProperties, type ReactEventHandler } from "react";
import { ImageOff } from "lucide-react";
import { XLogo } from "@/components/icons/XLogo";
import { savedPicture } from "@/lib/pictures/saved";
import { pictureUrl } from "@/lib/pictures/url";
import { initials } from "./logic";

/** An X account's photo. Without one yet, the X logo. When it can't be shown, the account's letters. */
export function XAvatar({ src, name, size = 36, className = "" }: { src: string | null | undefined; name: string; size?: number; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const url = pictureUrl(src);
  if (url && url !== failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- through the app's own route, already small
      <img
        src={url}
        alt=""
        width={size}
        height={size}
        onError={() => setFailed(url)}
        className={`shrink-0 rounded-full bg-raise object-cover ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold ${src ? "bg-tint text-acc-ink" : "bg-raise text-ink"} ${className}`}
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.36)) }}
    >
      {src ? initials(name) : <XLogo style={{ width: size * 0.38, height: size * 0.38 }} />}
    </span>
  );
}

/** Uploads used to be saved with X Master's files, but linked from the thumbnails folder. */
const OLD_UPLOAD = /^\/api\/thumbs\/file\?name=([a-f0-9]{64}\.[a-z0-9]{1,8})$/;
/** Where one of those really is. Only where it's loaded from changes: the saved address never does. */
const found = (url: string | null | undefined): string | null | undefined => {
  const old = OLD_UPLOAD.exec(url ?? "");
  return old ? `/api/library/file?name=${encodeURIComponent(`x/${old[1]}`)}` : url;
};

/** Where a post's own picture is loaded and downloaded from, or null: only the app's saved files. */
export const postPicture = (url: string | null | undefined): string | null => pictureUrl(found(url), { untrusted: true });

/** The same, for a link that downloads it: never an address held in the data itself. */
export const postPictureFile = (url: string | null | undefined): string | null => savedPicture(found(url));

/** A post's own picture: made here, uploaded, or chosen by an AI. */
export function PostPicture({ url, alt, className = "", style, onLoad }: { url: string | null | undefined; alt: string; className?: string; style?: CSSProperties; onLoad?: ReactEventHandler<HTMLImageElement> }) {
  const [failed, setFailed] = useState<string | null>(null);
  const src = postPicture(url);
  if (src && src !== failed) {
    // eslint-disable-next-line @next/next/no-img-element -- one of the app's own saved files
    return <img src={src} alt={alt} loading="lazy" onLoad={onLoad} onError={() => setFailed(src)} className={className} style={style} />;
  }
  return (
    <span
      role="img"
      aria-label={alt ? `${alt} (picture not available)` : "Picture not available"}
      className={`flex min-h-24 flex-col items-center justify-center gap-1.5 border border-dashed border-line2 bg-raise p-2 text-center text-[11px] text-ink2 ${className}`}
      style={style}
    >
      <ImageOff className="size-4" aria-hidden />
      Picture not available
    </span>
  );
}
