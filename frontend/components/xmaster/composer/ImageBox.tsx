"use client";

/**
 * One-click image for a post.
 *
 * The prompt is assembled server-side from the profile's master image prompt, its brand colours
 * and the post's own text, so the button works with nothing typed — which is the point. The
 * extra box is for steering one specific image, not for restating the brand rules every time.
 *
 * Defaults to 4:5 rather than 16:9 because X does not crop single images: it caps the rendered
 * height at 510px and narrows the block, so 4:5 occupies 408x510 against 16:9's 516x290.
 *
 * Only Generate (or Redo) makes a picture, and so costs anything. Upload only stores the file, with
 * the route Thumb AI uses for the same thing. The index's own upload (/api/x/assets) pays an AI to
 * describe each picture and adds it to the brain, and the composer can't show what it saves.
 */

import { useRef, useState } from "react";
import { Download, ImageIcon, RefreshCw, Trash2 } from "lucide-react";
import { Segmented } from "@/components/v2/Segmented";
import { PostPicture, postPictureFile } from "../pictures";
import { send } from "../send";
import { arrived as isHereNow, type WithPaid } from "../paid";
import { Button, Field, fileClass, IconButton, inputClass, Notice, Spinner } from "../ui";

export interface ImageModelOption {
  id: string;
  name: string;
  provider: "openai" | "openrouter";
}

const ASPECTS = ["4:5", "1:1", "16:9"] as const;
const QUALITIES = ["low", "medium", "high"] as const;

