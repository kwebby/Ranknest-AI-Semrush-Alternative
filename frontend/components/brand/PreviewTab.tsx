"use client";

import type { BrandBrain } from "@/lib/brand/types";
import { BrandLetter, BrandPicture } from "./BrandPicture";
import { brandPaper, fontStack, readableOn, safeColor, safeGradient } from "./util";

/**
 * Preview tab: the extracted identity applied to a mock hero — brand colour, the
 * signature gradient on the primary CTA, the brand typeface and three on-brand
 * headlines. The quickest way to sanity-check an extraction. It's a picture of a page, so
 * its buttons aren't real ones, and it keeps the brand's own colours in both themes.
 */
export function PreviewTab({ brain }: { brain: BrandBrain }) {
  const primary = safeColor(brain.colors?.brand[0]?.hex) ?? "#111827";
  const gradient = safeGradient(brain.colors?.signatureGradient);
  const fill = gradient ? { backgroundImage: gradient } : { backgroundColor: primary };
  const inGradient = gradient ? (gradient.match(/#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi) ?? []) : [];
  const ctaInk = readableOn(...(inGradient.length ? inGradient : [primary]));
  const { paper, ink } = brandPaper(brain);

  return (
    <section
      aria-label="Preview of the brand on a sample page"
      className="flex min-h-full flex-col justify-between overflow-hidden rounded-lg border border-line"
      style={{ backgroundColor: paper, color: ink, fontFamily: fontStack(brain.fonts?.sans) }}
    >
      <div className="flex flex-wrap items-center justify-between gap-8 px-[clamp(20px,5%,52px)] pt-10">
        <div className="min-w-0 flex-1 basis-[360px]">
          <p className="text-[clamp(28px,4vw,48px)] leading-[1.12] font-bold [overflow-wrap:anywhere]" style={{ color: primary }}>
            {brain.name}
          </p>
          <p className="mt-3 max-w-[34em] text-[17px] leading-[27px]">{brain.oneLiner}</p>

          <div className="mt-6 flex flex-wrap items-center gap-3 text-[14px] leading-5 font-bold">
            <span className="rounded-full px-[26px] py-[13px]" style={{ ...fill, color: ctaInk }}>
              Primary CTA
            </span>
            <span className="rounded-full bg-[#111827] px-[26px] py-[13px] text-white">Dark</span>
            <span className="rounded-full border-2 px-[22px] py-[11px]" style={{ borderColor: primary, color: primary }}>
              Outline
            </span>
          </div>
        </div>
        <BrandPicture
          src={brain.logoUrl}
          alt={`${brain.name} logo`}
          className="max-h-36 max-w-44 shrink-0 object-contain"
          fallback={<BrandLetter name={brain.name} className="size-28 text-5xl" />}
        />
      </div>

      <div>
        <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3.5 px-[clamp(20px,5%,52px)] py-9">
          {(brain.voice?.headlines ?? []).slice(0, 3).map((h, i) => (
            <li key={i} className="rounded-xl border border-black/10 bg-white px-5 py-[18px] text-[17px] leading-6 font-bold text-[#111827] [overflow-wrap:anywhere]">
              {h}
            </li>
          ))}
        </ul>
        <div aria-hidden className="h-3.5" style={fill} />
      </div>
    </section>
  );
}
