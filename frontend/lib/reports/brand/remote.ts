/**
 * Fetching a file a crawled page named (a Brand Voice logo) without letting that page aim the
 * server at the machine it runs on or the user's own network.
 *
 * A Brand Voice profile is built from crawled pages, so its logo URL is the crawled site's to
 * choose. The guard itself — public addresses only, checked on the URL and again on the socket,
 * every redirect followed by hand and checked the same way, one deadline and a byte cap — lives in
 * lib/http/publicUrl, shared with AI chat's fetch_url, the knowledge base's page fetch and web
 * search. This module keeps the names the report code and its tests already use.
 *
 * Server-only.
 */

export { fetchPublicBytes, isPublicAddress, publicHttpUrl, type AddressCheck, type Resolver } from "@/lib/http/publicUrl";
