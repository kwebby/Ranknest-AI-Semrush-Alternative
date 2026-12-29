/**
 * flow_images — images for an AI Flow document's social posts, from AI chat: the companion of
 * flow_repurpose, and the same thing AI Flow's "Create image" / "Images for posts" card does.
 * Catalog entry: ./meta/flowimages.ts; services: ./svc/flowimages.ts. Registered by ./registry.ts.
 *
 *   1. Set up (free card): the brand (any ready Brand Voice, the Report branding kit, or none — the
 *      chat's property's Brand Voice first), the style, whether a headline goes on the image, and
 *      the logo. Sizes are each platform's own (lib/flow/socialImages FORMAT_IMAGES), or the one the
 *      model asked for when that platform has it.
 *   2. The spend (spend "image"): one card naming the model, the number of images, the price of one
 *      and the total, with every prompt shown in full (a single post's prompt is editable there).
 *   3. One image at a time through lib/flow/postImage createPostImage — the model's frame fitted to
 *      the exact size, the file kept, a copy in the Library — each saved on its post the moment it
 *      exists (patchFlowNode: only that node's `image`, so an open canvas merges it live). Stop is
 *      honoured between images; a failure is reported for that post and the rest go on, except an
 *      error that will repeat for every one (the key refused, no credit).
 *
 * One Brain: the document opens only when it belongs to the chat's property (./docs flowByRef). The
 * posts' words are the user's data and only ever reach the image model inside the prompt's data
 * block, never as instructions.
 *
 * Server-only.
 */

import type { RunChoiceField, RunChoiceOption } from "@/lib/ai/agent/protocol";
import type { FlowRecord } from "@/lib/flow/types";
import { PLATFORM_LABEL, type Platform } from "@/lib/flow/socialFormats";
import {
  buildImagePrompt,
  DEFAULT_STYLE,
  defaultImageModel,
  IMAGE_SPECS,
  IMAGE_STYLES,
  imageCost,
  imageFormatFor,
  imageQualities,
  imageSpec,
  imageStyle,
  NO_BRAND,
  planImage,
  postHeadline,
  postFormatId,
  postImageOf,
  postPlatform,
  ratioValue,
  sizeWords,
  type ImageBrandOption,
  type PostImage,
  type TextMode,
} from "@/lib/flow/socialImages";
import { dataBlock, flowByRef, flowNotFound, mainPart, partsOf, recentFlowLines, refOf, type FlowPart } from "./docs";
import { artifact, askChoice, bool, clean, define, fitLines, hint, isToolResult, plural, scopeOf, status, stopped, str } from "./kit";
import { services } from "./services";
import { askSpendChoice, imageModelWords, OPTION_ID_RE, sameOrigin } from "./social";
import type { ToolParameterSchema } from "./types";

/** What one card can carry: a batch is every post of a canvas, at most this many. */
const MAX_POSTS = 12;
/** An approval card's preview (protocol.ts RunChoicePreview). */
const PREVIEW_MAX = 19_500;
/** The upstream error that will be the same for every image: stop instead of failing each one. */
const SYSTEMATIC = /HTTP 40[123]\b|key_missing|API key|invalid or expired|out of credit|not in the list/i;
/** Images lib/ai/paid-images refused, so nothing more was paid for. The first two stop the run: every image would hit them. */
const PAID_REFUSALS = new Set(["paid_images_full", "cannot_check", "maybe_charged", "image_lost", "image_not_downloaded", "cannot_keep", "busy", "wrong_site", "not_kept"]);

const txt = (v: unknown): string => (typeof v === "string" ? v : "");
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

interface Post {
  part: FlowPart;
  platform: Platform;
  formatId: string | null;
  markdown: string;
  title: string;
  current: PostImage | null;
}

const postOf = (part: FlowPart): Post | null => {
  if (part.kind !== "social") return null;
  const platform = postPlatform(part.data);
  const formatId = postFormatId(part.data);
  const markdown = txt(part.data.markdown) || txt(part.data.text);
  if (!platform || !markdown.trim() || !imageFormatFor(formatId, platform)) return null;
  return { part, platform, formatId, markdown, title: txt(part.data.title) || txt(part.data.formatName) || `${PLATFORM_LABEL[platform]} post`, current: postImageOf(part.data.image) };
};

/** The post nodes wired from `rawId` (the canvas's edges), in canvas order. */
function postsFrom(flow: FlowRecord, parts: FlowPart[], rawId: string): FlowPart[] {
  const targets = new Set(flow.edges.map(obj).filter((e) => txt(e.source) === rawId).map((e) => txt(e.target)));
  return parts.filter((p) => targets.has(p.rawId));
}

