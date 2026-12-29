/**
 * AI read of a backlink profile: verdict + strengths + risks + opportunities.
 *
 * The model never sees raw API payloads — it gets a compact, figure-dense brief
 * built from the already-computed overview, so the analysis cites the same
 * numbers the user is looking at. Two prompts run in parallel (assessment /
 * actions) because asking for all four lists at once makes models truncate.
 *
 * Failures are soft: a dead model or unparseable answer yields empty lists plus
 * a `note`, never an exception — the profile itself is still worth showing.
 *
 * Server-only.
 */

import { activeConfig, complete, type ChatMessage } from "@/lib/ai/provider";
import type { BacklinkOverview, LabelCount } from "./types";

export type BacklinkAnalysis = {
  target: string;
  verdict: string;
  strengths: string[];
  risks: string[];
  opportunities: string[];
  /** "provider:model", or "none" when no model is configured. */
  model: string;
  note?: string;
};

const listBuckets = (buckets: LabelCount[], n = 6): string =>
  buckets
    .slice(0, n)
    .map((b) => `${b.label} (${b.count.toLocaleString()})`)
    .join(", ");

const strings = (value: unknown, max = 12): string[] =>
  Array.isArray(value)
    ? value
        .map((v) => String(v).trim())
        .filter(Boolean)
        .slice(0, max)
    : [];

/**
 * Pull the first complete JSON object out of a model answer — models wrap it in
 * prose or ``` fences, so we scan for a balanced {...} while respecting strings.
 */
function parseJsonObject(raw: string): Record<string, unknown> | null {
  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();

  const start = text.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1)) as Record<string, unknown>;
      } catch {
        break;
      }
    }
  }
  return null;
}

function brief(overview: BacklinkOverview): string {
  const dofollowPct = overview.dofollow + overview.nofollow
    ? Math.round((overview.dofollow / (overview.dofollow + overview.nofollow)) * 100)
    : 0;

  return `Target: ${overview.target} (${overview.mode})
Domain rank: ${overview.rank ?? "?"}/1000 · Spam score: ${overview.spamScore ?? "?"}/100 · Health: ${overview.health.score}/100 (${overview.health.grade})
Backlinks: ${overview.backlinks.toLocaleString()} · Referring domains: ${overview.referringDomains.toLocaleString()} (${overview.referringMainDomains.toLocaleString()} root)
Referring IPs: ${overview.referringIps.toLocaleString()} · Subnets: ${overview.referringSubnets.toLocaleString()} (domains/subnet ≈ ${overview.referringSubnets ? (overview.referringDomains / overview.referringSubnets).toFixed(1) : "?"})
Dofollow: ${dofollowPct}% · Broken backlinks: ${overview.brokenBacklinks.toLocaleString()} · Editorial placement: ${overview.health.editorialPct}%
30-day velocity: +${overview.newReferringDomains.toLocaleString()} / -${overview.lostReferringDomains.toLocaleString()} referring domains; +${overview.newBacklinks.toLocaleString()} / -${overview.lostBacklinks.toLocaleString()} backlinks
First seen: ${overview.firstSeen ?? "?"} · Host: ${overview.info.server ?? "?"} (${overview.info.country ?? "?"})
Link types: ${listBuckets(overview.linkTypes)}
Platform types: ${listBuckets(overview.platformTypes)}
Top TLDs: ${listBuckets(overview.tld)}
Top countries: ${listBuckets(overview.countries)}
Top anchors: ${overview.topAnchors
    .slice(0, 8)
    .map((a) => `"${a.anchor}" (${a.referringDomains.toLocaleString()} domains, spam ${a.spamScore ?? 0})`)
    .join("; ")}
Backlink competitors: ${overview.competitors
    .slice(0, 6)
    .map((c) => `${c.domain} (${c.intersections.toLocaleString()} shared)`)
    .join(", ")}
Top linked pages: ${overview.topPages
    .slice(0, 5)
    .map((p) => `${p.url} (${p.referringDomains.toLocaleString()} domains)`)
    .join("; ")}`;
}

const SYSTEM_PROMPT =
  "You are a senior SEO link-building strategist. Judge the backlink profile from the numbers given. Be specific, cite the figures, and be honest about risk. Output strictly valid JSON, no prose, no markdown fences.";

const ASSESSMENT_PROMPT =
  'Assess this backlink profile. Return ONLY a JSON object: { "verdict": string (3-5 sentences: overall quality, authority vs spam, growth trend, and how it compares to its competitors), "strengths": string[] (4-6 concrete strengths, each citing a figure), "risks": string[] (4-6 concrete risks/red flags — toxic links, anchor over-optimization, low diversity, lost-link spikes, foreign-spam influx — each citing a figure) }.';

const ACTIONS_PROMPT =
  'Given this backlink profile, return ONLY a JSON object: { "opportunities": string[] (6-10 specific, prioritized link-building & cleanup actions — competitor link gaps to pursue, content that earns links to double down on, disavow/toxic cleanup, broken-link reclamation, anchor diversification — each actionable) }.';

export async function analyzeBacklinkProfile(overview: BacklinkOverview): Promise<BacklinkAnalysis> {
  const model = await activeConfig();
  if (!model) {
    return {
      target: overview.target,
      verdict: "",
      strengths: [],
      risks: [],
      opportunities: [],
      model: "none",
      note: "Pick an AI model in Settings → API keys & models to analyze this profile.",
    };
  }

  const modelId = `${model.provider}:${model.model}`;
  const context = brief(overview);

  const ask = async (instruction: string): Promise<Record<string, unknown> | null> => {
    try {
      const messages: ChatMessage[] = [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: `${context}\n\n${instruction}` },
      ];
      const answer = await complete(
        messages,
        { maxTokens: 8000, temperature: 0.4 },
      );
      return answer ? parseJsonObject(answer) : null;
    } catch {
      return null;
    }
  };

  const [assessment, actions] = await Promise.all([ask(ASSESSMENT_PROMPT), ask(ACTIONS_PROMPT)]);

  return {
    target: overview.target,
    verdict: String(assessment?.verdict ?? "").trim(),
    strengths: strings(assessment?.strengths, 6),
    risks: strings(assessment?.risks, 6),
    opportunities: strings(actions?.opportunities, 10),
    model: modelId,
    note:
      assessment || actions
        ? undefined
        : "The AI model returned no usable analysis — try again or pick another model in Settings.",
  };
}
