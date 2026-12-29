/**
 * Adding a file, a page or pasted text to a profile's brain (POST /api/x/assets), and reading a file for
 * the composer (POST /api/x/extract). Each is a paid job (lib/x/paid): an AI describes a picture, and
 * embeddings cost money too. Something that's already all in the brain isn't paid for again.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { analyzeImages } from "@/lib/ai/vision";
import { recordXAsset } from "@/lib/brain/x-activity";
import { fetchPage } from "@/lib/kb/fetch";
import { assetBySha, inBrain, indexAssetText, readAssetFile, setAssetStatus, upsertAsset, type AssetKind } from "@/lib/x/assets";
import { PaidError, type Answer, type Pay } from "@/lib/x/paid";

/**
 * Screenshots, charts and text-over-image cards dominate what people save, and those are the
 * worst case for an image embedding and the best case for a VLM. Transcribing the text verbatim
 * is what makes the lexical arm of retrieval fire on the exact phrase later.
 */
const CAPTION_SYSTEM =
  "You describe images so they can be found again by search. Be literal and complete.";
const CAPTION_PROMPT = [
  "Describe this image in labelled sections:",
  "1. What is literally shown.",
  "2. ALL text visible in the image, transcribed verbatim.",
  "3. Any chart or table data, read out as numbers.",
  "4. Visual style and mood.",
  "5. What claim or point this image would support in a post.",
].join("\n");

/** An AI's description of a picture. One with nothing in it isn't kept, so it can be asked for again. */
const describe = (pay: Pay, system: string, prompt: string, dataUri: string): Promise<string> =>
  pay.buy("caption", async () => {
    const caption = await analyzeImages(system, prompt, [dataUri]).catch((err: Error) => { throw new Unreadable(err.message.slice(0, 200)); });
    if (!caption.trim()) throw new Unreadable("The vision model returned nothing for this image.");
    return caption;
  });

/** Reads a picture's words for the composer. Its other files are read for free, without a job. */
export async function readPictureWork(name: string, dataUri: string, pay: Pay): Promise<Answer> {
  const text = await describe(
    pay,
    "You describe images so they can be written about. Be literal and complete.",
    "Describe what is shown, then transcribe ALL text in the image verbatim, then read out any chart or table data as numbers.",
    dataUri,
  ).catch((err: unknown) => {
    if (!(err instanceof Unreadable)) throw err;
    throw new PaidError(502, "extract_failed", err.message);
  });
  return ok({ name, kind: "image", text });
}

export type SourceInput =
  | { from: "file"; sha: string; fileName: string; name: string; kind: AssetKind; bytes: number }
  | { from: "url"; url: string; label: string | null }
  | { from: "text"; text: string; label: string | null };

export const shaOf = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
const ok = (body: Record<string, unknown>): Answer => ({ status: 200, body });
const ALREADY = "This is already in your brain, so nothing was paid for.";

/** Nothing to buy: the same file or text, all in the brain already. */
async function already(property: string, sha: string, contentHash: string | null): Promise<Answer | null> {
  const asset = await assetBySha(property, sha);
  if (asset?.status !== "ready" || !asset.kbUrl) return null;
  const there = await inBrain(property, asset.kbUrl, contentHash);
  return there ? ok({ asset, ok: true, chunks: there.chunks, note: ALREADY }) : null;
}

/** Adds one to the brain. If that fails, it's listed as failed, and never left as if it were still going. */
async function add(
  property: string,
  about: Parameters<typeof upsertAsset>[0],
  read: () => Promise<{ title: string; markdown: string; derivation: Record<string, unknown> }>,
  pay: Pay,
): Promise<Answer> {
  const asset = await upsertAsset(about);
  if (!asset) throw new Error("the source couldn't be saved");
  await setAssetStatus(asset.id, "indexing");
  try {
    const res = await indexAssetText({ property, assetId: asset.id, kind: about.kind, sourceRef: about.sha256, ...(await read()), embed: pay.embed });
    if (res.ok) recordXAsset({ ...asset, status: "ready" });
    return ok({ asset: { ...asset, status: res.ok ? "ready" : "failed" }, ...res });
  } catch (err) {
    const message = (err as Error).message.slice(0, 200);
    await setAssetStatus(asset.id, "failed", { error: message }).catch(() => undefined);
    // What's wrong with the source itself is the answer. Anything else stops the job, with what it bought.
    if (err instanceof Unreadable) return ok({ asset, ok: false, message });
    throw err;
  }
}