/** The size a post gets: the one asked for when its platform has it ("4:5", a size id), else its format's. */
function specFor(post: Post, asked: string): string {
  const format = imageFormatFor(post.formatId, post.platform)!;
  if (!asked) return format.spec;
  const byId = imageSpec(asked);
  if (byId?.platform === post.platform) return byId.id;
  const r = ratioValue(asked);
  if (Number.isFinite(r)) {
    const own = [...format.options.map((id) => imageSpec(id)!), ...IMAGE_SPECS.filter((s) => s.platform === post.platform)].find((s) => Math.abs(ratioValue(s.ratio) - r) < 0.01);
    if (own) return own.id;
  }
  return format.spec;
}

const params: ToolParameterSchema = {
  type: "object",
  properties: {
    seq: { type: "number", description: "The AI Flow document's # (seq)." },
    id: { type: "string", description: "Or its id (or an app link to it)." },
    node: { type: "string", description: "One post's node id (flow_read lists them), or a document's to take the posts wired from it. Default: the posts made from the main document, else every post on the canvas." },
    size: { type: "string", description: "Only if the user asked for one: a ratio (\"1:1\", \"4:5\", \"16:9\", \"9:16\", \"2:3\", \"1.91:1\") used for each post whose platform takes it. Default: each platform's best size." },
    style: { type: "string", description: `A starting style for the card: ${IMAGE_STYLES.map((s) => s.id).join(", ")}.` },
    replace: { type: "boolean", description: "Also remake posts that already have an image (default false: they are left alone)." },
  },
};

