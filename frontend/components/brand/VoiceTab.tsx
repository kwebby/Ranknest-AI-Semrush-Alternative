"use client";

import type { ReactNode } from "react";
import { Check, Loader2, Pencil, X } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import type { BrandBrain, BrandUpdate, BrandVoice } from "@/lib/brand/types";
import { dropDraft, editDraft, fingerprint, saveDraft, useDraft } from "./drafts";
import { Panel } from "./Panel";
import { fontStack } from "./util";

/**
 * Voice tab: read view plus an inline editor. Editing works on a deep copy so
 * Cancel really discards; only on Save is the trimmed voice pushed through
 * /api/brand/update. The copy is a draft (./drafts): it's kept when the user changes tab or page,
 * and when saving it doesn't work.
 *
 * The list fields deliberately keep empty lines while typing (split on "\n" with no
 * filter) and are only compacted on save — otherwise pressing Enter would delete the
 * line you just started.
 */

function Labeled({ label, className = "", children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <label className={`rn-label ${className}`}>
      {label}
      {children}
    </label>
  );
}

function Row({ k, val }: { k: string; val: string }) {
  if (!val) return null;
  return (
    <div className="flex gap-3 border-t border-line pt-2.5">
      <dt className="w-[76px] shrink-0 text-ink2">{k}</dt>
      <dd className="min-w-0 text-[13px] leading-5 text-ink [overflow-wrap:anywhere]">{val}</dd>
    </div>
  );
}

