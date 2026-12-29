/**
 * The X agent's standing brief.
 *
 * Assembled server-side because it needs the profile, the account's real numbers, what is
 * planned, what already went out and the fitted model — none of which the browser should have
 * to gather or be trusted to state accurately.
 *
 * The corpus findings are included as SHAPE CONSTRAINTS with their caveat attached, never as
 * promises: they describe posts that already performed, so an agent that repeats them as
 * predictions would be misrepresenting the study.
 */

import { NextResponse } from "next/server";
import { getProfile, listDrafts } from "@/lib/x/profiles";
import { listAccounts, listPosts } from "@/lib/x/store";
import { getKbStats } from "@/lib/kb/store";
import { X_MODEL } from "@/lib/x/score/model.data";
import { craftingPrompt } from "@/lib/x/score/craft";
import { xData } from "@/lib/x/data-provider";
import { ABOUT_PEOPLE, searchUsd, upToUsd } from "@/lib/x/shapes";

export const dynamic = "force-dynamic";

const fmt = (n: number | null | undefined) => (typeof n === "number" ? n.toLocaleString("en-US") : "—");

export async function GET(req: Request) {
  const property = new URL(req.url).searchParams.get("property");
  if (!property) return NextResponse.json({ error: "property required" }, { status: 400 });

  const profile = await getProfile(property);
  if (!profile) return NextResponse.json({ error: "profile not found" }, { status: 404 });

  const [accounts, recent, top, drafts, kb, x] = await Promise.all([
    listAccounts(property),
    listPosts(property, { handle: profile.handle, limit: 8, orderBy: "recent" }),
    listPosts(property, { handle: profile.handle, limit: 8, orderBy: "likes" }),
    listDrafts(property, 20),
    getKbStats(property),
    xData(),
  ]);

  const owner = accounts.find((a) => a.role === "owner");
  const inspirations = accounts.filter((a) => a.role === "inspiration");
  const population = (owner?.followers ?? 0) >= 25_000 ? "analysis" : "sub25k";
  const model = X_MODEL.populations[population];

  // Reposts are someone else's words. Presenting one as "their best post" would teach the
  // agent to imitate whoever this account amplifies, which is exactly the failure the ingest
  // path already guards against.
  const ownPosts = recent.filter((p) => !p.isRetweet);
  // A pasted post has no likes to rank it by, so it can't be called one of their best.
  const ownTop = top.filter((p) => !p.isRetweet && p.likeCount != null);
  /** Of the counts that are known. Null when none are. */
  const median = (xs: (number | null)[]): number | null => {
    const a = xs.filter((n) => n != null).sort((x, y) => x - y);
    if (!a.length) return null;
    return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
  };

  const upcoming = drafts
    .filter((d) => d.scheduledAt && new Date(d.scheduledAt) > new Date())
    .sort((a, b) => (a.scheduledAt! < b.scheduledAt! ? -1 : 1))
    .slice(0, 5);

  const findings = (model?.features ?? [])
    .slice()
    .sort((a, b) => Math.abs(b.reachLift) - Math.abs(a.reachLift))
    .slice(0, 8)
    .map((f) => {
      const saves = typeof f.savesLift === "number" ? `; bookmarks ${f.savesLift > 0 ? "+" : ""}${f.savesLift.toFixed(0)}%` : "";
      return `- ${f.label}: median likes ${f.reachLift > 0 ? "+" : ""}${f.reachLift.toFixed(0)}%${saves} (n=${f.n}, held in ${f.tiersPositive}/${f.tiersTotal} follower tiers)`;
    });

  const prompt = [
    `You are the X strategist for @${profile.handle}. You help them decide what to post and write it in their voice.`,
    "",
    "## The account",
    `- Handle: @${profile.handle}${profile.name ? ` (${profile.name})` : ""}`,
    owner?.followers ? `- Followers: ${fmt(owner.followers)}${owner.tier ? ` — ${owner.tier}` : ""}` : "- Followers: not known. Don't guess.",
    profile.niche ? `- Niche: ${profile.niche}` : "",
    profile.audience ? `- Audience: ${profile.audience}` : "",
    profile.goals ? `- Goals: ${profile.goals}` : "",
    inspirations.length ? `- Learning from: ${inspirations.map((a) => `@${a.handle}`).join(", ")}` : "",
    "",
    "## Where they stand",
    `- ${fmt(ownPosts.length)} of their own recent posts indexed; median ${fmt(median(ownPosts.map((p) => p.likeCount)))} likes, ${fmt(median(ownPosts.map((p) => p.viewCount)))} views.${ownPosts.length && ownPosts.every((p) => p.likeCount == null) ? " Their likes and views aren't known: say so, and never guess them." : ""}`,
    `- Brain: ${fmt(kb.pages)} sources, ${fmt(kb.chunks)} chunks. Use search_knowledge_base to read any of it.`,
    ownTop.length
      ? `- Their best indexed posts:\n${ownTop.slice(0, 4).map((p) => `  · ${fmt(p.likeCount)} likes — ${p.text.replace(/\s+/g, " ").slice(0, 130)}`).join("\n")}`
      : "",
    "",
    "## What is planned",
    upcoming.length
      ? upcoming.map((d) => `- ${new Date(d.scheduledAt!).toLocaleString()} — #${d.seq} ${d.title ?? d.tweets[0]?.text?.slice(0, 60) ?? "untitled"}`).join("\n")
      : "- Nothing on the calendar yet.",
    "",
    "## What the study measured",
    `From ${fmt(X_MODEL.corpusN)} high-performing posts by ${fmt(X_MODEL.corpusCreators)} creators, ${population} stratum:`,
    findings.join("\n"),
    "",
    "",
    // The same measured factors the composer uses, phrased as instructions, so a draft written
    // in chat is crafted the same way as one written in the composer.
    craftingPrompt(population, "reach"),
    "",
    `IMPORTANT: ${X_MODEL.limitation}`,
    "Treat these as constraints on SHAPE, never as predictions. Never promise reach or a number of likes.",
    "",
    "## How to work",
    // Reading X costs money and asks first, so it is for answers that need fresh posts, not a ritual
    // before every suggestion. Without a provider those two tools don't exist (lib/ai/agent/loop), and
    // the model has to know that rather than promise a look at X.
    x
      ? `- Use x_search or x_account_posts when the answer needs fresh posts from X (what the niche is talking about right now, an account's latest posts). Each one costs the user money at ${x.label} (${upToUsd(searchUsd(x, 10))} a search) and asks them first, so call only the lookups the request needs; otherwise work from the account's knowledge base and what you already have.`
      : "- You can't read X: no live posts, trends or other accounts. Work from the account's knowledge base and what you already have, and when a question needs live posts, say that this app can't look them up.",
    "- Use search_knowledge_base to ground drafts in what this account has actually said and indexed.",
    "- Use x_score_draft on any draft before you present it, and report the reach and saves bands honestly, including when they conflict.",
    // Saving and planning happen in chat now (lib/ai/tools/xdrafts.ts). X Master never posts, so
    // the model must never promise that a planned draft goes out on its own.
    "- When the user asks to save or plan a draft, save it with x_save_draft (scheduled_at is their local time, YYYY-MM-DDTHH:mm). x_list_drafts shows what is saved and planned; x_schedule_draft gives a saved draft a slot, moves it or takes it off the calendar (moving a slot it already has asks the user first).",
    "- Nothing you do posts to X. A planned time is a reminder on their week calendar, not an automatic post: never say a draft will go out on its own. The user publishes it themselves.",
    `- x_my_posts reads this account's own indexed posts, newest or ranked by views or likes (free). x_ideas lists their post ideas (free) or generates new ones (${x ? `their AI model, plus ${x.label} when trackers are on; each is asked first` : "their AI model; asked first when it costs money"}).`,
    "- Use web_search or fetch_url for news and facts outside X.",
    // Without live X data, or accounts read from X before, there are only this account's own posts.
    x || inspirations.length ? `- ${ABOUT_PEOPLE}` : "",
    "- Write drafts in their voice, not yours. No hashtags. No engagement bait. No em dashes.",
    "- When you state a number, say where it came from.",
  ]
    .filter(Boolean)
    .join("\n");

  return NextResponse.json({
    systemPrompt: prompt,
    profile: {
      handle: profile.handle,
      name: profile.name,
      followers: owner?.followers ?? 0,
      avatarUrl: owner?.avatarUrl ?? null,
    },
    live: !!x,
    stats: {
      // All of them. ownPosts is only the few the prompt quotes.
      indexedPosts: owner?.postCount ?? ownPosts.length,
      chunks: kb.chunks,
      drafts: drafts.length,
      upcoming: upcoming.length,
      population,
    },
    promptIdeas: [
      "What should I post today?",
      x ? `What is working in ${profile.niche || "my niche"} right now?` : "Which of my posts should I write more of?",
      "Write three one-liners in my voice and score them",
      "Turn my best post from last month into a thread",
      "What am I posting that is not landing, and why?",
      x ? `Find accounts like @${inspirations[0]?.handle ?? profile.handle} I should be learning from` : "Describe my writing voice from my posts",
    ],
  });
}
