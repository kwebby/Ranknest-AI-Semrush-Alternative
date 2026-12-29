/**
 * How a Google row and a Bing row are recognised as the same query or page:
 *
 *   queries  lower case, trimmed, runs of spaces made one ("Best  Tents " = "best tents")
 *   pages    the URL without its protocol, a leading "www.", any "#…", user info, a default port and a
 *            trailing slash, with the host (only) in lower case. In detail:
 *              - "//example.com/a" (protocol-relative) is example.com/a
 *              - an empty path is "/" ("example.com?x" = "example.com/?x"), and a trailing slash goes
 *                whether or not a query string follows ("/a/?x=1" = "/a?x=1" = "/a?x=1#top")
 *              - ":443" and ":80" go (another port stays: example.com:8080 is another site), and so does
 *                "user:pass@"
 *              - percent-encoding is decoded where it's valid UTF-8 ("caf%C3%A9" = "café"); a broken
 *                sequence stays as it is, and so do the escapes that would change what the URL means
 *                (%2F "/", %3F "?", %23 "#", %25 "%", %26 "&", %3D "=", %2B "+"), written in capitals
 *              - tracking parameters are dropped: TRACKING_PARAMS below (utm_* and the click ids). `ref`
 *                is kept: on many sites it picks a branch, a product or a page
 *              - the other parameters are sorted, so their order doesn't matter
 *
 * The path keeps its case: /A and /a are different pages on most servers.
 *
 * Pure: client-safe (report pages use them to find a row's engine split).
 */

export function queryKey(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Parameters that only say where a visit came from, never which page it is: Google Analytics' utm_*
 * (any of them), Google Ads' gclid / gbraid / wbraid and DoubleClick's dclid, Facebook's fbclid,
 * Microsoft Ads' msclkid, Mailchimp's mc_cid / mc_eid, Google's cross-domain _ga / _gl, Yandex's yclid
 * and Instagram's igshid. Matched without regard to case.
 */
export const TRACKING_PARAMS: readonly string[] = ["utm_*", "gclid", "gbraid", "wbraid", "dclid", "fbclid", "msclkid", "mc_cid", "mc_eid", "_ga", "_gl", "yclid", "igshid"];

const TRACKING = new Set(TRACKING_PARAMS.filter((p) => !p.endsWith("*")));
const isTracking = (name: string): boolean => {
  const n = name.toLowerCase();
  return n.startsWith("utm_") || TRACKING.has(n);
};

/** Escapes kept as they are, because decoding them would change the URL's structure. */
const KEEP_ESCAPED = new Set(["2F", "3F", "23", "25", "26", "3D", "2B"]);

/** Bytes per UTF-8 character from its first byte (0 for a byte that can't start one). */
const utf8Length = (b: number): number => (b < 0x80 ? 1 : b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 0);

/**
 * Decodes every run of %XX that is valid UTF-8, one character at a time; a broken sequence, and the
 * structural escapes (KEEP_ESCAPED), stay encoded, in capitals. Never throws.
 */
export function decodeSafely(text: string): string {
  return text.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => {
    const hex = run.match(/%[0-9a-fA-F]{2}/g)!.map((h) => h.slice(1).toUpperCase());
    let out = "";
    for (let i = 0; i < hex.length; ) {
      const len = utf8Length(parseInt(hex[i], 16));
      if (len === 1 && KEEP_ESCAPED.has(hex[i])) {
        out += `%${hex[i]}`;
        i += 1;
        continue;
      }
      if (len && i + len <= hex.length) {
        try {
          const ch = decodeURIComponent(hex.slice(i, i + len).map((h) => `%${h}`).join(""));
          // A control character is no clearer decoded.
          if (!/[\u0000-\u001f\u007f]/.test(ch)) {
            out += ch;
            i += len;
            continue;
          }
        } catch {
          /* not valid UTF-8: kept below */
        }
      }
      out += `%${hex[i]}`;
      i += 1;
    }
    return out;
  });
}

/** "a=1&utm_source=x&b=2&a=0" → "a=0&a=1&b=2": tracking dropped, the rest decoded safely and sorted. */
function queryPart(query: string): string {
  const pairs: string[] = [];
  for (const raw of query.split("&")) {
    if (!raw) continue;
    const eq = raw.indexOf("=");
    const name = decodeSafely(eq < 0 ? raw : raw.slice(0, eq));
    if (!name || isTracking(name)) continue;
    pairs.push(eq < 0 ? name : `${name}=${decodeSafely(raw.slice(eq + 1))}`);
  }
  return pairs.sort().join("&");
}

export function pageKey(url: string): string {
  let rest = url.trim().replace(/#.*$/, "");
  let scheme = "";
  const withScheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(rest);
  if (withScheme) {
    scheme = withScheme[1].toLowerCase();
    rest = rest.slice(withScheme[0].length);
  } else if (rest.startsWith("//")) {
    rest = rest.slice(2);
  } else if (rest.startsWith("/")) {
    // A bare path has no host.
    rest = rest.replace(/^\/+/, "/");
    const q = rest.indexOf("?");
    const path = decodeSafely(q < 0 ? rest : rest.slice(0, q)).replace(/\/+$/, "");
    const query = q < 0 ? "" : queryPart(rest.slice(q + 1));
    return path + (query ? `?${query}` : "");
  }
  // The authority ends at the first "/" or "?".
  const end = rest.search(/[/?]/);
  let authority = end < 0 ? rest : rest.slice(0, end);
  const after = end < 0 ? "" : rest.slice(end);
  authority = authority.slice(authority.lastIndexOf("@") + 1).toLowerCase();
  const port = /:(\d*)$/.exec(authority);
  let host = port ? authority.slice(0, port.index) : authority;
  host = host.replace(/\.$/, "").replace(/^www\./, "");
  const portNo = port?.[1] ?? "";
  const defaultPort = portNo === "" || (portNo === "443" && scheme !== "http") || (portNo === "80" && scheme !== "https");
  if (!defaultPort) host += `:${Number(portNo)}`;

  const q = after.indexOf("?");
  // An empty path is "/", and the trailing slash goes, with or without a query string after it.
  const path = decodeSafely(q < 0 ? after : after.slice(0, q)).replace(/\/+$/, "");
  const query = q < 0 ? "" : queryPart(after.slice(q + 1));
  return host + path + (query ? `?${query}` : "");
}

/** The key of one query's page, for a report that lists pages per query (cannibalization). */
export const queryPageKey = (query: string, page: string): string => `${queryKey(query)}\t${pageKey(page)}`;
