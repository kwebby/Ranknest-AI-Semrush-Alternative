"use client";

import { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronUp, FileText, Loader2, Plus, Trash2, X } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { StatusMark } from "@/components/v2/StatusMark";
import { defaultFormats } from "@/lib/brand/formats";
import type { ContentFormat, FormatSection } from "@/lib/brand/types";
import { askBrand, explain, postJson, type Problem } from "./api";
import { dropDraft, editDraft, fingerprint, saveDraft, useDraft } from "./drafts";
import { LoadProblem } from "./LoadProblem";
import { cleanPropertyName } from "./util";

/**
 * Formats tab: the content skeletons AI Flow writes into — an ordered list of
 * sections per format, each with a heading and guidance the model must satisfy.
 *
 * The editor is intentionally more permissive than the built-in formats: it offers
 * "custom" section kinds and extra format types (landing, email, custom) so a user
 * can build a skeleton the presets don't cover.
 *
 * Nothing autosaves, so a half-finished edit is never pushed to /api/brand/formats. Changes are a
 * draft (./drafts): they're kept when the user changes tab or page, and when saving doesn't work.
 *
 * Nothing can be edited until the saved formats have loaded. Showing the defaults instead would let
 * Save replace the user's own formats with them.
 */

const SECTION_KINDS = ["intro", "h2", "body", "faq", "cta", "custom"] as const;
const FORMAT_TYPES = [
  "blog",
  "landing",
  "pricing",
  "social_linkedin",
  "social_x",
  "social_instagram",
  "email",
  "custom",
] as const;

type EditorSectionKind = (typeof SECTION_KINDS)[number];
type EditorFormatType = (typeof FORMAT_TYPES)[number];

type EditorSection = Omit<FormatSection, "kind"> & { kind: EditorSectionKind };
type EditorFormat = Omit<ContentFormat, "type" | "sections"> & {
  type: EditorFormatType;
  sections: EditorSection[];
};

/** Which logo a social format shows. */
const LOGO: Partial<Record<EditorFormatType, string>> = { social_linkedin: "linkedin", social_x: "x", social_instagram: "instagram" };

/** Each kind of section as the lines of a small page: [width %, height px, strong]. */
const LINES: Record<EditorSectionKind, [number, number, boolean][]> = {
  intro: [[70, 6, true], [100, 3, false], [86, 3, false]],
  h2: [[52, 5, true], [100, 3, false], [92, 3, false], [64, 3, false]],
  body: [[100, 3, false], [94, 3, false], [100, 3, false], [58, 3, false]],
  faq: [[60, 4, true], [88, 3, false], [66, 4, true], [80, 3, false]],
  cta: [[44, 10, true]],
  custom: [[48, 5, true], [100, 3, false], [72, 3, false]],
};

/** Counter + clock so ids stay unique within a session without pulling in a uuid dep. */
let seq = 0;
const uid = (prefix: string) => `${prefix}_${(seq++).toString(36)}${Math.abs(Date.now() % 1e5).toString(36)}`;

function newSection(kind: EditorSectionKind = "h2", heading = "", guidance = ""): EditorSection {
  return { id: uid("sec"), kind, heading, guidance };
}

function newFormat(name = "New format"): EditorFormat {
  return {
    id: uid("fmt"),
    name,
    type: "custom",
    isSocial: false,
    sections: [newSection("intro", "Introduction", "Hook the reader and frame the topic.")],
  };
}