/** `patch` returns why it wasn't saved, or null when it was. */
export function VoiceTab({ brain, property, patch }: { brain: BrandBrain; property: string; patch: (update: BrandUpdate) => Promise<string | null> }) {
  const voice = brain.voice;
  const unsaved = useDraft<BrandVoice>("voice", property);
  const draft = unsaved?.value;
  const saving = !!unsaved?.saving;

  const edit = (part: Partial<BrandVoice>) => draft && editDraft("voice", property, { ...draft, ...part }, voice);

  const save = () =>
    saveDraft<BrandVoice>("voice", property, (value) =>
      patch({
        voice: {
          ...value,
          tone: value.tone.map((s) => s.trim()).filter(Boolean),
          do: value.do.map((s) => s.trim()).filter(Boolean),
          dont: value.dont.map((s) => s.trim()).filter(Boolean),
          headlines: value.headlines.map((s) => s.trim()).filter(Boolean),
        },
      }),
    );

  if (draft)
    return (
      <Panel
        title="Edit voice"
        aside={
          <span className="flex flex-wrap items-center gap-2">
            <span role="status" className="text-[11px] text-ink2">
              {fingerprint(draft) === unsaved.base ? "" : "Unsaved changes"}
            </span>
            <button type="button" onClick={() => dropDraft("voice", property)} disabled={saving} className="rn-btn rn-btn-sm">
              Cancel
            </button>
            <button type="button" onClick={() => void save()} disabled={saving} aria-busy={saving || undefined} className="rn-btn rn-btn-pri rn-btn-sm">
              {saving ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Check aria-hidden />} Save
            </button>
          </span>
        }
      >
        {unsaved.error && (
          <p role="alert" className="mb-3">
            <StatusMark tone="bad" wrap>
              {`${unsaved.error} Your changes are still here.`}
            </StatusMark>
          </p>
        )}
        {!saving && unsaved.base !== fingerprint(voice) && (
          <p className="mb-3">
            <StatusMark tone="mid" wrap>
              The saved voice changed after you started editing. Saving replaces it with yours.
            </StatusMark>
          </p>
        )}
        <fieldset disabled={saving} className="grid min-w-0 grid-cols-2 gap-3">
          <Labeled label="Summary" className="col-span-2">
            <textarea rows={2} value={draft.summary} onChange={(e) => edit({ summary: e.target.value })} className="rn-in resize-y" />
          </Labeled>

          <Labeled label="Tone (comma-separated)">
            <input
              value={draft.tone.join(", ")}
              onChange={(e) => edit({ tone: e.target.value.split(",").map((s) => s.replace(/^\s+/, "")) })}
              className="rn-in"
            />
          </Labeled>

          <Labeled label="Person">
            <input value={draft.person} onChange={(e) => edit({ person: e.target.value })} className="rn-in" />
          </Labeled>

          <Labeled label="Casing" className="col-span-2">
            <textarea rows={2} value={draft.casing} onChange={(e) => edit({ casing: e.target.value })} className="rn-in resize-y" />
          </Labeled>

          <Labeled label="Sentence shape">
            <input value={draft.sentenceShape} onChange={(e) => edit({ sentenceShape: e.target.value })} className="rn-in" />
          </Labeled>

          <Labeled label="Emoji policy">
            <input value={draft.emoji} onChange={(e) => edit({ emoji: e.target.value })} className="rn-in" />
          </Labeled>

          <Labeled label="Do (one per line)">
            <textarea rows={5} value={draft.do.join("\n")} onChange={(e) => edit({ do: e.target.value.split("\n") })} className="rn-in resize-y" />
          </Labeled>

          <Labeled label="Don't (one per line)">
            <textarea rows={5} value={draft.dont.join("\n")} onChange={(e) => edit({ dont: e.target.value.split("\n") })} className="rn-in resize-y" />
          </Labeled>

          <Labeled label="On-brand headlines (one per line)" className="col-span-2">
            <textarea rows={4} value={draft.headlines.join("\n")} onChange={(e) => edit({ headlines: e.target.value.split("\n") })} className="rn-in resize-y" />
          </Labeled>
        </fieldset>
      </Panel>
    );

  if (!voice)
    return (
      <p className="rounded-lg border border-line bg-panel p-4 text-xs text-ink2">
        No voice rules yet. Click <b className="font-semibold text-ink">Re-extract</b> above to write them.
      </p>
    );

  return (
    <div className="flex flex-wrap items-start gap-3 text-xs">
      <section aria-label="Voice" className="flex min-w-0 flex-1 basis-[320px] flex-col gap-4 rounded-lg border border-line bg-panel p-4">
        <div className="flex items-start justify-between gap-4">
          <p className="min-w-0 text-[16px] leading-[25px] text-pretty text-ink [overflow-wrap:anywhere]">{voice.summary}</p>
          <button
            type="button"
            onClick={() => editDraft("voice", property, JSON.parse(JSON.stringify(voice)) as BrandVoice, voice)}
            className="rn-btn rn-btn-sm"
          >
            <Pencil aria-hidden /> Edit
          </button>
        </div>

        {voice.tone.length > 0 && (
          <ul aria-label="Tone" className="flex flex-wrap gap-1.5">
            {voice.tone.map((t) => (
              <li key={t} className="rounded-md bg-tint px-2.5 py-1 font-medium text-ink">
                {t}
              </li>
            ))}
          </ul>
        )}

        <dl className="flex flex-col gap-2.5">
          <Row k="Person" val={voice.person} />
          <Row k="Casing" val={voice.casing} />
          <Row k="Sentences" val={voice.sentenceShape} />
          <Row k="Emoji" val={voice.emoji} />
        </dl>
      </section>

      <div className="flex min-w-0 flex-1 basis-[320px] flex-col gap-3">
        {voice.headlines.length > 0 && (
          <section aria-label="On-brand headlines" className="rounded-lg border border-line bg-panel p-4">
            <h2 className="font-semibold text-ink">On-brand headlines</h2>
            <ul className="mt-2.5 flex flex-col gap-2.5" style={{ fontFamily: fontStack(brain.fonts?.sans) }}>
              {voice.headlines.map((h, i) => (
                <li key={i} className="text-[20px] leading-[26px] font-bold text-ink [overflow-wrap:anywhere]">
                  {h}
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3">
          <section aria-label="Do" className="rounded-lg border border-line bg-panel p-4">
            <h2 className="flex items-center gap-1.5 font-semibold text-ink">
              <Check aria-hidden className="size-3.5 text-ok" strokeWidth={2.5} /> Do
            </h2>
            <ul className="mt-2.5 flex flex-col gap-2 leading-[18px] text-ink">
              {voice.do.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          </section>

          <section aria-label="Don't" className="rounded-lg border border-line bg-panel p-4">
            <h2 className="flex items-center gap-1.5 font-semibold text-ink">
              <X aria-hidden className="size-3.5 text-bad" strokeWidth={2.5} /> {"Don't"}
            </h2>
            <ul className="mt-2.5 flex flex-col gap-2 leading-[18px] text-ink">
              {voice.dont.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
