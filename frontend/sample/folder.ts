/**
 * Which data folder demo mode may use: only one it made itself, and only while everything secret in it is made up.
 *
 * Checked before anything else at start-up, so demo mode never opens a real copy's folder, writes made-up keys into it
 * or deletes anything in it. A marker file, written into an empty folder, says that the folder is demo mode's own.
 */
import fs from "node:fs";
import path from "node:path";
import { MEMBER, SAMPLE_KEY } from "./world";

export const MARKER = "demo-mode.txt";
const MARKER_TEXT = "This folder belongs to RanknestAI's demo mode. Everything in it is made up. You can delete it at any time.\n";

/** Shown as it is, and the server stops. */
export class DemoFolderError extends Error {}

/** What may be in a folder that still counts as empty: whatever started the server may already be writing its log there. */
const HARMLESS = /^(logs?|.*\.(log|pid|lock)|\.DS_Store|Thumbs\.db|desktop\.ini)$/i;
/** Settings whose value is secret, or is the way in to a real account or database. */
const PRIVATE = /KEY|SECRET|TOKEN|PASSWORD|LOGIN|USERNAME|CLIENT_ID|DATABASE_URL/;
const madeUp = (value: string) => value === "" || value === MEMBER.email || value.startsWith(SAMPLE_KEY);

function read(file: string): string | null {
  try { return fs.readFileSync(file, "utf8"); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new DemoFolderError(`Demo mode couldn't read ${file}: ${(err as Error).message}`);
  }
}

/** The first thing in the folder that isn't made up, in words, or null. Never its value. */
function realThingIn(folder: string): string | null {
  const settings = path.join(folder, ".env.local");
  for (const line of (read(settings) ?? "").split(/\r?\n/)) {
    const [, name, raw] = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line) ?? [];
    if (name && PRIVATE.test(name.toUpperCase()) && !madeUp(raw.replace(/^(["'])(.*)\1$/, "$2"))) return `${name} in ${settings}`;
  }
  const signIn = path.join(folder, "seofy-data", "tokens.json"), saved = read(signIn);
  if (saved !== null) {
    let tokens: Record<string, unknown> | null = null;
    try { tokens = JSON.parse(saved) as Record<string, unknown>; } catch { /* not ours, so refused below */ }
    const parts = tokens && [tokens.access_token, tokens.refresh_token].filter((t) => t !== undefined && t !== null);
    if (!parts?.length || !parts.every((t) => typeof t === "string" && madeUp(t))) return `the Google sign-in in ${signIn}`;
  }
  const plans = path.join(folder, "ai-plans");
  if (fs.existsSync(plans) && fs.readdirSync(plans).length) return `the ChatGPT sign-in in ${plans}`;
  return null;
}

/** The folder demo mode uses, made and marked when it's new. Throws a DemoFolderError with a plain message when it mustn't be used. */
export function openDemoFolder(given = process.env.SEOFY_DATA_DIR): string {
  if (!given?.trim()) throw new DemoFolderError("Demo mode needs a data folder of its own. Start it with \"npm run demo\", or set SEOFY_DATA_DIR to a new, empty folder.");
  const folder = path.resolve(given), marker = path.join(folder, MARKER);
  fs.mkdirSync(folder, { recursive: true });
  if (!fs.existsSync(marker)) {
    const inside = fs.readdirSync(folder).filter((name) => !HARMLESS.test(name));
    if (inside.length) throw new DemoFolderError(`Demo mode didn't start, because ${folder} isn't one of its folders and may hold your own data. Set SEOFY_DATA_DIR to a new, empty folder. Nothing in it was changed.`);
    fs.writeFileSync(marker, MARKER_TEXT, "utf8");
  }
  const real = realThingIn(folder);
  if (real) throw new DemoFolderError(`Demo mode didn't start, because it only runs with made-up keys and found something else: ${real}. Remove it, or delete the folder ${folder} to start the demo again from nothing.`);
  return folder;
}
