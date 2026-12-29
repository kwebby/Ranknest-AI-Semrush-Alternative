/** Everything else the app contacts: webhooks, Supabase, report fonts and one provider's website. */
import fs from "node:fs";
import path from "node:path";
import { json, text } from "../reply";
import type { SampleRequest, SampleService } from "../types";

/** Webhooks to a made-up address are accepted, and written down in the demo's data folder. */
async function webhook(req: SampleRequest): Promise<Response> {
  const body = (await req.text()).slice(0, 20_000);
  fs.appendFileSync(path.join(process.env.SEOFY_DATA_DIR || ".", "sample-webhooks.log"), `${JSON.stringify({ at: new Date().toISOString(), to: `${req.url.hostname}${req.url.pathname}`, body })}\n`);
  return json({ ok: true });
}

export const services: SampleService[] = [
  { name: "Webhooks", match: (host) => host === "hooks.example.com" || host === "hooks.example", handle: (req) => (req.method === "POST" ? webhook(req) : json({ message: "Send a POST request." }, 405)) },
  // Team and sync need a real Supabase project, so in the demo it's always down.
  { name: "Supabase (unavailable)", match: (host) => host === "api.supabase.com" || host.endsWith(".supabase.co"), handle: () => json({ message: "Supabase isn't available in demo mode." }, 503) },
  // Settings asks for this website's icon, and shows a letter when there's none.
  { name: "DataForSEO's website (no icon)", match: (host) => host === "dataforseo.com" || host === "www.dataforseo.com", handle: () => text("Not found", "text/plain", 404) },
  // Reports use the system font when Google Fonts doesn't have the one they asked for.
  { name: "Google Fonts (none)", match: (host) => host === "fonts.googleapis.com" || host === "fonts.gstatic.com", handle: () => text("", "text/css", 404) },
];