/** Give it the property as its key too: what it has loaded is only that property's. */
export function FormatsTab({ property }: { property: string }) {
  const site = cleanPropertyName(property);
  const draft = useDraft<EditorFormat[]>("formats", property);
  const saving = !!draft?.saving;
  const [saved, setSaved] = useState<EditorFormat[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [discarding, setDiscarding] = useState(false);

  const loaded = !!saved;
  useEffect(() => {
    // Once. After a save, what it answered is shown, and one that was refused keeps the edits on screen.
    // A save that's still running was started before the user left this tab, so wait to load what it saved.
    if (loaded || saving) return;
    // Only the latest answer counts. React runs this twice in development, and the slower answer
    // replaced whatever had been edited since the first one.
    let live = true;
    queueMicrotask(async () => {
      if (!live) return;
      const { data, problem: wrong } = await askBrand<{ formats?: EditorFormat[] }>(property, `/api/brand/formats?property=${encodeURIComponent(property)}`, { cache: "no-store" });
      if (!live) return;
      if (data?.formats) setSaved(data.formats);
      setProblem(wrong ?? (data.formats ? null : "failed"));
    });
    return () => {
      live = false;
    };
  }, [property, loaded, saving, attempt]);

  const formats = saved && (draft?.value ?? saved);

  const apply = (next: EditorFormat[]) => editDraft("formats", property, next, saved);

  const patchFormat = (index: number, part: Partial<EditorFormat>) =>
    apply((formats ?? []).map((f, i) => (i === index ? { ...f, ...part } : f)));

  const patchSection = (fi: number, si: number, part: Partial<EditorSection>) =>
    apply(
      (formats ?? []).map((f, i) =>
        i === fi ? { ...f, sections: f.sections.map((s, j) => (j === si ? { ...s, ...part } : s)) } : f,
      ),
    );

  const move = (fi: number, si: number, delta: number) => {
    const format = (formats ?? [])[fi];
    const target = si + delta;
    if (target < 0 || target >= format.sections.length) return;
    const sections = [...format.sections];
    [sections[si], sections[target]] = [sections[target], sections[si]];
    patchFormat(fi, { sections });
  };

  const save = () =>
    saveDraft<EditorFormat[]>("formats", property, async (value) => {
      const { data, problem: wrong } = await askBrand<{ formats?: EditorFormat[] }>(property, "/api/brand/formats", postJson({ property, formats: value }));
      if (wrong) return explain(wrong, site, "saved");
      setSaved(data.formats ?? value);
      return null;
    });

  if (problem)
    return (
      <LoadProblem
        what="These formats"
        problem={problem}
        site={site}
        kept={!!draft}
        onRetry={() => {
          setProblem(null);
          setAttempt((n) => n + 1);
        }}
      />
    );

  if (!formats)
    return (
      <p role="status" className="flex items-center justify-center gap-2 py-12 text-xs text-ink2">
        <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> Loading…
      </p>
    );

  return (
    <div className="flex flex-col gap-3 text-xs">
      {/* Stays at the top, so Save is always in reach. */}
      <div className="sticky top-0 z-[6] -mt-px flex flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-bg pt-px pb-2.5">
        <p className="min-w-0 max-w-[78ch] flex-1 basis-[320px] text-ink2">
          Content skeletons the AI Flow writes into — sections from start to finish. Used to generate blog posts, pages &amp; social.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="text-[11px] text-ink2">
            {draft ? "Unsaved changes" : ""}
          </span>
          {draft && (
            <button type="button" aria-haspopup="dialog" onClick={() => setDiscarding(true)} disabled={saving} className="rn-btn">
              Discard changes
            </button>
          )}
          <button type="button" onClick={() => apply([...formats, newFormat()])} disabled={saving} className="rn-btn">
            <Plus aria-hidden /> Add format
          </button>
          <button type="button" onClick={() => void save()} disabled={saving || !draft} aria-busy={saving || undefined} className="rn-btn rn-btn-pri">
            {saving ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Check aria-hidden />} Save
          </button>
        </div>
        {draft?.error && (
          <p role="alert" className="basis-full">
            <StatusMark tone="bad" wrap>
              {`${draft.error} Your changes are still here.`}
            </StatusMark>
          </p>
        )}
        {draft && !saving && draft.base !== fingerprint(saved) && (
          <p className="basis-full">
            <StatusMark tone="mid" wrap>
              The saved formats changed after you started editing. Saving replaces them with yours.
            </StatusMark>
          </p>
        )}
      </div>

      <fieldset disabled={saving} className="flex min-w-0 flex-col gap-3">
        {formats.map((format, fi) => {
          const logo = LOGO[format.type];
          const name = format.name || "this format";
          return (
            <section key={format.id} aria-label={format.name || "Untitled format"} className="overflow-hidden rounded-lg border border-line bg-panel">
              <div className="flex flex-wrap items-center gap-2 border-b border-line py-2 pr-2 pl-3">
                {logo ? <BrandIcon name={logo} size={20} /> : <FileText aria-hidden className="mx-0.5 size-4 shrink-0 text-ink2" />}
                <input
                  value={format.name}
                  onChange={(e) => patchFormat(fi, { name: e.target.value })}
                  aria-label="Format name"
                  className="rn-in !w-48 font-semibold"
                />
                <select
                  value={format.type}
                  onChange={(e) => {
                    const type = e.target.value as EditorFormatType;
                    patchFormat(fi, { type, isSocial: type.startsWith("social") });
                  }}
                  aria-label={`Type of ${name}`}
                  className="rn-in !w-40"
                >
                  {FORMAT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <span className="ml-auto text-[11px] text-ink2 tabular-nums">{format.sections.length === 1 ? "1 section" : `${format.sections.length} sections`}</span>
                <button
                  type="button"
                  onClick={() => apply(formats.filter((_, i) => i !== fi))}
                  aria-label={`Delete ${name}`}
                  title="Delete format"
                  className="rn-btn rn-btn-quiet rn-btn-icon hover:text-danger"
                >
                  <Trash2 aria-hidden />
                </button>
              </div>

              <div className="flex items-start">
                {/* What the finished page looks like, drawn from its sections. */}
                <div aria-hidden className="w-[150px] shrink-0 py-3.5 pl-3.5 max-[1060px]:hidden">
                  <div className="flex flex-col gap-2.5 rounded-md border border-line2 bg-sunk p-3">
                    {format.sections.map((section) => (
                      <span key={section.id} className="flex flex-col gap-1">
                        {(LINES[section.kind] ?? LINES.custom).map(([width, height, strong], i) => (
                          <span key={i} className={`rounded-[2px] ${section.kind === "cta" ? "bg-acc" : strong ? "bg-ink3" : "bg-line2"}`} style={{ width: `${width}%`, height }} />
                        ))}
                      </span>
                    ))}
                    {!format.sections.length && <span className="h-8" />}
                  </div>
                </div>

                <div className="min-w-0 flex-1">
                  <ol>
                    {format.sections.map((section, si) => {
                      const at = `section ${si + 1} of ${name}`;
                      return (
                        <li key={section.id} className="flex items-start gap-1.5 border-t border-line px-2.5 py-2 first:border-t-0">
                          <span className="flex shrink-0 flex-col">
                            <button
                              type="button"
                              onClick={() => move(fi, si, -1)}
                              disabled={si === 0}
                              aria-label={`Move ${at} up`}
                              title="Move up"
                              className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm"
                            >
                              <ChevronUp aria-hidden />
                            </button>
                            <button
                              type="button"
                              onClick={() => move(fi, si, 1)}
                              disabled={si === format.sections.length - 1}
                              aria-label={`Move ${at} down`}
                              title="Move down"
                              className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm"
                            >
                              <ChevronDown aria-hidden />
                            </button>
                          </span>

                          <div className="grid min-w-0 flex-1 grid-cols-[96px_minmax(0,1fr)] gap-1.5">
                            <select
                              value={section.kind}
                              onChange={(e) => patchSection(fi, si, { kind: e.target.value as EditorSectionKind })}
                              aria-label={`Kind of ${at}`}
                              className="rn-in h-fit"
                            >
                              {SECTION_KINDS.map((k) => (
                                <option key={k} value={k}>
                                  {k}
                                </option>
                              ))}
                            </select>
                            <input
                              value={section.heading}
                              onChange={(e) => patchSection(fi, si, { heading: e.target.value })}
                              aria-label={`Heading of ${at}`}
                              placeholder="Section heading"
                              className="rn-in"
                            />
                            <textarea
                              value={section.guidance}
                              onChange={(e) => patchSection(fi, si, { guidance: e.target.value })}
                              rows={2}
                              aria-label={`Guidance for ${at}`}
                              placeholder="What this section must cover…"
                              className="rn-in col-start-2 resize-y"
                            />
                          </div>

                          <button
                            type="button"
                            onClick={() => patchFormat(fi, { sections: format.sections.filter((_, j) => j !== si) })}
                            aria-label={`Remove ${at}`}
                            title="Remove section"
                            className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm hover:text-danger"
                          >
                            <X aria-hidden />
                          </button>
                        </li>
                      );
                    })}
                  </ol>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-2.5 py-2">
                    <button type="button" onClick={() => patchFormat(fi, { sections: [...format.sections, newSection()] })} className="rn-btn rn-btn-quiet rn-btn-sm">
                      <Plus aria-hidden /> Add section
                    </button>

                    {format.isSocial && (
                      <label className="flex items-center gap-2 text-ink2">
                        Max chars
                        <input
                          type="number"
                          value={format.constraints?.maxChars ?? ""}
                          onChange={(e) =>
                            patchFormat(fi, {
                              constraints: {
                                ...format.constraints,
                                maxChars: e.target.value ? +e.target.value : undefined,
                              },
                            })
                          }
                          className="rn-in !w-24"
                        />
                      </label>
                    )}
                  </div>
                </div>
              </div>
            </section>
          );
        })}

        <button type="button" onClick={() => apply(defaultFormats() as EditorFormat[])} className="rn-btn rn-btn-quiet self-start">
          Reset to default formats
        </button>
      </fieldset>

      {discarding && draft && (
        <ConfirmDialog
          title={`Discard your changes to the formats of ${site}?`}
          confirmLabel="Discard"
          detail="This removes the changes you haven't saved. The saved formats stay as they are. This can't be undone."
          onConfirm={() => {
            setDiscarding(false);
            dropDraft("formats", property);
          }}
          onCancel={() => setDiscarding(false)}
        />
      )}
    </div>
  );
}
