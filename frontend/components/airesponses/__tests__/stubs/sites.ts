// lib/gsc/service's list of the account's sites, for Brand Performance's tests. Nothing asks Google. Its
// state is shared (see property.ts).
const shared = globalThis as unknown as { __accountSites?: { down: boolean } };
export const sites = (shared.__accountSites ??= { down: false });

const URLS = ["sc-domain:example.com", "sc-domain:other.example", "sc-domain:third.example", "https://example.com/shop/", "https://www.example.com/", "http://example.com/", "https://other.example/"];
export async function listProperties() {
  if (sites.down) throw new Error("the sign-in has ended");
  return { properties: URLS.map((siteUrl) => ({ siteUrl, displayName: siteUrl })), connected: true, unchecked: false };
}