export function ImageBox({
  property,
  text,
  models,
  value,
  more = 0,
  onChange,
  onMade,
  onStart,
  onEnd,
  place,
  making = false,
  defaults,
  compact = false,
}: {
  property: string;
  /** The post text the image should illustrate. Empty disables generation. */
  text: string;
  models: ImageModelOption[];
  value: string | null;
  /** How many other pictures this post has. They're kept, and only `value` is changed here. */
  more?: number;
  /** A picture that was uploaded, or (with null) removed. Can be called after this box has gone. */
  onChange: (url: string | null) => void;
  /** One that was made, with its paid job. Can be called after this box has gone: it can take a minute. */
  onMade: (url: string, job: string | undefined) => void;
  /** A request that can cost money has ended, however it went. */
  onEnd: () => void;
  /** Where a picture goes, if this page is left before it arrives. */
  place: string;
  /** One is already being made for this post, so no other can start. */
  making?: boolean;
  /** A picture is on its way. Returns what to call once it has arrived, or won't. */
  onStart?: () => () => void;
  defaults: { aspect: string; quality: string; model: string | null; provider: "openai" | "openrouter" };
  /** Inline under a thread post: same two paths, less chrome. */
  compact?: boolean;
}) {
  const [aspect, setAspect] = useState<string>(defaults.aspect || "4:5");
  const [quality, setQuality] = useState<string>(defaults.quality || "medium");
  const [model, setModel] = useState<string>(defaults.model ?? "");
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Two ways to get an image, because sometimes you already have the one you want.
  const [tab, setTab] = useState<"generate" | "custom">("generate");
  const fileRef = useRef<HTMLInputElement>(null);
  /** Before the button can be drawn as busy: two quick presses must never pay twice. */
  const running = useRef(false);

  const chosen = models.find((m) => m.id === model) ?? null;
  const working = busy || making;

  async function upload(file: File | undefined) {
    if (!file || running.current || making) return;
    running.current = true;
    const arrived = onStart?.();
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("purpose", "asset"); // only stored: never one of Thumb AI's templates
      fd.append("file", file);
      const j = await fetch("/api/thumbs/upload", { method: "POST", body: fd }).then((r) => r.json());
      if (j.assets?.[0]?.url) onChange(j.assets[0].url);
      else setError(j.failed?.length ? "That file can't be used. Choose an image of up to 25 MB." : (j.message ?? j.error ?? "Upload failed."));
    } catch (err) {
      setError((err as Error).message.slice(0, 160));
    } finally {
      running.current = false;
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
      arrived?.();
    }
  }

  async function generate() {
    if (!text.trim() || running.current || making) return;
    running.current = true;
    const arrived = onStart?.();
    setBusy(true);
    setError(null);
    const r = await send<WithPaid<{ url?: string }>>("POST", "/api/x/image", {
      property,
      text,
      aspect,
      quality,
      model: chosen?.id ?? null,
      provider: chosen?.provider ?? defaults.provider,
      extra: extra.trim() || undefined,
      // The text is this draft, the user's own words — the Brain may keep it with the image.
      source: "composer",
    }, place);
    if (r.ok && r.data.url) {
      isHereNow(r.data.paid);
      onMade(r.data.url, r.data.paid?.id);
    } else setError(`${r.reason ?? "The model returned no image."}${r.status === 0 ? " If it was made, it'll be here when RanknestAI answers." : ""}`);
    running.current = false;
    setBusy(false);
    arrived?.();
    onEnd();
  }

  const download = postPictureFile(value);

  return (
    <section aria-label="Image" className={`flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-panel text-xs ${compact ? "p-3" : "p-4"}`}>
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h3 className="font-semibold">Image</h3>
        {value && (
          <div className="flex gap-0.5">
            {download && (
              <a href={download} download aria-label="Download image" title="Download image" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
                <Download aria-hidden />
              </a>
            )}
            <IconButton label="Remove image" onClick={() => onChange(null)}>
              <Trash2 aria-hidden />
            </IconButton>
          </div>
        )}
      </div>

      {value && (
        <PostPicture url={value} alt="The picture for this post" className="block max-h-44 w-auto max-w-full self-start rounded-md border border-line" />
      )}
      {more > 0 && (
        <p className="text-[11px] leading-4 text-ink2">
          {more === 1 ? "1 more picture is" : `${more} more pictures are`} saved with this post.
        </p>
      )}

      <Segmented
        label="Image source"
        size="sm"
        className="self-start"
        options={[{ value: "generate", label: "Generate" }, { value: "custom", label: "Upload" }] as const}
        value={tab}
        onChange={setTab}
      />

      {tab === "custom" ? (
        <>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            aria-label="Image file"
            disabled={working}
            onChange={(e) => void upload(e.target.files?.[0])}
            className={fileClass}
          />
          {busy && (
            <p role="status" className="flex items-center gap-1.5 text-[11px] text-ink2">
              <Spinner className="size-3" /> Uploading…
            </p>
          )}
          {error && <Notice tone="bad">{error}</Notice>}
          <p className="text-[11px] leading-4 text-ink2">
            Use an image you already have. Nothing is generated and nothing is billed.
          </p>
        </>
      ) : (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(84px,1fr))] gap-2">
            <Field label="Aspect">
              <select value={aspect} onChange={(e) => setAspect(e.target.value)} className={inputClass}>
                {ASPECTS.map((a) => (
                  <option key={a} value={a}>{a}{a === "4:5" ? " · tallest" : ""}</option>
                ))}
              </select>
            </Field>
            <Field label="Quality">
              <select value={quality} onChange={(e) => setQuality(e.target.value)} className={inputClass}>
                {QUALITIES.map((q) => <option key={q} value={q}>{q}</option>)}
              </select>
            </Field>
            {!compact && (
              <Field label="Model">
                <select value={model} onChange={(e) => setModel(e.target.value)} className={inputClass}>
                  <option value="">Default</option>
                  {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              </Field>
            )}
          </div>

          <input
            value={extra}
            onChange={(e) => setExtra(e.target.value)}
            aria-label="Extra direction for this image (optional)"
            placeholder="Extra direction for this image (optional)"
            className={inputClass}
          />

          {error && <Notice tone="bad">{error}</Notice>}

          <Button
            onClick={() => void generate()}
            disabled={working || !text.trim()}
            aria-busy={working || undefined}
          >
            {working ? <Spinner /> : value ? <RefreshCw aria-hidden /> : <ImageIcon aria-hidden />}
            {working ? "Generating…" : value ? "Redo" : "Generate image"}
          </Button>
          {making && !busy && (
            <p role="status" className="text-[11px] leading-4 text-ink2">Already being made. It&apos;ll be here when it&apos;s ready, and you won&apos;t pay again.</p>
          )}

          <p className="text-[11px] leading-4 text-ink2">
            Built from your brand rules in Settings plus this post&apos;s text. X shows any ratio
            uncropped, so 4:5 gets the most feed height.
          </p>
        </>
      )}
    </section>
  );
}
