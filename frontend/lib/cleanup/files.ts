/**
 * The folders cleanup may delete files from, and how each one names and removes its files.
 *
 * Each store deletes through its own module's helper, which re-checks the name against the
 * pattern that module writes — a file whose name the store could not have produced (a Finder
 * .DS_Store, something a user dropped in by hand) is never touched. The patterns below mirror
 * those helpers so a preview counts exactly what a run can delete.
 *
 * Server-only.
 */

import path from "node:path";
import { dataDir, isInside } from "@/lib/backup/paths";
import { carouselImagesDir, deleteCarouselImage } from "@/lib/ai/image";
import { carouselFilesDir, deleteCarouselFile } from "@/lib/carousels/files";
import { deleteThumbFile, thumbFilesDir } from "@/lib/thumbs/files";
import { deleteAssetFileIfUnused, xAssetsDir } from "@/lib/x/assets";
import { deleteLibraryFileIfUnused, libraryDir } from "@/lib/library/files";
import { listFiles, pruneEmptyDirs } from "./fsutil";
import type { FileRefs } from "./refs";

export interface FileStore {
  id: "carousel-images" | "carousel-files" | "thumb-files" | "x-assets" | "library";
  label: string;
  /** Relative to the data folder (the FILE_AREAS rel). */
  rel: string;
  /** The folder the owning module reads and deletes in — listing uses the same one. */
  dir(): string;
  /** Mirrors the owning module's name check (see each helper). */
  valid: RegExp;
  remove(name: string): Promise<boolean>;
  /** carousel-files/<shortcode>/…: a template's slides, kept or deleted as one folder. */
  grouped?: boolean;
}

export const FILE_STORES: FileStore[] = [
  // lib/ai/image.ts IMG_NAME_RE
  {
    id: "carousel-images",
    label: "Carousel image",
    rel: "carousel-images",
    dir: carouselImagesDir,
    valid: /^[a-f0-9-]+\.png$/i,
    remove: deleteCarouselImage,
  },
  // lib/carousels/files.ts NAME_RE
  {
    id: "carousel-files",
    label: "Carousel upload",
    rel: "carousel-files",
    dir: carouselFilesDir,
    valid: /^[A-Za-z0-9_-]{1,64}(\/[A-Za-z0-9_-]{1,64})?\.[A-Za-z0-9]{1,5}$/,
    remove: deleteCarouselFile,
    grouped: true,
  },
  // lib/thumbs/files.ts NAME_RE
  {
    id: "thumb-files",
    label: "Thumbnail image",
    rel: "thumb-files",
    dir: thumbFilesDir,
    valid: /^(?:[A-Za-z0-9_-]{1,64}\/)?[A-Za-z0-9_-]{1,80}\.[a-z0-9]{1,5}$/,
    remove: deleteThumbFile,
  },
  // lib/x/assets.ts content-addressed names
  {
    id: "x-assets",
    label: "X Master file",
    rel: "x-master/assets",
    dir: xAssetsDir,
    valid: /^[a-f0-9]{64}\.[a-z0-9]{1,8}$/,
    remove: deleteAssetFileIfUnused,
  },
  // lib/library/files.ts: <yyyy-mm>/<sha256>.<ext>, content-addressed like X Master files. Its
  // rows carry the file's /api/library/file?name= URL (and a cover's), which is how refs.ts sees
  // a file in use; the remove helper re-checks library_items itself and never deletes a file a
  // live item or a pending sidecar (library/.pending, which this pattern never matches) still needs.
  {
    id: "library",
    label: "Library file",
    rel: "library",
    dir: libraryDir,
    valid: /^\d{4}-(?:0[1-9]|1[0-2])\/[a-f0-9]{64}\.[a-z0-9]{1,8}$/,
    remove: deleteLibraryFileIfUnused,
  },
];

export interface StoredFile {
  store: FileStore;
  /** Relative to the store folder, forward slashes — the same form a `name=` reference takes. */
  name: string;
  abs: string;
  size: number;
  mtimeMs: number;
}

export function storeDir(store: FileStore): string {
  return path.resolve(store.dir());
}

/**
 * A store whose folder is not inside the data folder is never touched. Only a dev server started
 * without SEOFY_DATA_DIR gets here (the stores then fall back to <cwd>/.data).
 */
function usable(store: FileStore): boolean {
  const dir = storeDir(store);
  return isInside(dataDir(), dir) && path.resolve(dataDir()) !== dir;
}

/** Every file a store could have written (names it would not write are left out entirely). */
export async function listStoreFiles(stores: FileStore[] = FILE_STORES): Promise<StoredFile[]> {
  const out: StoredFile[] = [];
  for (const store of stores) {
    if (!usable(store)) continue;
    for (const f of await listFiles(storeDir(store))) {
      if (!store.valid.test(f.rel)) continue;
      out.push({ store, name: f.rel, abs: f.abs, size: f.size, mtimeMs: f.mtimeMs });
    }
  }
  return out;
}

/** Whether anything in the database still needs this file. */
export function isReferenced(file: StoredFile, refs: FileRefs): boolean {
  if (refs.names.has(file.name)) return true;
  if (file.store.grouped) {
    const slash = file.name.indexOf("/");
    if (slash > 0 && refs.groups.has(file.name.slice(0, slash))) return true;
  }
  return false;
}

/** Delete one file through its store's own helper — only ever inside the data folder. */
export async function removeStoredFile(file: StoredFile): Promise<boolean> {
  if (!usable(file.store) || !isInside(storeDir(file.store), path.join(storeDir(file.store), ...file.name.split("/")))) return false;
  return file.store.remove(file.name);
}

/** Tidy the sub-folders deletions left empty (carousel-files/<shortcode>/, thumb-files/generated/…). */
export async function tidyStores(stores: FileStore[] = FILE_STORES): Promise<void> {
  for (const store of stores) if (usable(store)) await pruneEmptyDirs(storeDir(store)).catch(() => undefined);
}
