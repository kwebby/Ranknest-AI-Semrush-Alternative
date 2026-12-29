/**
 * Per-user settings/secrets, stored as a .env.local file.
 *
 * This lives in the data folder (SEOFY_DATA_DIR, set by the launcher), NOT next to the
 * code: a folder of code gets copied, zipped and pushed, and API keys must not go with
 * it. SEOFY_CONFIG_PATH overrides the location outright.
 *
 * Server-only.
 */

import { promises as fs } from "node:fs";
import path from "node:path";

/** Where the env file lives: explicit override → data dir → cwd (dev). */
export function envFilePath(): string {
  if (process.env.SEOFY_CONFIG_PATH) return process.env.SEOFY_CONFIG_PATH;
  if (process.env.SEOFY_DATA_DIR) return path.join(process.env.SEOFY_DATA_DIR, ".env.local");
  return path.join(process.cwd(), ".env.local");
}

/** Read the whole file into a plain object ({} when it doesn't exist yet). */
export async function readEnvFile(): Promise<Record<string, string>> {
  try {
    const raw = await fs.readFile(envFilePath(), "utf8");
    const out: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      // tolerate quoted values
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (key) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

const HEADER =
  "# Written by RanknestAI's Settings. You can also edit it by hand.\n" +
  "# A key that's also in the .env.local beside package.json is taken from there.\n\n";

/**
 * Merge updates into the env file and return the keys actually written.
 *
 * Empty/undefined values are SKIPPED, not deleted: the Settings form posts every
 * field on every save and an untouched masked input arrives blank, so treating "" as
 * a delete would wipe the user's keys the moment they changed one unrelated field.
 */
export async function writeEnvValues(updates: Record<string, string | undefined>): Promise<string[]> {
  const current = await readEnvFile();
  const written: string[] = [];
  for (const [k, v] of Object.entries(updates)) {
    if (v == null || v === "") continue;
    current[k] = v;
    written.push(k);
  }
  const body = Object.entries(current)
    // only quote when the value would otherwise not survive a re-read
    .map(([k, v]) => `${k}=${/[\s#"']/.test(v) ? JSON.stringify(v) : v}`)
    .join("\n");
  const file = envFilePath();
  await fs.mkdir(path.dirname(file), { recursive: true }).catch(() => {});
  await fs.writeFile(file, `${HEADER}${body}\n`, { encoding: "utf8", mode: 0o600 });
  return written;
}

/**
 * One value — the process env wins, then the user's file. Every integration reads
 * its key through here so keys entered in Settings work without a restart.
 */
export async function envValue(key: string): Promise<string | undefined> {
  const fromProcess = process.env[key];
  if (fromProcess) return fromProcess;
  const file = await readEnvFile();
  return file[key] || undefined;
}
