import { iconType } from "@/lib/site-icons/image";

export const MAX_PICTURE_BYTES = 6_000_000;

/** What a picture's bytes really are, whatever its website called them, or null when they aren't a picture we show. */
export function pictureType(buf: Buffer): string | null {
  if (buf.length < 16 || buf.length > MAX_PICTURE_BYTES) return null;
  if (buf.subarray(4, 8).toString("latin1") === "ftyp" && /^(avif|avis)$/.test(buf.subarray(8, 12).toString("latin1"))) return "image/avif";
  // iconType has a size limit of its own, for icons. Its checks need only the start, but an SVG is checked in full.
  const type = iconType(buf.length > 100_000 ? buf.subarray(0, 100_000) : buf);
  return type === "image/x-icon" ? null : type;
}
