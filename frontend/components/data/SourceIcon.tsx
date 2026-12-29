import { Globe } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { detectBrand } from "@/lib/brand-icons";
import { siteHost } from "@/lib/site-icons/host";

/**
 * Logo for a raw GA4 traffic source ("chatgpt.com", "l.facebook.com", "some-blog.dev").
 *
 * Known brands render the bundled SVG via BrandIcon; every other website shows its own
 * icon, fetched by this app (SiteIcon).
 */
export function SourceIcon({
  source,
  size = 22,
  showTitle = true,
}: {
  source: string;
  size?: number;
  showTitle?: boolean;
}) {
  const brand = detectBrand(source);
  if (brand) return <BrandIcon name={brand} size={size} showTitle={showTitle} />;

  const host = siteHost(source);
  // "(direct)", "newsletter" and the like aren't websites: a plain globe, not a broken picture.
  if (!host) {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-md bg-brand-muted text-brand-text/60 dark:bg-brand-dark-border dark:text-brand-bg/60"
        style={{ width: size, height: size }}
        title={showTitle ? source : undefined}
      >
        <Globe aria-hidden style={{ width: Math.round(0.62 * size), height: Math.round(0.62 * size) }} />
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0" title={showTitle ? host : undefined}>
      <SiteIcon site={host} size={size} />
    </span>
  );
}
