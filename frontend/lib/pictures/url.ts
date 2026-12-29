import { siteHost } from "@/lib/site-icons/host";
import { withKey } from "./key";
import { savedPicture } from "./saved";

const IN_THE_ADDRESS = /^data:image\/(?:png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i;
const MAX_ADDRESS = 2048;

/**
 * Where to load a picture from, so the page never contacts another website. A picture on the web comes
 * through this app (app/api/picture), so its website doesn't get the user's cookies, or know which page
 * they're on. Only this function can make an address that route accepts (lib/pictures/key). The app's own
 * files (lib/pictures/saved) come back as their path, and no other address in the app is ever used.
 * Null when there's nothing safe to show: use your stand-in then, and for `onError`. On the server it's
 * always null for pictures on the web, which appear once the page is running.
 * The result is for <img src> and CSS background-image only. An SVG can't run anything there.
 *
 * `untrusted`: REQUIRED wherever an AI that can read the user's data chose the address (AI chat, the mini
 * chat, Brain, AI Flow, AI analyses). Pictures on the web aren't shown then: the address could carry private
 * text out. Pictures in search results, news, videos, products and feeds are fine without it.
 */
export function pictureUrl(src: string | null | undefined, opts: { untrusted?: boolean } = {}): string | null {
  const raw = (src ?? "").trim();
  if (!raw) return null;
  if (IN_THE_ADDRESS.test(raw) || /^blob:/i.test(raw)) return raw;
  const saved = savedPicture(raw);
  if (saved) return saved;
  if (opts.untrusted || !/^(https?:)?\/\//i.test(raw)) return null;
  let url: string;
  try {
    // Written the standard way: spaces and other characters encoded, and no "#part".
    const u = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
    u.hash = "";
    url = u.toString();
  } catch {
    return null;
  }
  return url.length <= MAX_ADDRESS && siteHost(url) ? withKey(`/api/picture?u=${encodeURIComponent(url)}`) : null;
}
