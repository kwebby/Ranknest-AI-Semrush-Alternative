/**
 * The one way an audit target becomes a domain key, and the settings profile kept per key.
 * The page uses the key for the target it posts, History and the settings profile; the server
 * uses it for the job, its dedupe and the saved run. Both sides import it from here, so their
 * keys can't drift apart.
 *
 * Isomorphic: no server-only imports, so the client bundle can use it.
 */

/**
 * " HTTPS://www.Example.com/x?y" → "example.com". Accepts URLs, bare hostnames and
 * `sc-domain:` properties.
 *
 * Trim comes first and every pattern ignores case: a pasted value with a leading space, or an
 * upper-case scheme, used to skip the scheme strip and come out as "https:", which then got
 * crawled as a host.
 */
export function normalizeDomain(input: string): string {
  return input
    .trim()
    .replace(/^sc-domain:/i, "")
    .replace(/^https?:\/\//i, "")
    .replace(/[/?#].*$/, "")
    .replace(/^www\./i, "")
    .trim()
    .toLowerCase();
}

/**
 * A settings profile on screen: a config and the domain it was loaded for, held as one value.
 *
 * The audit page keeps one per-domain settings profile in localStorage. It used to save from an
 * effect keyed on the domain, and React runs a child's effects before its parent's, so changing
 * the target wrote the old domain's config under the new domain before the new one was loaded.
 * Holding the pair together means a config can only ever be saved under its own domain.
 */
export interface DomainProfile<T> {
  domain: string;
  config: T;
  /** Changed by the user since it was loaded. Opening a profile alone never writes it back. */
  edited: boolean;
}

/** The profile for a newly chosen domain, read through `load`. */
export function openProfile<T>(domain: string, load: (domain: string) => T): DomainProfile<T> {
  return { domain, config: load(domain), edited: false };
}

/**
 * Apply an edit to the profile's own config. Takes a value or a functional update, like a
 * setState dispatch, and is pure so it can run inside one: switches flipped in the same tick
 * each build on the previous result instead of a stale copy.
 */
export function editProfile<T extends object>(
  prev: DomainProfile<T>,
  next: T | ((current: T) => T),
): DomainProfile<T> {
  return {
    domain: prev.domain,
    config: typeof next === "function" ? next(prev.config) : next,
    edited: true,
  };
}

/** What to write back for this profile: nothing until the user edits it, and never without a domain. */
export function profileToSave<T>(profile: DomainProfile<T>): { domain: string; config: T } | null {
  return profile.domain && profile.edited ? { domain: profile.domain, config: profile.config } : null;
}
