/** Short names for pages and properties, and the property a typed address means. Pure. */

/** A page's path, for compact display in tables and chips. */
export const short = (url: string): string => {
  try {
    const p = new URL(url).pathname;
    return p === "/" ? "/" : p.replace(/\/$/, "");
  } catch {
    return url;
  }
};

/** Property keys are either `sc-domain:example.com` or a full URL; show the bare host. */
export const host = (property: string): string => {
  try {
    return new URL(property.startsWith("http") ? property : `https://${property.replace(/^sc-domain:/, "")}`).host.replace(/^www\./, "");
  } catch {
    return property;
  }
};

/**
 * The property to audit, from what's in the field. The address of a connected property becomes that
 * property's own name in Search Console ("sc-domain:example.com"). Other bare domains become an
 * origin, and full addresses and sc-domain: names go through as they are.
 */
export function propertyFor(typed: string, properties: readonly { siteUrl: string }[], preferred: string | null): string {
  const v = typed.trim();
  if (!v || /^sc-domain:/i.test(v) || properties.some((p) => p.siteUrl === v)) return v;
  // Only a whole site: "example.com/blog" is not the property example.com.
  const bare = v.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (!bare.includes("/")) {
    const same = (siteUrl: string) => host(siteUrl).toLowerCase() === bare.toLowerCase().replace(/^www\./, "") && !/^https?:\/\/[^/]+\/./i.test(siteUrl);
    const match = preferred && properties.some((p) => p.siteUrl === preferred) && same(preferred) ? preferred : properties.find((p) => same(p.siteUrl))?.siteUrl;
    if (match) return match;
  }
  return /^https?:\/\//i.test(v) ? v : `https://${v.replace(/^\/+/, "").replace(/\/+$/, "")}/`;
}
