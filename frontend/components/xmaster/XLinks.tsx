import type { ReactNode } from "react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { bareHandle } from "@/lib/x/shapes";

/**
 * The links X asks for beside a post that was read from it: the author's name and picture go to their
 * profile, and "View on X", with X's logo, goes to the post.
 */

const FOCUS = "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

export const profileUrl = (handle: string): string => `https://x.com/${encodeURIComponent(bareHandle(handle))}`;

/** Around an author's picture, name or handle. Without a handle, just what's inside. */
export function AuthorLink({ handle, label, children }: { handle: string | null | undefined; label?: string; children: ReactNode }) {
  if (!handle) return <>{children}</>;
  return (
    <a href={profileUrl(handle)} target="_blank" rel="noopener noreferrer" aria-label={label} className={`min-w-0 hover:underline ${FOCUS}`}>
      {children}
    </a>
  );
}

/** Nothing for a post without an address on X, such as one that was pasted. */
export function ViewOnX({ url, className = "" }: { url: string | null | undefined; className?: string }) {
  if (!url || !/^https:\/\/x\.com\//i.test(url)) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1.5 text-[11px] text-ink2 hover:text-ink hover:underline ${FOCUS} ${className}`}>
      <BrandIcon name="x" size={16} showTitle={false} /> View on X
    </a>
  );
}
