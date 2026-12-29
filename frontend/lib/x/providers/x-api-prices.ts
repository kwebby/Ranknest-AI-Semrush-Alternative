import type { XReading } from "../shapes";

/**
 * X's prices in US dollars, for whatever its API sends: https://docs.x.com/x-api/getting-started/pricing.
 * X can change them, and this is the only place they're written down. Errors and "not found" cost nothing.
 * Client-safe: Settings shows them beside the token.
 */
export const X_API_READING: XReading = {
  prices: { profile: 0.01, post: 0.005, author: 0.01, trends: 0.01, request: 0 },
  pages: { minPosts: 5, minSearch: 10, max: 100 },
  needsUser: true,
};
