// Stands in for lib/gsc/service. The account's site list is the real one; everything else is fake.
import { touch } from "./ledger";

export { listProperties } from "../../../service";

const forced = (name: string, force?: boolean) => (force ? `${name} (refreshed)` : name);
export async function syncProperty(siteUrl: string) {
  touch("syncProperty", siteUrl);
  return { siteUrl, rev: 2, generatedAt: "2026-12-01T00:00:00Z", demo: false };
}
export async function getMetrics(siteUrl: string) {
  touch("getMetrics", siteUrl);
  return { siteUrl };
}
export async function getAnalytics(siteUrl: string, _range: string, opts: { force?: boolean }) {
  touch(forced("getAnalytics", opts.force), siteUrl);
  return { siteUrl };
}
export async function getReport(siteUrl: string, type: string, opts: { force?: boolean }) {
  touch(forced("getReport", opts.force), siteUrl);
  return { siteUrl, type };
}
export async function getReportsOverview(siteUrl: string) {
  touch("getReportsOverview", siteUrl);
  return { siteUrl };
}