export async function sourceWork(property: string, input: SourceInput, pay: Pay): Promise<Answer> {
  const at = new Date().toISOString();
  if (input.from === "file") {
    const { sha, fileName, name, kind, bytes } = input;
    const have = await already(property, sha, null);
    if (have) return have;
    const buf = await readAssetFile(fileName);
    if (!buf) throw new PaidError(410, "file_gone", "That file isn't here any more, so nothing was added. Choose it again.");
    return add(property, { property, kind, label: name, fileName, sha256: sha, bytes }, async () => {
      const { title, markdown, method } = await extractFile(kind, buf, name, pay);
      return { title, markdown, derivation: { method, file: name, at } };
    }, pay);
  }

  if (input.from === "url") {
    const { url } = input;
    const sha = shaOf(url.toLowerCase());
    const page = await fetchPage(url);
    const failed = page && page.statusCode >= 400;
    const markdown = failed ? "" : (page?.markdown ?? "").trim();
    // The page may have changed. If it hasn't, its vectors are still right.
    const have = markdown ? await already(property, sha, shaOf(markdown)) : null;
    if (have) return have;
    return add(property, { property, kind: "url", label: input.label ?? url, sourceUrl: url, sha256: sha }, async () => {
      if (failed) throw new Unreadable(`That page answered with an error (${page.statusCode}).`);
      if (!markdown) throw new Unreadable("Nothing readable at that URL.");
      return { title: page!.title || url, markdown, derivation: { method: "crawl", url, at } };
    }, pay);
  }

  const { text } = input;
  const sha = shaOf(text);
  const have = await already(property, sha, sha);
  if (have) return have;
  const label = input.label ?? `${text.slice(0, 48).replace(/\s+/g, " ")}…`;
  return add(property, { property, kind: "text", label, sha256: sha, bytes: text.length }, async () => ({ title: label, markdown: text, derivation: { method: "paste", at } }), pay);
}

/** What's wrong is the file itself, and trying again won't help. */
class Unreadable extends Error {}

async function extractFile(
  kind: AssetKind,
  buf: Buffer,
  originalName: string,
  pay: Pay,
): Promise<{ title: string; markdown: string; method: string }> {
  if (kind === "text" || kind === "doc") {
    return { title: originalName, markdown: buf.toString("utf8"), method: "utf8" };
  }

  if (kind === "pdf") {
    // unpdf is already a dependency and needs no native build, which matters because every
    // native binary added here has to survive Developer ID signing + Apple notarization.
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text, totalPages } = await extractText(pdf, { mergePages: true });
    const merged = Array.isArray(text) ? text.join("\n\n") : text;
    if (merged.trim().length < 100 * Math.max(1, totalPages) * 0.1) {
      // Almost no text layer — a scanned document. Say so rather than indexing whitespace.
      throw new Unreadable("This PDF has no text layer (it looks scanned). OCR is not supported yet.");
    }
    return { title: originalName, markdown: merged, method: "unpdf" };
  }

  if (kind === "image") {
    // Passed as a data URI: resolveImage() handles those natively, so the shared image loader
    // needs no new branch for a directory only X Master writes to.
    const mime = originalName.toLowerCase().endsWith(".png") ? "image/png"
      : originalName.toLowerCase().endsWith(".webp") ? "image/webp"
      : originalName.toLowerCase().endsWith(".gif") ? "image/gif"
      : "image/jpeg";
    const dataUri = `data:${mime};base64,${buf.toString("base64")}`;
    const caption = await describe(pay, CAPTION_SYSTEM, CAPTION_PROMPT, dataUri);
    return { title: originalName, markdown: caption, method: "vlm_caption" };
  }

  // Audio and video need transcription plus (for video) keyframe capture. Refusing clearly is
  // better than indexing a filename and calling it done.
  throw new Unreadable(
    `${kind === "video" ? "Video" : "Audio"} indexing is not available yet — transcription is not wired up.`,
  );
}
