"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ImageUp, Plus, Trash2 } from "lucide-react";
import { Button, Checkbox, Note, Panel, Segmented, Skeleton } from "@/components/settings/ui";
import { Field, INPUT_CLASS, SiteInput } from "@/components/settings/primitives";
import { SettingsPage, usePanelBeside } from "@/components/settings/SettingsPage";
import { REPORT_LABELS } from "@/lib/reports/audit/labels";
import {
  KIT_LIMITS,
  REPORT_FONTS,
  REPORT_PAGE_SIZES,
  SYSTEM_FONT_ID,
  emptyKit,
  normalizeHex,
  type ReportBrandKit,
  type ReportFont,
} from "@/lib/reports/brand/types";
import { ReportRequestError, reportFetch } from "./reportClient";

/**
 * Settings → Report branding: the user's own look for client PDF reports (lib/reports/brand).
 *
 * The form edits a draft; Save in the header stores all of it at once (a logo upload is staged
 * until then, and Discard drops it). Next to the form, the cover of a sample report wears the
 * draft: it is the real report template, rendered by the server and shown in a sandboxed frame,
 * so fonts, colours and the logo look exactly as they will print. The form and the preview scroll
 * separately, so the cover stays in view while any setting changes.
 */

const COLOR_ROLES = [
  { label: "Primary", hint: "Cover band, numbers, the Now column" },
  { label: "Secondary", hint: "Supporting text and rules" },
  { label: "Accent", hint: "Highlights and coverage bars" },
];
const PAGE_PX = { A4: { w: 794, h: 1123 }, Letter: { w: 816, h: 1056 } } as const;
/** The cover's width on screen: smaller in a small window, to leave the form enough room. */
const PREVIEW_W = { wide: 300, narrow: 220 };

const comparable = (k: ReportBrandKit) => JSON.stringify({ ...k, updatedAt: null });

function FontSelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const group = (kind: ReportFont["kind"]) => REPORT_FONTS.filter((f) => f.kind === kind);
  return (
    <select id={id} className={INPUT_CLASS} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value={SYSTEM_FONT_ID}>System font (no download)</option>
      <optgroup label="Sans serif">
        {group("sans").map((f) => (
          <option key={f.id} value={f.id}>
            {f.family}
          </option>
        ))}
      </optgroup>
      <optgroup label="Serif">
        {group("serif").map((f) => (
          <option key={f.id} value={f.id}>
            {f.family}
          </option>
        ))}
      </optgroup>
    </select>
  );
}

function ColorRow({
  index,
  value,
  onChange,
  onRemove,
}: {
  index: number;
  value: string;
  onChange: (v: string) => void;
  onRemove: () => void;
}) {
  const [text, setText] = useState(value.toUpperCase());
  useEffect(() => setText(value.toUpperCase()), [value]);
  const role = COLOR_ROLES[index];
  const valid = normalizeHex(text) !== null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <input
        type="color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`${role.label} colour`}
        className="h-9 w-11 shrink-0 cursor-pointer rounded-md border border-line2 bg-raise p-[3px] focus-visible:outline-2 focus-visible:outline-acc"
      />
      <div className="min-w-0 flex-1 basis-36">
        <div className="text-xs font-medium text-ink">{role.label}</div>
        <div className="text-[11px] leading-4 text-ink2">{role.hint}</div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {/* INPUT_CLASS is w-full: the wrapper sets the width, so the row stays one line. */}
        <div className="w-[104px]">
          <input
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              const hex = normalizeHex(e.target.value);
              if (hex) onChange(hex);
            }}
            onBlur={() => setText(value.toUpperCase())}
            aria-label={`${role.label} colour, hex`}
            aria-invalid={!valid || undefined}
            spellCheck={false}
            className={`${INPUT_CLASS} font-mono ${valid ? "" : "!border-bad"}`}
          />
        </div>
        <Button
          variant="quiet"
          className="rn-btn-icon"
          onClick={onRemove}
          aria-label={`Remove the ${role.label.toLowerCase()} colour`}
          title={`Remove the ${role.label.toLowerCase()} colour`}
        >
          <Trash2 aria-hidden />
        </Button>
      </div>
    </div>
  );
}

