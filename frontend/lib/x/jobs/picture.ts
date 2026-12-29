/**
 * Making a picture for a post (POST /api/x/image). It's a paid job (lib/x/paid). The picture itself is kept
 * as soon as it's bought, before its file is saved. So if the file can't be saved, saving it again is free,
 * and never makes a second copy. Its address is then kept until the page that asked for it has it.
 *
 * Server-only.
 */

import { createHash, randomUUID } from "node:crypto";
import { requestImages } from "@/lib/ai/image";
import { chargeOf } from "@/lib/ai/image-charge";
import { downloadImage, requestOpenRouterImages } from "@/lib/ai/image-openrouter";
import { saveThumbFile } from "@/lib/thumbs/files";
import { recordXAsset } from "@/lib/brain/x-activity";
import { setAssetStatus, upsertAsset } from "@/lib/x/assets";
import { PaidError, type Answer, type Pay } from "@/lib/x/paid";
import { getProfile } from "@/lib/x/profiles";
import { DEFAULT_SETTINGS, fillTags } from "@/lib/x/types";

export interface PictureInput {
  text: string;
  aspect?: string;
  quality?: "low" | "medium" | "high";
  model?: string | null;
  provider?: "openai" | "openrouter";
  /** Anything the user typed into the image box for this specific post. */
  extra?: string;
  /**
   * True when `text` is the user's own draft. The agent page sends an answer instead, which may be
   * written from other people's posts, so only a composer draft is remembered in the Brain alongside
   * the image.
   */
  own: boolean;
}

export function pictureInput(b: Record<string, unknown>): PictureInput {
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  return {
    text: text(b.text) ?? "", aspect: text(b.aspect), quality: (["low", "medium", "high"] as const).find((q) => q === b.quality),
    model: text(b.model) ?? null, provider: (["openai", "openrouter"] as const).find((x) => x === b.provider), extra: text(b.extra), own: b.source === "composer",
  };
}

/** gpt-image-2 sizes. X renders any ratio uncropped, so these are about feed footprint. */
const SIZE: Record<string, string> = {
  "4:5": "1024x1280",
  "1:1": "1024x1024",
  "16:9": "1536x1024",
  free: "1024x1024",
};

/** A picture that's been paid for. Its file's name comes from `id`. */
interface Made {
  id: string;
  /** base64, or null when it came as a link that hasn't been fetched yet */
  data: string | null;
  /**
   * Where to fetch it. It can hold a private token, so it's only ever in the kept job (never shown, logged, put
   * in an error or answered), and it goes once the job is done.
   */
  link?: string | null;
  mime: string;
}

/** A model's first usable picture, or a link to it. */
async function fromOpenRouter(opts: Parameters<typeof requestOpenRouterImages>[0]): Promise<{ bytes: Buffer | null; link: string | null; mime: string } | null> {
  const items = await requestOpenRouterImages(opts);
  return items.find((item) => item.bytes?.length) ?? items.find((item) => item.link) ?? null;
}

