import fs from "node:fs";
import path from "node:path";
import { createChatGptPlan } from "@/lib/ai/plans/chatgpt/runtime";
import { startRequests } from "./asof";
import { seedBingAi } from "./bing/seed";
import { GOOGLE_SCOPES } from "./hosts/google";
import { allowPort } from "./guard";
import { startSampleHttp } from "./http";
import { MEMBER, SAMPLE_AI, SAMPLE_KEY } from "./world";

/**
 * The only settings kept from however this process was started: what the computer, Node and Next need, and which folder
 * and port to use. Everything else is removed without being read, so a real key, database or proxy that happens to be
 * set here is never used. The app then reads the made-up values from the demo's own .env.local.
 */
const KEEP = /^(path|pathext|comspec|systemroot|systemdrive|windir|os|tmpdir|temp|tmp|lang|lc_\w+|tz|term|no_color|force_color|node_\w+|_*next_\w+|port|hostname|ranknest_sample|seofy_data_dir|seofy_app_version|seofy_internal_token|seofy_print_url|seofy_print_token|seofy_launcher_url|seofy_launcher_token)$/i;

function clearSettings() {
  for (const name of Object.keys(process.env)) if (!KEEP.test(name)) delete process.env[name];
}

/** The made-up keys, as Settings saves them (lib/env-keys). */
const KEYS: Record<string, string> = {
  GOOGLE_CLIENT_ID: `${SAMPLE_KEY}-google-client`,
  GOOGLE_CLIENT_SECRET: `${SAMPLE_KEY}-google-secret`,
  GOOGLE_API_KEY: `${SAMPLE_KEY}-youtube`,
  DATAFORSEO_USERNAME: MEMBER.email,
  DATAFORSEO_PASSWORD: `${SAMPLE_KEY}-dataforseo`,
  OPENROUTER_API_KEY: `${SAMPLE_KEY}-openrouter`,
  OPENAI_API_KEY: `${SAMPLE_KEY}-openai`,
  BING_WEBMASTER_API_KEY: `${SAMPLE_KEY}-bing`,
  GOOGLE_MAPS_API_KEY: `${SAMPLE_KEY}-maps`,
  // The made-up crawler (hosts/crawler). Never a local port: a real crawler may be running on this computer.
  CRAWL_SERVICE_URL: "https://crawler.example",
  AI_PROVIDER: SAMPLE_AI.provider,
  AI_MODEL: SAMPLE_AI.model,
};

/** Adds whatever is missing to the demo's .env.local (lib/env-file), and keeps anything already there. */
function writeKeys(folder: string) {
  const file = path.join(folder, ".env.local");
  let saved = "";
  try { saved = fs.readFileSync(file, "utf8"); } catch { /* the first start */ }
  const valueOf = (name: string) => new RegExp(`^\\s*${name}\\s*=\\s*(.*?)\\s*$`, "m").exec(saved)?.[1];
  // Demo mode never runs on a real AI plan, even if someone chose one in Settings.
  if (/^["']?(chatgpt|claude)["']?$/.test(valueOf("AI_PROVIDER") ?? "")) {
    saved = saved.replace(/^\s*AI_(PROVIDER|MODEL)\s*=.*(\r?\n|$)/gm, "");
  }
  const missing = Object.entries(KEYS).filter(([name]) => !valueOf(name));
  const next = `${saved || "# Made-up values for demo mode. None of these are real keys.\n\n"}${saved && !saved.endsWith("\n") ? "\n" : ""}${missing.map(([name, value]) => `${name}=${value}\n`).join("")}`;
  if (missing.length) fs.writeFileSync(file, next, "utf8");
}

/** A Google sign-in that isn't real, in the app's own file (lib/gsc/store). hosts/google.ts accepts only this one. */
function writeSignIn(folder: string) {
  const file = path.join(folder, "seofy-data", "tokens.json");
  if (fs.existsSync(file)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    access_token: `${SAMPLE_KEY}-google-access`, refresh_token: `${SAMPLE_KEY}-google-refresh`, expiry: Date.UTC(2099, 0, 1), scope: GOOGLE_SCOPES, email: MEMBER.email,
  }, null, 2), "utf8");
}

/** Makes sure no real AI plan or AI command-line tool can be found or signed in to. */
function turnOffPlans(folder: string) {
  // The app checks only this path for Claude Code, and nothing is there. So it says it isn't installed, and
  // never looks anywhere else on this computer.
  process.env.SEOFY_CLAUDE_PATH = path.join(folder, "no-ai-tools-in-demo-mode");
  // The ChatGPT sign-in has no port to listen on and no connection. So it stops before it makes a link to OpenAI's page.
  const g = globalThis as { __ranknestChatgptPlan?: ReturnType<typeof createChatGptPlan> };
  g.__ranknestChatgptPlan = createChatGptPlan({
    ports: [],
    fetch: async () => { throw new TypeError("Demo mode never connects to a ChatGPT plan"); },
    secrets: { get: async () => null, store: async () => ({ stored: false }) },
  });
}

/** The launcher that started the server (lib/launcher.ts, lib/pdf/print.ts) is the one thing on this computer the demo may ask. */
function allowLauncher() {
  for (const at of [process.env.SEOFY_LAUNCHER_URL, process.env.SEOFY_PRINT_URL]) {
    try { const url = new URL(at ?? ""); if (url.hostname === "127.0.0.1") allowPort(Number(url.port)); } catch { /* there isn't one */ }
  }
}

/** Runs once at start-up, after the guard is on: the made-up keys and sign-ins, and anything else the made-up services need. */
export function setUpSample(folder: string) {
  startRequests();
  startSampleHttp();
  clearSettings();
  allowLauncher();
  process.env.SEOFY_DATA_DIR = folder;
  // Some tools keep their sign-in in the home folder, so the demo has one of its own.
  process.env.HOME = process.env.USERPROFILE = path.join(folder, "home");
  writeKeys(folder);
  writeSignIn(folder);
  turnOffPlans(folder);
  // Bing's AI Performance has no API: the demo starts with one imported set (sample/bing/seed.ts).
  try {
    seedBingAi(folder);
  } catch (err) {
    console.error("[demo mode] the Bing AI Performance imports couldn't be added:", (err as Error).message);
  }
}
