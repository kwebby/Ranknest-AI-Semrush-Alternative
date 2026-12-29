/**
 * What AI chat can do, as prompts a user can start from — on the empty AI chat page and as the
 * mini chat's default openers. Each one names a job the tools actually do end to end (an
 * audit turned into a client PDF, the keywords losing clicks, a content brief saved to AI Flow,
 * a carousel, pages Google has not indexed, llms.txt), so the first thing a user sees is what
 * the assistant can make, not a list of questions.
 *
 * A pick FILLS the composer and never sends: several of these spend (DataForSEO credits, AI,
 * images, URL Inspection quota) and the user may want to change the site or topic first. The
 * run still asks before spending; this keeps the first click free. The same rule the dashboard's
 * capability cards and the "Ask AI" row action follow.
 *
 * Pure (icons by lucide name), so the tests read it without React.
 */

export interface Capability {
  id: string;
  /** lucide icon name — the second label, chosen for what the job does. */
  icon: string;
  title: string;
  /** One line: what comes out, and whether it asks before spending. */
  detail: string;
  /** What goes into the composer. Ending in "…" means "finish this sentence". */
  prompt: string;
}

/** "sc-domain:kelmio.example" / "https://www.kelmio.example/" → "kelmio.example" — how prompts name a site. */
export const siteName = (property: string | null | undefined): string | null => {
  const text = (property ?? "").trim();
  if (!text) return null;
  return text.replace(/^sc-domain:/i, "").replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/+$/, "") || null;
};

export function capabilities(property: string | null | undefined): Capability[] {
  const site = siteName(property);
  return [
    {
      id: "audit-pdf",
      icon: "ScanSearch",
      title: "Audit my site and make a client PDF",
      detail: "Crawls and scores the site, then writes a branded PDF. Asks before it spends money.",
      prompt: site
        ? `Run a site audit of ${site} and turn it into a client-ready PDF report.`
        : "Run a site audit of …",
    },
    {
      id: "losing",
      icon: "TrendingDown",
      title: "Find keywords I'm losing",
      detail: "Compares the last 28 days of Search Console with the 28 before.",
      prompt: "Which keywords am I losing clicks on over the last 28 days, and what should I do about each?",
    },
    {
      id: "brief",
      icon: "FilePen",
      title: "Write a content brief",
      detail: "Researches the topic and saves the brief as an AI Flow doc.",
      prompt: "Write a content brief for an article about …",
    },
    {
      id: "carousel",
      icon: "GalleryHorizontal",
      title: "Build a carousel",
      detail: "Writes the slides and renders them in your brand. Asks before making images.",
      prompt: "Build a LinkedIn carousel about …",
    },
    {
      id: "not-indexed",
      icon: "SearchX",
      title: "Check pages Google hasn't indexed",
      detail: "Inspects new pages with URL Inspection. Asks before using the quota.",
      prompt: "Which of my newer pages aren't indexed by Google yet, and why?",
    },
    {
      id: "llms",
      icon: "FileCode",
      title: "Make llms.txt",
      detail: "Writes an llms.txt from your site's pages for AI assistants to read.",
      prompt: site ? `Generate an llms.txt file for ${site}.` : "Generate an llms.txt file for …",
    },
    {
      id: "plan-week",
      icon: "CalendarDays",
      title: "Plan my week in the planner",
      detail: "Puts notes and checklists on your Planner's days. Free.",
      prompt: "Plan my week in the planner: …",
    },
    // The assistants side by side (ai_responses; Google AI Mode the fifth). Eight openers, so the empty chat's
    // two-column grid has no lone card on its last row.
    {
      id: "ai-answers",
      icon: "MessageSquareText",
      title: "Compare AI answers about my brand",
      detail: "Asks ChatGPT, Gemini, Claude, Perplexity and Google AI Mode side by side. Asks before it spends money.",
      prompt: site
        ? `Compare what ChatGPT, Gemini, Claude, Perplexity and Google AI Mode say about ${site}: does each one name or cite it?`
        : "Compare what ChatGPT, Gemini, Claude, Perplexity and Google AI Mode say about …",
    },
  ];
}

/** A prompt to finish goes into the composer with its ellipsis turned into a space. */
export const isOpenPrompt = (prompt: string): boolean => prompt.endsWith("…");
export const openPromptText = (prompt: string): string => prompt.replace(/\s*…$/, " ");
