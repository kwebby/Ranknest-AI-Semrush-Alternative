/**
 * The Local section's shared shapes. Client-safe: no server imports.
 *
 * A business belongs to one Search Console property (the sidebar's picker), the way an X Master profile
 * does. Its paid work is kept as runs (table `local_runs`): one row per grid scan, review pull, keyword
 * gap check or AI check, with the data that work bought.
 */

/** A place as Google Maps shows it. Built from DataForSEO's maps_search, business_listing and google_business_info items. */
export interface Place {
  /** Google's customer id: the one id every DataForSEO endpoint shares, so places are matched by it. */
  cid: string;
  placeId: string | null;
  name: string;
  category: string | null;
  categories: string[];
  address: string | null;
  /** City, region and country as Google gives them, when it does. */
  city: string | null;
  region: string | null;
  countryCode: string | null;
  lat: number | null;
  lng: number | null;
  rating: number | null;
  reviews: number | null;
  phone: string | null;
  url: string | null;
  domain: string | null;
  claimed: boolean | null;
  photos: number | null;
  priceLevel: string | null;
  /** "Open ⋅ Closes 6 PM" and the like, as shown. */
  openNow: string | null;
}

export interface LocalBusiness extends Place {
  id: string;
  /** The Search Console property it belongs to. */
  property: string;
  /** Where DataForSEO searches from for this business ("Austin,Texas,United States"), when known. */
  locationName: string | null;
  /** The keywords the user follows for it. */
  keywords: string[];
  /** The competitors the user chose to follow (cids), on top of the ones found by scans. */
  watched: string[];
  /** The questions AI visibility asks for this business (tracked: every question asked is kept here). */
  prompts: string[];
  createdAt: string;
  updatedAt: string;
}

/** What can be changed after a business is added. */
export type BusinessPatch = Partial<Pick<LocalBusiness, "name" | "keywords" | "watched" | "prompts" | "locationName" | "url" | "domain" | "phone" | "category">>;

export type LocalRunKind = "grid" | "spot" | "neighbours" | "gaps" | "ai" | "reviews" | "info";

/**
 * running      being bought or collected now
 * done         finished; `data` has what was bought
 * failed       ended without a usable result; `note` says why
 * interrupted  the app stopped while it ran. Live work in flight may have been charged; queued tasks
 *              already posted can be collected for free (the runner of that kind decides)
 */
export type LocalRunStatus = "running" | "done" | "failed" | "interrupted";

export interface LocalRun<T = unknown> {
  id: string;
  businessId: string;
  kind: LocalRunKind;
  /** The keyword, prompt set or other short name shown in lists. */
  label: string;
  status: LocalRunStatus;
  /** What DataForSEO reported charging, in USD. Null until known. */
  cost: number | null;
  data: T;
  note: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/** A run without its data, for lists. */
export type LocalRunSummary = Omit<LocalRun, "data"> & { summary: Record<string, unknown> | null };

/**
 * How a paid action is asked about and approved. The page asks the server for the price first, shows it,
 * and sends the same order back with the price the user approved. The server works the price out
 * again and refuses (409, `price_changed`) when it's higher, and refuses (402, `balance_short`) when the
 * DataForSEO balance can't cover it.
 */
export interface PriceQuote {
  /** USD, list price, rounded up to the cent's hundredth. */
  price: number;
  /** One line per thing bought: "49 Google Maps searches, Live". */
  lines: string[];
  /** Where the prices were read. */
  checked: string;
}
