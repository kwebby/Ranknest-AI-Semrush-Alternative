/**
 * The app services the "competitive" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process:
 *  - the Backlink Analyzer's tables, page-level gap and side-by-side compare (/api/backlinks/table,
 *    /api/backlinks/gap) — the overview and the domain gap are ./research.ts's;
 *  - Competitor Analysis' tables, page drill-down and compare (/api/domain/table, /page-keywords,
 *    /compare);
 *  - the SERP Analyzer's AI read (/api/serp/analyze);
 *  - the Internal Links page's AI auto-linker: the knowledge-base search and the completion it runs
 *    per paragraph (/api/internal-links/autolink), and the public-only page reader fetch_url uses;
 *  - the Export menu's Google Sheets export (/api/gsc/export/sheets) and which Google account it
 *    writes to.
 *
 * Server-only.
 */

import { activeConfig, complete, isReasoningModel } from "@/lib/ai/provider";
import { backlinksCompare, backlinksTable } from "@/lib/backlinks/service";
import { compareDomains, domainTable, pageKeywords } from "@/lib/domain/service";
import { fetchPage } from "@/lib/kb/fetch";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";
import { analyzeSerpReport } from "@/lib/serp/analyze";

export const COMPETITIVE_SERVICES = {
  // DataForSEO lookups (each tool asks before it spends)
  backlinksTable,
  backlinksCompare,
  domainTable,
  pageKeywords,
  compareDomains,

  // the AI read of a SERP (three completions on the user's AI model)
  analyzeSerpReport,

  // the AI auto-linker
  /** The chat property's knowledge base: candidate pages for one paragraph (embeds the query, as search_knowledge_base does). */
  autolinkSearch: searchKnowledgeBase,
  /** One completion on the user's AI model, per paragraph. */
  autolinkComplete: complete,
  /** Is that model a reasoning one? It needs a bigger answer budget (lib/internal-links/autolink autolinkMaxTokens). */
  autolinkReasoning: async (): Promise<boolean> => {
    const cfg = await activeConfig().catch(() => null);
    return !!cfg && isReasoningModel(cfg.model);
  },
  /** Read an article: public addresses only, every redirect checked (lib/kb/fetch, as fetch_url). */
  autolinkFetchPage: fetchPage,

  // Google Sheets
  /** POST /api/gsc/export/sheets' own call: a new spreadsheet in the connected Google account's Drive. */
  exportToSheet: async (...args: Parameters<typeof import("@/lib/gsc/service").exportToSheet>) =>
    (await import("@/lib/gsc/service")).exportToSheet(...args),
  /**
   * Which Google account a Sheets export would write to: connected (a usable token), the account's
   * email when it was read at sign-in, and whether the granted scopes include Sheets (null when the
   * token does not say). Only these leave; the token never does.
   */
  sheetsAccount: async (): Promise<{ connected: boolean; email: string | null; sheets: boolean | null }> => {
    const [{ isConnected }, { readTokens }] = await Promise.all([import("@/lib/gsc/service"), import("@/lib/gsc/store")]);
    const connected = await isConnected().catch(() => false);
    const tokens = await readTokens().catch(() => null);
    const scope = tokens?.scope;
    return {
      connected,
      email: tokens?.email ?? null,
      sheets: typeof scope === "string" && scope ? scope.includes("/auth/spreadsheets") : null,
    };
  },
};
