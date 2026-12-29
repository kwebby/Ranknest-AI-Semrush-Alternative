/**
 * The app services the "creative" tools call — spread into the one services() table (../services.ts)
 * so tests can stub them with setToolServiceOverrides like every other service. Each entry is the
 * very function the matching page or route calls, in-process:
 *   - carousels: PUT /api/carousels/<id> refreshes the Brain with recordCarousel; the slide images
 *     are read the way the LinkedIn PDF and the editor's ZIP read them (resolveImage); a PDF source
 *     is stored where POST /api/carousels/upload stores one (saveCarouselFile);
 *   - Thumb AI: POST /api/thumbs/variant replaces one variant in place (replaceVariant); GET
 *     /api/thumbs/discover runs discoverThumbnails; POST /api/thumbs/templates mirrors each picked
 *     thumbnail (mirrorRemoteImage) and saves it (saveThumbTemplate);
 *   - the Library: registerLibraryFile, as every maker of a Library file calls it.
 * The one read written here (creativeCarouselPdfs) is prefixed with the family's name, so a spread
 * can never swap it for another family's.
 *
 * Server-only.
 */

import { recordCarousel } from "@/lib/brain/activity";
import { resolveImage, saveCarouselFile } from "@/lib/carousels/files";
import { pg } from "@/lib/db/pg";
import { registerLibraryFile } from "@/lib/library/store";
import { discoverThumbnails } from "@/lib/thumbs/discover";
import { mirrorRemoteImage } from "@/lib/thumbs/files";
import { replaceVariant } from "@/lib/thumbs/projects-store";
import { saveThumbTemplate } from "@/lib/thumbs/templates-store";

/**
 * How many LinkedIn PDFs of this carousel the Brain `scope` holds in its Library (live items the
 * export filed: source_kind "carousel", kind "pdf"). carousel_repaint prints a fresh one after a
 * repaint only when there was one, or when the user asks. 0 without a database.
 */
async function creativeCarouselPdfs(carouselId: string, scope: string): Promise<number> {
  const db = await pg().catch(() => null);
  if (!db) return 0;
  try {
    const { rows } = await db.query<{ n: number | string }>(
      `SELECT count(*)::int AS n FROM library_items
        WHERE scope = $1 AND source_kind = 'carousel' AND source_id = $2 AND kind = 'pdf' AND deleted_at IS NULL`,
      [scope, carouselId],
    );
    return Number(rows[0]?.n ?? 0);
  } catch {
    return 0;
  }
}

export const CREATIVE_SERVICES = {
  // carousels
  recordCarousel,
  /** A slide image's bytes, whichever store it lives in (generated, an OpenRouter result, an upload). */
  readCarouselImage: resolveImage,
  saveCarouselFile,
  creativeCarouselPdfs,
  registerLibraryFile,
  // Thumb AI
  replaceThumbVariant: replaceVariant,
  discoverThumbnails,
  mirrorThumbImage: mirrorRemoteImage,
  saveThumbTemplate,
};
