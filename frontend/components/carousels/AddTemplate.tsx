"use client";

import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Upload, X } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { CarouselTemplate } from "@/lib/carousels/types";
import { Dialog, FOCUS, Picture } from "./parts";

/**
 * Turns a carousel you made into a reusable template. You add its slides, and the AI looks at them and
 * writes the style prompts for the cover and the inner slides. It starts only when you press Analyze and
 * say yes to its price.
 *
 * The analysis runs in the background, so this asks for its status every 1.5 seconds, for up to 3
 * minutes (120 times), instead of waiting for the upload's answer.
 */

interface Pick {
  file: File;
  url: string;
}

export function AddTemplate({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (template: CarouselTemplate) => void;
}) {
  const [files, setFiles] = useState<Pick[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The analysis's price, while its question is open. */
  const [asking, setAsking] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(
    () => () => {
      files.forEach((f) => URL.revokeObjectURL(f.url));
    },
    [files],
  );

  /** Sorted by leading number so "1.png, 2.png, 10.png" keeps slide order. */
  function addFiles(list: FileList | null) {
    if (!list) return;
    const next = Array.from(list)
      .filter((f) => f.type.startsWith("image/"))
      .map((f) => ({ file: f, url: URL.createObjectURL(f) }));
    setFiles((prev) =>
      [...prev, ...next].sort((a, b) => {
        const x = parseInt(a.file.name, 10);
        const y = parseInt(b.file.name, 10);
        return Number.isFinite(x) && Number.isFinite(y) ? x - y : 0;
      }),
    );
  }

  /** The price question comes first: finding out is free, and nothing is uploaded until the yes. */
  async function ask() {
    if (files.length < 1 || busy) return;
    setBusy(true);
    setError(null);
    setPhase("Checking the price");
    const json = (await fetch("/api/carousels/templates?price=1", { cache: "no-store" })
      .then((r) => r.json())
      .catch(() => null)) as { price?: string } | null;
    setBusy(false);
    setPhase(null);
    if (json?.price) setAsking(json.price);
    else setError("RanknestAI couldn't work out the price, so nothing was uploaded or paid for. Try again");
  }

  async function submit() {
    if (files.length < 1 || busy) return;
    setBusy(true);
    setError(null);
    setPhase("Uploading slides");
    try {
      const form = new FormData();
      form.append("name", name.trim());
      form.append("approved", "1");
      files.forEach((f) => form.append("files", f.file));

      const started = (await fetch("/api/carousels/templates", {
        method: "POST",
        body: form,
      }).then((r) => r.json())) as { jobId?: string; error?: string; message?: string } | null;

      if (!started?.jobId) {
        setError(started?.message?.replace(/\.$/, "") ?? started?.error ?? "upload_failed");
        setBusy(false);
        return;
      }

      for (let i = 0; i < 120; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const status = (await fetch(`/api/carousels/templates/status?id=${started.jobId}`, {
          cache: "no-store",
        })
          .then((r) => r.json())
          .catch(() => null)) as {
          status?: string;
          phase?: string;
          error?: string;
          template?: CarouselTemplate;
        } | null;
        if (!status) continue;
        if (status.status === "running") {
          setPhase(status.phase ?? "Analyzing");
          continue;
        }
        if (status.status === "error") {
          setError(status.error ?? "analysis_failed");
          break;
        }
        if (status.status === "done" && status.template) {
          onAdded(status.template);
          return;
        }
      }
      if (!error) setError("timed_out");
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Add a template"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className="rn-btn ml-auto">
            Cancel
          </button>
          <button type="button" onClick={() => void ask()} disabled={busy || files.length < 1 || asking !== null} className="rn-btn rn-btn-pri">
            {busy && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
            <span aria-live="polite">{busy ? (phase ?? "Working…") : `Analyze ${files.length || ""} slide${files.length === 1 ? "" : "s"}`.replace("  ", " ")}</span>
          </button>
        </>
      }
    >
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
        <p className="text-ink2">
          {"Upload a carousel's slides. Name the files "}
          <span className="font-mono text-ink">1.png, 2.png, 3.png…</span>
          {" so they stay in order. AI analyzes the cover and inner slides and adds it to your library, ready to generate from."}
        </p>

        <input ref={inputRef} type="file" accept="image/*" multiple hidden onChange={(e) => addFiles(e.target.files)} />

        {files.length === 0 ? (
          <button type="button" onClick={() => inputRef.current?.click()} className="rn-btn h-24 w-full border-dashed">
            <Upload aria-hidden /> Choose slide images
          </button>
        ) : (
          <>
            <ul className="grid grid-cols-4 gap-3 p-1 sm:grid-cols-5">
              {files.map((f, i) => (
                <li key={f.url} className="relative">
                  <Picture src={f.url} alt={`Slide ${i + 1}, ${f.file.name}`} className="block aspect-[4/5] w-full border border-line2 object-cover" eager />
                  <span aria-hidden className="absolute top-1 left-1 rounded bg-panel px-1 text-[11px] leading-4 font-semibold text-ink">
                    {i + 1}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
                    aria-label={`Remove ${f.file.name}`}
                    title="Remove"
                    className={`absolute top-1 right-1 flex size-6 cursor-pointer items-center justify-center rounded-[5px] bg-panel text-ink2 hover:bg-line hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`}
                  >
                    <X aria-hidden className="size-3.5" />
                  </button>
                </li>
              ))}
              <li>
                <button type="button" disabled={busy} onClick={() => inputRef.current?.click()} className="rn-btn aspect-[4/5] h-auto w-full border-dashed p-1 whitespace-normal">
                  Add more
                </button>
              </li>
            </ul>
            <label className="rn-label">
              Template name (optional)
              <input value={name} onChange={(e) => setName(e.target.value)} className="rn-in" />
            </label>
          </>
        )}

        {error && (
          <p role="alert">
            <StatusMark tone="bad" wrap>{`Couldn't add the template (${error}).`}</StatusMark>
          </p>
        )}
      </div>
      {asking && (
        <ConfirmDialog
          title={`Analyze ${files.length === 1 ? "this slide" : `these ${files.length} slides`}?`}
          detail={`${asking} The slides are uploaded and the template is saved in your library.`}
          confirmLabel="Analyze"
          tone="primary"
          onConfirm={() => {
            setAsking(null);
            void submit();
          }}
          onCancel={() => setAsking(null)}
        />
      )}
    </Dialog>
  );
}