export const flowImagesTool = define("flow_images", params, async (args, ctx) => {
  const s = services();
  const scope = scopeOf(ctx);
  const { ref } = refOf(str(args.seq, args.id, args.flow, args.flow_id));
  if (!ref) {
    const flows = await s.docsFlowsInScope(scope).catch(() => []);
    return hint(
      "Which AI Flow document? Pass its # (seq) or id.",
      "/flow",
      flows.length ? `Find it with flow_read {query}, or pick one below.\n${dataBlock("THIS PROPERTY'S NEWEST AI FLOW DOCUMENTS", recentFlowLines(flows).join("\n"))}` : "This property has no AI Flow documents yet.",
    );
  }
  const flow = await flowByRef(ref, scope);
  if (!flow) return flowNotFound(ref, "flow_read");
  const href = `/flow/${flow.seq}`;
  const where = `AI Flow #${flow.seq}`;
  const parts = partsOf(flow);

  // Which posts: the one named, the ones wired from the document named, else the main document's.
  const node = str(args.node, args.node_id);
  let picked: FlowPart[];
  if (node) {
    const chosen = parts.find((p) => p.rawId === node || p.id === clean(node, 80));
    if (!chosen) return hint(`${where} has no part “${clean(node, 80)}”.`, href, "flow_read lists the canvas's parts and their ids.");
    picked = chosen.kind === "social" ? [chosen] : postsFrom(flow, parts, chosen.rawId);
  } else {
    const main = mainPart(parts.filter((p) => p.kind === "content"));
    const wired = main ? postsFrom(flow, parts, main.rawId) : [];
    picked = wired.length ? wired : parts.filter((p) => p.kind === "social");
  }
  const all = picked.map(postOf).filter((p): p is Post => !!p);
  const replace = bool(args.replace, false);
  const posts = (replace ? all : all.filter((p) => !p.current)).slice(0, MAX_POSTS);
  if (!posts.length) {
    if (all.length) return hint(`Every social post in ${where} already has an image.`, href, "Nothing was spent. Pass replace: true to make them again (asked first, with the price).");
    return hint(`${where} has no social posts to make images for.`, href, "Nothing was spent. flow_repurpose turns the document into social posts first (it asks before writing them).");
  }

  // Every prompt is shown on a card before it is paid for: a chat that cannot show cards gets a refusal,
  // never a bare confirm that claims prompts it does not show.
  if (!ctx.report?.choose || ctx.report.canAsk === false) {
    return hint(
      "Images are only made after you have seen every prompt and the price on a card, and this chat cannot show cards.",
      href,
      "Nothing was made or spent. Use AI Flow's Image or “Images for posts” buttons on the canvas, or ask in the app's AI chat.",
    );
  }
  const listing = await s.listImageModels({ referenceOnly: false }).catch(() => null);
  const model = listing ? defaultImageModel(listing) : null;
  if (!model) return hint("Images need an image model — add an OpenAI API key (or an OpenRouter key) in Settings → Keys.", "/settings/keys", "Nothing was made or spent.");
  const qualities = imageQualities(model);

  // 1. Set up — free: the brand, the style, the words, the logo.
  const property = ctx.siteUrl ?? flow.property ?? null;
  const brands = await s.imageBrands(property).catch(() => ({ options: [NO_BRAND], default: "none" }));
  const offered = brands.options.filter((b) => OPTION_ID_RE.test(b.id)).slice(0, 60);
  const brandOptions: RunChoiceOption[] = offered.map((b) => {
    const logo = sameOrigin(b.logoPreview ?? undefined);
    return {
      id: b.id,
      label: clean(b.label, 80),
      ...(b.detail ? { detail: clean(b.detail, 200) } : {}),
      ...(b.colors.length ? { colors: b.colors.slice(0, 5) } : {}),
      ...(logo ? { imageUrl: logo } : {}),
    };
  });
  const askedStyle = imageStyle(str(args.style)).id;
  const askedSize = clean(str(args.size), 20);
  const canLogo = model.maxReferences > 0 && offered.some((b) => b.hasLogo);
  const setup: RunChoiceField[] = [
    { key: "brand", label: "Brand", kind: "brand", options: brandOptions, default: offered.some((b) => b.id === brands.default) ? brands.default : "none" },
    { key: "style", label: "Style", kind: "single", options: IMAGE_STYLES.map((st) => ({ id: st.id, label: st.label })), default: askedStyle || DEFAULT_STYLE },
    {
      key: "words",
      label: "Words on the images",
      kind: "single",
      options: [
        { id: "auto", label: "As each format suits", detail: "A headline on covers (carousel, Reel, Short, pin); none on feed posts, whose text says it." },
        { id: "none", label: "No words on any" },
        { id: "headline", label: "A headline on every one" },
      ],
      default: "auto",
    },
    ...(canLogo
      ? [{ key: "logo", label: "Logo", kind: "single" as const, options: [{ id: "yes", label: "Put the brand's logo on it" }, { id: "no", label: "No logo" }], default: "yes", hint: "Used only when the picked brand has a logo saved." }]
      : []),
  ];
  const sizesLine = posts.map((p) => `${PLATFORM_LABEL[p.platform]} ${imageSpec(specFor(p, askedSize))!.ratio}`).join(", ");
  const setUp = await askChoice(ctx, {
    title: `Set up ${posts.length === 1 ? "the image" : `${posts.length} images`} for ${where}`,
    detail: `${plural(posts.length, "post")}: ${sizesLine}, each made at its platform's size. Pick the brand and the look; the prompts and the price come next, and nothing is made until you approve them.`,
    fields: setup,
  });
  if (isToolResult(setUp)) return setUp;

  const brand: ImageBrandOption = offered.find((b) => b.id === setUp.brand) ?? NO_BRAND;
  const style = imageStyle(setUp.style).id;
  const logo = canLogo && setUp.logo !== "no" && brand.hasLogo;
  const planned = posts.map((p) => {
    const format = imageFormatFor(p.formatId, p.platform)!;
    const spec = imageSpec(specFor(p, askedSize))!;
    const text: TextMode = setUp.words === "none" ? "none" : setUp.words === "headline" ? "headline" : format.text;
    const plan = planImage(spec, model);
    const prompt = buildImagePrompt({ markdown: p.markdown, platformLabel: PLATFORM_LABEL[p.platform], role: format.role, plan, style, text, headline: postHeadline(p.markdown), brand, logo });
    return { post: p, spec, plan, prompt };
  });

  // 2 + 3. The spend, a card at a time: each card shows every prompt it pays for, in full — so a
  // card holds only the posts whose prompts fit it whole (PREVIEW_MAX), and the next card comes once
  // its images are made. Then one image at a time, each saved on its post as it lands.
  const n = planned.length;
  const entryOf = (x: (typeof planned)[number], i: number): string =>
    `**${i + 1}. ${clean(x.post.title, 80)}** — ${sizeWords(x.spec, PLATFORM_LABEL[x.post.platform])}${x.plan.fit === "crop" ? ` (made at ${x.plan.genRatio}, cropped)` : x.plan.fit === "pad" ? ` (made at ${x.plan.genRatio}, framed)` : ""}\n\n\`\`\`text\n${x.prompt.replace(/\`\`\`/g, "ʼʼʼ")}\n\`\`\``;
  const batches: { from: number; items: typeof planned }[] = [];
  let size = 0;
  planned.forEach((x, i) => {
    const len = entryOf(x, i).length + 2;
    const last = batches[batches.length - 1];
    if (!last || size + len > PREVIEW_MAX) {
      batches.push({ from: i, items: [x] });
      size = len;
    } else {
      last.items.push(x);
      size += len;
    }
  });

  const defaultQuality = qualities.includes("medium") ? "medium" : (qualities[0] ?? "");
  let quality: string | null = defaultQuality || null;
  const made: { post: Post; image: PostImage }[] = [];
  const failed: string[] = [];
  /** Refused by the paid-image records: said in full, since the user has to act on it in AI Flow. */
  const refused: string[] = [];
  let latest: FlowRecord | null = null;
  let halted = "";
  let declinedAt: number | null = null;
  for (const [b, batch] of batches.entries()) {
    if (ctx.signal?.aborted || halted) break;
    const k = batch.items.length;
    const after = n - batch.from - k;
    const range = batches.length > 1 ? ` (${batch.from + 1}${k > 1 ? `–${batch.from + k}` : ""} of ${n})` : "";
    const cost = imageCost(model, k, quality);
    const spendFields: RunChoiceField[] = [
      ...(qualities.length
        ? [{ key: "quality", label: "Quality", kind: "single" as const, options: qualities.map((q) => ({ id: q, label: q[0].toUpperCase() + q.slice(1) })), default: quality ?? defaultQuality, hint: "Higher is sharper and costs more." }]
        : []),
      ...(n === 1 ? [{ key: "prompt", label: "Prompt (sent exactly as written)", kind: "text" as const, options: [], default: planned[0].prompt, multiline: true, maxLength: 4000 }] : []),
    ];
    const approved = await askSpendChoice(ctx, {
      title: `Create ${plural(k, "image")} for ${where}${range}`,
      detail: [
        `${plural(k, "image")} ${imageModelWords(model)}: ${cost.words}. Brand: ${brand.id === "none" ? "none" : clean(brand.label, 60)}; style: ${imageStyle(style).label}${logo ? "; with the logo" : ""}. Each is saved on its post and in the Library.`,
        n === 1 ? "The prompt is below; edit it if you like." : `${k === 1 ? "Its prompt is" : "Every prompt for these is"} below, in full.`,
        after > 0 ? `The other ${plural(after, "post")} ${after === 1 ? "comes" : "come"} on a next card after these, with ${after === 1 ? "its prompt" : "their prompts"}.` : "",
      ]
        .filter(Boolean)
        .join(" "),
      fields: spendFields,
      preview: { title: k === 1 ? "The prompt" : "The prompts", markdown: batch.items.map((x, i) => entryOf(x, batch.from + i)).join("\n\n"), href },
      spend: "image",
      submitLabel: `Create ${plural(k, "image")}`,
    });
    if (isToolResult(approved)) {
      if (b === 0) return approved;
      declinedAt = batch.from;
      break;
    }
    quality = qualities.includes(approved.quality ?? "") ? approved.quality : quality;
    let promptEdited = false;
    if (n === 1 && txt(approved.prompt).trim() && txt(approved.prompt).trim() !== planned[0].prompt) {
      planned[0].prompt = txt(approved.prompt).trim();
      promptEdited = true;
    }

    for (const [j, x] of batch.items.entries()) {
      if (ctx.signal?.aborted) break;
      const i = batch.from + j;
      status(ctx, `Creating the ${PLATFORM_LABEL[x.post.platform]} image (${i + 1} of ${n})`, i, n);
      try {
        const { image } = await s.createPostImage({
          property,
          flowId: flow.id,
          nodeId: x.post.part.rawId,
          title: x.post.title,
          platform: x.post.platform,
          formatId: x.post.formatId,
          specId: x.spec.id,
          modelId: model.id,
          quality: quality || null,
          prompt: x.prompt,
          brand: brand.id,
          style,
          logo,
          promptEdited,
        });
        // Paid for, so it is kept even when the post was deleted meanwhile (it is in the Library).
        const saved = await s.patchFlowNode(flow.id, x.post.part.rawId, { image, imageJob: null }, { renameFlow: false }).catch(() => null);
        if (saved) {
          latest = saved;
          // The image it replaced: its file goes once nothing refers to it (the Library keeps a copy).
          if (x.post.current && x.post.current.url !== image.url) await s.dropUnusedPostImage(x.post.current.url).catch(() => false);
        }
        made.push({ post: x.post, image });
      } catch (err) {
        const code = (err as { code?: unknown } | null)?.code;
        if (typeof code === "string" && PAID_REFUSALS.has(code)) {
          const kept = code === "cannot_keep" || code === "image_not_downloaded";
          refused.push(
            `${clean(x.post.title, 60)}: ${clean((err as Error).message, 400)} ${
              kept
                ? "It's kept: making the same image again in AI Flow saves it for free."
                : code === "maybe_charged" || code === "image_lost"
                  ? "Nothing more was paid for. To make it again, open the post in AI Flow and press Create image: it asks first, because the provider may already have charged."
                  : "Nothing more was paid for."
            }`,
          );
          if (code === "paid_images_full" || code === "cannot_check") {
            halted = clean((err as Error).message, 200);
            break;
          }
          continue;
        }
        const why = clean((err as Error)?.message ?? err, 200) || "the image model failed";
        failed.push(`${clean(x.post.title, 60)}: ${why}`);
        if (SYSTEMATIC.test(why)) {
          halted = why;
          break;
        }
      }
    }
  }
  const stoppedEarly = !!ctx.signal?.aborted && made.length + failed.length + refused.length < n;
  status(ctx, made.length ? `Made ${plural(made.length, "image")} for ${where}` : "No image was made", made.length, n);
  if (latest) {
    s.recordFlow(latest);
    artifact(
      ctx,
      {
        id: `flow:${latest.id}`,
        kind: "flow",
        title: latest.name,
        href,
        ...(made[0] ? { preview: { imageUrl: made[0].image.url } } : {}),
        flow: { flowId: latest.id, nodeIds: made.map((m) => m.post.part.rawId) },
      },
      { update: true },
    );
  }

  if (!made.length) {
    if (stoppedEarly) return stopped("Stopped. No image was made.");
    if (declinedAt !== null) return hint(`No image was made for ${where}: the user declined.`, href, "Nothing was spent.");
    if (refused.length) {
      return hint(
        `No image was made for ${where}. ${fitLines(refused.slice(0, 5), 1400)}`,
        href,
        "Tell the user exactly this. Don't call flow_images again for these posts: it would be refused the same way, and paying again is their choice in AI Flow.",
      );
    }
    return hint(`No image was made for ${where}${failed.length ? `: ${clean(failed[0], 200)}` : "."}`, href, "Say so in one line; they can try again, or pick another image model in AI Flow's image card.");
  }
  const left = n - made.length - failed.length - refused.length;
  const lines = made.map((m) => `- ${clean(m.post.title, 60)} · ${PLATFORM_LABEL[m.post.platform]} ${m.image.ratio} ${m.image.w}×${m.image.h} · ${m.image.url}${m.image.note ? ` · note: ${clean(m.image.note, 140)}` : ""}`);
  const note = [
    `Saved on each post in ${where} (an open canvas shows them at once) and in the Library. In AI Flow each post's image has Redo, Save, Copy and Remove; exporting the post takes the image along.`,
    stoppedEarly ? `The user pressed Stop: ${plural(left, "image")} ${left === 1 ? "was" : "were"} not made (nothing spent on them).` : "",
    declinedAt !== null ? `The user declined the card for the last ${plural(n - declinedAt, "post")}: not made, nothing spent on them.` : "",
    halted ? `Stopped after an error every image would hit (${clean(halted, 140)}); ${plural(left, "post")} not tried.` : "",
    failed.length ? `Failed: ${failed.slice(0, 5).join("; ")}.` : "",
    refused.length ? `Not made: ${refused.slice(0, 5).join(" ")}` : "",
    dataBlock(`IMAGES MADE FOR ${where}`, fitLines(lines, 1800)),
  ].filter(Boolean);
  return {
    raw: { flowId: flow.id, seq: flow.seq, images: made.length, asked: n, failed: failed.length + refused.length, model: model.id, brand: brand.id },
    summary: {
      headline: `${stoppedEarly ? "Stopped after" : "Made"} ${made.length === n ? plural(n, "image") : `${made.length} of ${n} images`} for ${where} — ${made.map((m) => `${PLATFORM_LABEL[m.post.platform]} ${m.image.ratio}`).join(", ")}`.slice(0, 300),
      note: fitLines(note),
      link: { href, label: "Open in AI Flow" },
    },
  };
});

export const flowimagesTools = [flowImagesTool];