function CoverPreview({ kit, ready, width }: { kit: ReportBrandKit; ready: boolean; width: number }) {
  const [html, setHtml] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const key = comparable(kit);
  useEffect(() => {
    if (!ready) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setBusy(true);
      try {
        const res = await reportFetch<{ html: string; missingFonts: string[] }>("/api/reports/brand/preview", {
          method: "POST",
          body: { kit: JSON.parse(key) },
          signal: ctrl.signal,
        });
        setHtml(res.html);
        setMissing(res.missingFonts ?? []);
        setFailed(false);
      } catch (err) {
        if ((err as { name?: string })?.name !== "AbortError") setFailed(true);
      } finally {
        if (!ctrl.signal.aborted) setBusy(false);
      }
    }, 450);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [key, ready]);

  const page = PAGE_PX[kit.pageSize];
  const scale = width / page.w;
  // Word for word what the template prints at the bottom left (lib/reports/audit/template.ts).
  const footer = [kit.footer || kit.preparedBy || kit.name, kit.madeWith ? REPORT_LABELS.madeWith : ""].filter(Boolean).join("  ·  ");
  return (
    <Panel title="Cover preview" action={<span className="text-[11px] text-ink2">{kit.pageSize === "A4" ? "A4" : "US Letter"}</span>} flush>
      <div className="flex flex-col items-center gap-4 bg-bg px-5 py-[18px] [background-image:radial-gradient(var(--dots)_1px,transparent_1px)] [background-size:20px_20px]">
        <div
          className="relative shrink-0 overflow-hidden bg-white ring-1 ring-line2"
          style={{ width, height: Math.round(page.h * scale) }}
          aria-busy={busy || undefined}
        >
          {html ? (
            <iframe
              title="Cover of a sample report with this branding"
              sandbox=""
              srcDoc={html}
              tabIndex={-1}
              className={`pointer-events-none absolute left-0 top-0 origin-top-left border-0 transition-opacity motion-reduce:transition-none ${busy ? "opacity-70" : "opacity-100"}`}
              style={{ width: page.w, height: page.h, transform: `scale(${scale})` }}
            />
          ) : failed ? (
            <span className="flex h-full items-center justify-center text-xs text-[#5c636d]">No preview</span>
          ) : (
            <Skeleton className="h-full w-full !rounded-none" />
          )}
        </div>
        {footer && (
          <div
            role="img"
            aria-label={`Footer on every page after the cover: ${footer}`}
            className="flex justify-between gap-4 bg-white px-[8%] py-2.5 text-[9px] leading-3 text-[#5c636d] ring-1 ring-line2"
            style={{ width }}
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">{footer}</span>
            <span className="shrink-0">{REPORT_LABELS.pageWord} 2</span>
          </div>
        )}
      </div>
      <div className="flex flex-col gap-2.5 px-4 py-3">
        <p className="text-[11px] leading-4 text-ink2">
          A sample report. Your text and numbers come from each audit.
          {footer && " The strip below the cover is the footer on every later page."}
        </p>
        {missing.length > 0 && (
          <Note tone="warn">
            {missing.join(" and ")} could not be downloaded just now, so the preview uses the system font. Reports do the same until it can be.
          </Note>
        )}
        {failed && <Note tone="error">The preview could not be drawn. Your settings can still be saved.</Note>}
      </div>
    </Panel>
  );
}

