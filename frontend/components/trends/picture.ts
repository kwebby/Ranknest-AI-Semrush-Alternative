import { pictureUrl } from "@/lib/pictures/url";

/**
 * A story's, post's or video's picture. One on the web comes through the app (lib/pictures/url), so the page
 * never contacts another site. Null when there's nothing to show, so the card shows its plain stand-in.
 * These come from news, X, YouTube and feeds, never from an AI. Use the result only as an <img src>.
 */
export const trendPicture = (src: string | null | undefined): string | null => pictureUrl(src);
