/**
 * Saving a subdomain site's option to also count its main domain (lib/geo/owns.ts). Server-only. The file
 * keeps only the sites it's on for, at most MAX_SITES, and is replaced in one step.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { forgetSiteOptions, isSubdomainSite, plainHost, siteOptionsFile } from "./owns";

const MAX_SITES = 1000;

export async function setCountsMain(site: string, on: boolean): Promise<void> {
  const host = plainHost(site);
  if (!isSubdomainSite(host)) throw new Error("not_a_subdomain");
  const file = siteOptionsFile();
  if (!file) throw new Error("no_data_dir");
  let sites: Record<string, { countMain?: boolean }> = {};
  try {
    const parsed = JSON.parse(await fs.readFile(file, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) sites = parsed as typeof sites;
  } catch (err) {
    // Only a missing file starts empty: one that can't be read must not be overwritten.
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw new Error("options_unreadable");
  }
  if (on) sites[host] = { countMain: true };
  else delete sites[host];
  const kept = Object.fromEntries(Object.entries(sites).filter(([, v]) => v?.countMain === true).slice(-MAX_SITES));
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(kept, null, 1));
  await fs.rename(tmp, file);
  forgetSiteOptions();
}
