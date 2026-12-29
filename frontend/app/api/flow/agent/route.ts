import { type NextRequest, NextResponse } from "next/server";
import { complete } from "@/lib/ai/provider";
import { extractUrls } from "@/lib/flow/platform";
import type { Depth } from "@/lib/flow/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type AgentBody = {
  prompt?: string;
  hasSelection?: boolean;
  selectionTitle?: string;
  property?: string | null;
};

type AgentTool = "write_content" | "research" | "repurpose_to_socials" | "answer";

const TOOLS: AgentTool[] = ["write_content", "research", "repurpose_to_socials", "answer"];

interface AgentReply {
  tool: AgentTool;
  topic: string;
  format: string | null;
  url: string | null;
  depth: Depth;
  message: string;
}

/** The tool menu, verbatim — this wording is what keeps the router picking sanely. */
const TOOL_MENU = `TOOLS (pick exactly ONE):
- write_content: write a NEW piece from scratch about a topic — a blog post, a landing/pricing page, or a single social post. params: topic (string, the subject), format ("blog"|"pricing"|"linkedin"|"x"|"instagram"|null — null lets the system choose).
- research: research a topic/keyword on Google + AI engines WITHOUT writing a draft. Use when the user only wants research/SERP analysis. params: topic (string).
- repurpose_to_socials: take an existing article and turn it into posts for EVERY social platform (X post, X thread, LinkedIn, Instagram carousel + reel, YouTube Shorts, Pinterest, Bluesky, Threads). Use when the user says repurpose / multipurpose / "turn this into social posts" / "make social media from this". params: url (the article's URL if the message contains one, else null to use the currently-selected document).
- answer: the user is asking a question, greeting, or chatting and does NOT want content created. Just answer them. params: message (your full answer).`;

/** Tolerant JSON reader — models like to wrap their object in prose or a code fence. */
function parseJsonObject<T>(raw: string): T | null {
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
        return JSON.parse(text.slice(start, i + 1)) as T;
      } catch {
        break;
      }
    }
  }
  return null;
}

interface RouterJson {
  tool?: unknown;
  topic?: unknown;
  format?: unknown;
  url?: unknown;
  depth?: unknown;
  message?: unknown;
}

/**
 * POST /api/flow/agent → the chat router for the Flow side panel.
 *
 * Decides which canvas action a free-text message means. A URL in the message is a
 * strong signal for "repurpose", so it seeds the heuristic fallback used whenever no
 * model is configured or the model's reply doesn't parse — this endpoint never fails,
 * it just gets less clever.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as AgentBody;
  const prompt = (body.prompt ?? "").trim();
  if (!prompt) return NextResponse.json({ error: "no_prompt" }, { status: 400 });

  const url = extractUrls(prompt, 1)[0] ?? null;
  const fallback: AgentReply = url
    ? {
        tool: "repurpose_to_socials",
        topic: prompt,
        format: null,
        url,
        depth: "deep",
        message: "Repurposing that page into social posts.",
      }
    : {
        tool: "write_content",
        topic: prompt,
        format: null,
        url: null,
        depth: "deep",
        message: `Writing about “${prompt.slice(0, 60)}”.`,
      };

  const context = `CONTEXT: ${
    body.hasSelection
      ? `A document titled "${body.selectionTitle ?? "(untitled)"}" is currently selected (it can be the source for repurposing or research-aware writing).`
      : "No document is selected."
  }${url ? ` The message contains this URL: ${url}` : ""}`;

  const question = `USER MESSAGE: """${prompt}"""

Return ONLY JSON: {"tool": one of write_content|research|repurpose_to_socials|answer, "topic": string (the subject, for write/research), "format": "blog"|"pricing"|"linkedin"|"x"|"instagram"|null, "url": string|null, "depth": "deep"|"quick", "message": a short first-person line (≤16 words) describing what you'll do — or, for the answer tool, your full answer}`;

  let reply: AgentReply | null = null;
  try {
    const parsed = parseJsonObject<RouterJson>(
      (await complete(
        [
          {
            role: "system",
            content:
              "You are the router for an AI content studio (researches topics, writes brand-voiced content, and repurposes articles into social posts). Read the user's message and pick exactly ONE tool. Return STRICT JSON only — no prose, no code fence.",
          },
          { role: "user", content: `${TOOL_MENU}\n\n${context}\n\n${question}` },
        ],
        { maxTokens: 700, temperature: 0.1 },
      )) ?? "",
    );
    if (parsed && typeof parsed.tool === "string") {
      reply = {
        tool: TOOLS.includes(parsed.tool as AgentTool) ? (parsed.tool as AgentTool) : "write_content",
        topic: (typeof parsed.topic === "string" && parsed.topic.trim()) || prompt,
        format: typeof parsed.format === "string" ? parsed.format.toLowerCase() : null,
        url: typeof parsed.url === "string" && /^https?:\/\//i.test(parsed.url) ? parsed.url : url,
        depth: parsed.depth === "quick" ? "quick" : "deep",
        message: (typeof parsed.message === "string" && parsed.message.trim()) || fallback.message,
      };
    }
  } catch {
    /* fall through to the heuristic */
  }

  if (!reply) reply = fallback;
  // repurposing needs something to repurpose — with neither a URL nor a selected
  // document, write the piece instead of failing downstream.
  if (reply.tool === "repurpose_to_socials" && !reply.url && !body.hasSelection) {
    reply = { ...reply, tool: "write_content", message: reply.message };
  }

  return NextResponse.json(reply);
}
