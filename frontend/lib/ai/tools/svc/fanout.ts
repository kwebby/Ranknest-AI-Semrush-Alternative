/**
 * The app services the "fanout" tool calls — spread into the one services() table (../services.ts)
 * so tests stub them like every other service. Each is the very function the Query Fan-Out pages'
 * routes call (app/api/geo/query-fan-out/*), in-process.
 *
 * Server-only.
 */

import { marketFor, siteRows } from "@/lib/geo/fanout/analyze";
import { keywordView } from "@/lib/geo/fanout/runs";
import { quoteFanout, runFanout } from "@/lib/geo/fanout/service";

export const FANOUT_SERVICES = {
  /** Every fan-out query of the Brain, with tracking and coverage (runs the one-time backfill). Free. */
  fanoutRows: siteRows,
  /** The market the property's AI Visibility checks use. */
  fanoutMarket: marketFor,
  /** Everything saved for one keyword: its dated lookups and the searches seen elsewhere. Free. */
  fanoutKeywordView: keywordView,
  /** The price card for the engines asked. Free. */
  fanoutQuote: quoteFanout,
  /** Ask the approved engines for one keyword (re-priced on the server; refused on a price change). */
  fanoutRun: runFanout,
};