export async function pictureWork(property: string, input: PictureInput, pay: Pay): Promise<Answer> {
  const { text } = input;
  const profile = await getProfile(property);
  if (!profile) return { status: 404, body: { error: "profile not found", message: "This profile isn't here any more, so nothing was made." } };
  const settings = { ...DEFAULT_SETTINGS, ...(profile.settings ?? {}) };

  const aspect = input.aspect ?? settings.imageAspect ?? "4:5";
  const quality = input.quality ?? settings.imageQuality ?? "medium";
  const provider = input.provider ?? settings.imageProvider ?? "openai";
  const model = input.model ?? settings.imageModel ?? null;

  const colours = Object.values(profile.colors ?? {}).filter(Boolean) as string[];

  // The master prompt is a template: {colors}, {style}, {niche}, {handle}, {post} are filled
  // here so brand rules live in Settings rather than being retyped per image.
  const filled = fillTags(settings.imagePrompt || DEFAULT_SETTINGS.imagePrompt, {
    colors: colours.length ? colours.join(", ") : "the brand palette",
    style: settings.styleDirection ?? "",
    niche: profile.niche ?? "",
    handle: `@${profile.handle}`,
    post: text.slice(0, 600),
  });

  const prompt = [
    filled,
    input.extra ? `Additional direction: ${input.extra}` : "",
    "",
    "The image accompanies this social post. Illustrate its idea, do not render its words:",
    `"""${text.slice(0, 600)}"""`,
  ]
    .filter(Boolean)
    .join("\n");

  const openRouter = provider === "openrouter" && !!model;
  const made = await pay.buy("picture", async (): Promise<Made> => {
    let got: { bytes: Buffer | null; link: string | null; mime: string } | null;
    try {
      got = openRouter
        ? await fromOpenRouter({ model: model!, prompt, aspectRatio: aspect === "free" ? undefined : aspect, n: 1 })
        : { bytes: (await requestImages({ prompt, size: SIZE[aspect] ?? SIZE["4:5"], n: 1, quality }))[0], link: null, mime: "image/png" };
    } catch (err) {
      // Whether it may still have been charged, as the request itself knows (lib/ai/image-charge).
      throw new PaidError(502, "generation_failed", (err as Error).message.slice(0, 240), chargeOf(err));
    }
    if (!got?.bytes?.length && !got?.link) throw new PaidError(502, "generation_failed", "The model returned no image.", "yes");
    return { id: randomUUID(), data: got.bytes?.length ? got.bytes.toString("base64") : null, link: got.bytes?.length ? null : got.link, mime: got.mime };
  });
  // A picture that came as a link is fetched now, which is free. If that fails, the link is kept, so finishing
  // the job fetches it again without paying.
  let bytes: Buffer | null = made.data ? Buffer.from(made.data, "base64") : null;
  let mime = made.mime;
  if (!bytes && made.link) {
    const got = await downloadImage(made.link, made.mime);
    if (got.bytes) ({ bytes, mime } = got);
  }
  if (!bytes) throw new PaidError(502, "download_failed", "The picture was made, but it couldn't be downloaded yet. Finish it for free to try again.");
  // Images land in the Thumb AI store, which already has a serving route and the same traversal guard — a
  // second private directory would buy nothing. The same id is the same file, however often it's saved.
  const ext = mime.split("/")[1]?.split("+")[0] || "png";
  const { url } = await saveThumbFile(bytes, { fileName: `picture.${ext}`, type: mime, subdir: "generated", id: made.id });

  // A bookkeeping failure must never hold back the image the user just paid for.
  await record(property, url, text, aspect, openRouter ? model! : "gpt-image-2", input.own).catch((err: Error) => {
    console.error("[x-master] couldn't list a new picture in Media:", String(err?.message ?? err).slice(0, 200));
  });
  return { status: 200, body: { url, prompt, aspect, provider: openRouter ? "openrouter" : "openai", ...(openRouter ? { model } : { quality }) } };
}

/**
 * Log a generated image so the Media tab can list it and the user can find it again. Doing it again for
 * the same image changes nothing.
 *
 * Recorded as `ready` rather than `pending`: the file exists and is servable the moment this
 * runs. It is deliberately NOT indexed into the brain — the post it illustrates already is,
 * and captioning our own generated art would feed the model its own output.
 */
async function record(property: string, url: string, text: string, aspect: string, model: string, ownText: boolean): Promise<void> {
  const asset = await upsertAsset({
    property,
    kind: "image",
    label: text.slice(0, 70).replace(/\s+/g, " "),
    sourceUrl: url,
    sha256: createHash("sha256").update(url).digest("hex"),
  });
  if (!asset) return;
  await setAssetStatus(asset.id, "ready", { kbUrl: null });
  recordXAsset({ ...asset, status: "ready" }, { post: ownText ? text : null, aspect, model });
}
