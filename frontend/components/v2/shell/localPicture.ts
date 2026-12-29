import { isAppPath } from "@/lib/http/appPath";

/**
 * A picture's address, only when it's a file from this app or an image held in the address itself.
 * Anything else gives null, so nothing is ever loaded from another site (a profile photo's address
 * is often on the web). Show the person's first letter instead.
 */
export function localPicture(src: string | null | undefined): string | null {
  if (!src) return null;
  return isAppPath(src) || /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(src) ? src : null;
}