export function ReportBrandingPage() {
  const [saved, setSaved] = useState<ReportBrandKit | null>(null);
  const [draft, setDraft] = useState<ReportBrandKit>(emptyKit());
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [savedLogoUrl, setSavedLogoUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const wide = usePanelBeside();

  const load = async () => {
    setLoadError(null);
    try {
      const res = await reportFetch<{ kit: ReportBrandKit; logoUrl: string | null }>("/api/reports/brand");
      setSaved(res.kit);
      setDraft(res.kit);
      setLogoUrl(res.logoUrl);
      setSavedLogoUrl(res.logoUrl);
    } catch (err) {
      setLoadError(err instanceof ReportRequestError ? err.message : "Report branding could not be read.");
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const dirty = useMemo(() => !!saved && comparable(saved) !== comparable(draft), [saved, draft]);
  const patch = (p: Partial<ReportBrandKit>) => {
    setNotice(null);
    setDraft((d) => ({ ...d, ...p }));
  };

  const save = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await reportFetch<{ kit: ReportBrandKit; logoUrl: string | null }>("/api/reports/brand", { method: "POST", body: { kit: draft } });
      setSaved(res.kit);
      setDraft(res.kit);
      setLogoUrl(res.logoUrl);
      setSavedLogoUrl(res.logoUrl);
      setNotice({ tone: "success", text: "Saved. New client reports use this branding when their brand is My brand." });
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof ReportRequestError ? err.message : "Report branding could not be saved. Try again." });
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    if (!saved) return;
    setDraft(saved);
    setLogoUrl(savedLogoUrl);
    setNotice(null);
  };

  const upload = async (file: File) => {
    setNotice(null);
    if (file.size > KIT_LIMITS.logoBytes) {
      setNotice({ tone: "error", text: "Use a logo under 2 MB." });
      return;
    }
    setUploading(true);
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const res = await reportFetch<{ logo: NonNullable<ReportBrandKit["logo"]>; url: string }>("/api/reports/brand/logo", {
        method: "POST",
        body: { data },
      });
      setDraft((d) => ({ ...d, logo: res.logo }));
      setLogoUrl(res.url);
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof ReportRequestError ? err.message : "The logo could not be uploaded." });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const setColor = (i: number, hex: string) => patch({ colors: draft.colors.map((c, j) => (j === i ? hex : c)) });

  const frame = (body: ReactNode) => (
    <SettingsPage
      title="Report branding"
      description="Your agency's look on client PDF reports: logo, colours, fonts and the lines that say who prepared them. A report uses it when its brand is My brand."
      meta={saved ? (dirty ? "Not saved yet" : "Saved") : undefined}
      action={
        <>
          {dirty && (
            <Button variant="quiet" onClick={discard} disabled={saving}>
              Discard changes
            </Button>
          )}
          <Button variant="primary" onClick={() => void save()} busy={saving} disabled={!dirty || uploading}>
            Save
          </Button>
        </>
      }
      flush
    >
      {body}
    </SettingsPage>
  );

  if (loadError) {
    return frame(
      <div className="px-4">
        <Note tone="error" action={<Button onClick={() => void load()}>Try again</Button>}>
          {loadError}
        </Note>
      </div>,
    );
  }

  const pair = "grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr))]";
  return frame(
    <>
      {notice && (
        <div className="shrink-0 px-4 pb-3">
          <Note tone={notice.tone}>{notice.text}</Note>
        </div>
      )}
      <div className="flex min-h-0 flex-1 gap-5 px-4">
        <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto pb-(--tools-room) [scroll-padding-bottom:var(--tools-room)] *:shrink-0">
          {!saved ? (
            <div className="space-y-3" aria-hidden>
              <Skeleton className="h-44 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : (
            <>
              <Panel title="Who prepared it" description="On the cover, in the running footer and in the closing contact block.">
                <div className={pair}>
                  <Field label="Company or agency name">
                    <input className={INPUT_CLASS} value={draft.name} maxLength={KIT_LIMITS.name} placeholder="Northwind Digital" onChange={(e) => patch({ name: e.target.value })} />
                  </Field>
                  <Field label="Prepared by">
                    <input className={INPUT_CLASS} value={draft.preparedBy} maxLength={KIT_LIMITS.preparedBy} placeholder="Jane Doe, Head of SEO" onChange={(e) => patch({ preparedBy: e.target.value })} />
                  </Field>
                  <Field label="Contact line">
                    <SiteInput value={draft.contact} maxLength={KIT_LIMITS.contact} placeholder="jane@northwind.example · +44 20 7946 0000" onChange={(e) => patch({ contact: e.target.value })} />
                  </Field>
                  <Field label="Footer text">
                    <input className={INPUT_CLASS} value={draft.footer} maxLength={KIT_LIMITS.footer} placeholder="Confidential, prepared for the client" onChange={(e) => patch({ footer: e.target.value })} />
                  </Field>
                </div>
              </Panel>

              <Panel title="Logo" description="PNG, JPG, WebP or SVG, up to 2 MB. A wide logo on a transparent background prints best.">
                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex h-[72px] w-44 items-center justify-center rounded-lg border border-dashed border-line2 bg-white p-3">
                    {draft.logo && logoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={logoUrl} alt="Your logo" className="max-h-full max-w-full object-contain" />
                    ) : (
                      // The box is white in both themes (a logo is judged on the page it prints on), so the
                      // placeholder keeps a dark ink in dark mode too.
                      <span className="text-xs text-[#5c636d]">No logo</span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/svg+xml"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void upload(f);
                      }}
                    />
                    <Button onClick={() => fileRef.current?.click()} busy={uploading}>
                      {!uploading && <ImageUp aria-hidden />}
                      {draft.logo ? "Replace logo" : "Upload logo"}
                    </Button>
                    {draft.logo && (
                      <Button variant="quiet" onClick={() => patch({ logo: null })}>
                        Remove
                      </Button>
                    )}
                  </div>
                </div>
              </Panel>

              <Panel title="Colours" description="Up to three. Text that would be hard to read on white is darkened automatically.">
                <div className="flex flex-col items-stretch gap-3">
                  {draft.colors.map((c, i) => (
                    <ColorRow key={i} index={i} value={c} onChange={(hex) => setColor(i, hex)} onRemove={() => patch({ colors: draft.colors.filter((_, j) => j !== i) })} />
                  ))}
                  {draft.colors.length === 0 && <p className="text-[11px] text-ink2">No colours yet: reports use neutral slate.</p>}
                  {draft.colors.length < KIT_LIMITS.colors && (
                    <Button className="self-start" onClick={() => patch({ colors: [...draft.colors, ["#14532d", "#475569", "#16a34a"][draft.colors.length]] })}>
                      <Plus aria-hidden />
                      Add {COLOR_ROLES[draft.colors.length].label.toLowerCase()} colour
                    </Button>
                  )}
                </div>
              </Panel>

              <Panel
                title="Fonts"
                description="Fetched from Google Fonts the first time a report uses them, then kept on this computer. Offline, reports use the system font."
              >
                <div className={pair}>
                  <Field label="Headings">
                    <FontSelect id="rb-heading" value={draft.headingFont} onChange={(v) => patch({ headingFont: v })} />
                  </Field>
                  <Field label="Body text">
                    <FontSelect id="rb-body" value={draft.bodyFont} onChange={(v) => patch({ bodyFont: v })} />
                  </Field>
                </div>
              </Panel>

              <Panel title="Pages" description="Each report can still choose its own page size.">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-ink">
                    <span>Default page size</span>
                    <Segmented
                      label="Default page size"
                      value={draft.pageSize}
                      onChange={(pageSize) => patch({ pageSize })}
                      options={REPORT_PAGE_SIZES.map((s) => ({ value: s, label: s === "A4" ? "A4" : "US Letter" }))}
                    />
                  </div>
                  <Checkbox
                    checked={draft.madeWith}
                    onChange={(v) => patch({ madeWith: v })}
                    label="Show “Made with RanknestAI” in the footer"
                    hint="Off by default: the report is yours."
                  />
                </div>
              </Panel>
            </>
          )}
        </div>
        <div className="min-h-0 shrink-0 overflow-y-auto pb-(--tools-room)" style={{ width: (wide ? PREVIEW_W.wide : PREVIEW_W.narrow) + 42 }}>
          <CoverPreview kit={draft} ready={!!saved} width={wide ? PREVIEW_W.wide : PREVIEW_W.narrow} />
        </div>
      </div>
    </>,
  );
}
