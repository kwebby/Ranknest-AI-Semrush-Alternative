import { zipSync } from "fflate";
import type { EditorDoc } from "@/lib/carousels/useCarousels";
import { ownPicture } from "./parts";

/**
 * Downloads every painted slide as a ZIP, put together on this computer: 01-hook.png, 02-body.png …
 * They aren't compressed again (level 0), because pictures already are. Returns how many it holds.
 *
 * SAFETY: only the app's own saved pictures are read (ownPicture). A slide's address is saved data, and
 * asking for any other address in the app could start a paid search.
 */
export async function downloadZip(doc: Pick<EditorDoc, "title" | "slides">): Promise<number> {
  const files: Record<string, Uint8Array> = {};
  let count = 0;
  for (const slide of doc.slides) {
    const src = ownPicture(slide.imageUrl);
    if (!src) continue;
    try {
      const res = await fetch(src);
      files[`${String(++count).padStart(2, "0")}-${slide.role}.png`] = new Uint8Array(
        await res.arrayBuffer(),
      );
    } catch {}
  }
  if (!count) return 0;

  const zipped = zipSync(files, { level: 0 });
  const name = `${(doc.title || "carousel").replace(/[^\w]+/g, "-").toLowerCase()}.zip`;
  const blob = new Blob([zipped], { type: "application/zip" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return Object.keys(files).length;
}
