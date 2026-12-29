"use client";

import type { BrandBrain, BrandColor } from "@/lib/brand/types";
import { BrandLetter, BrandPicture } from "./BrandPicture";
import { Panel } from "./Panel";
import { brandPaper, fontStack, safeColor, safeGradient } from "./util";

/**
 * Identity tab: the extracted palette, signature gradient, typography, logo and
 * homepage screenshot.
 */

function Swatches({ title, colors, big = false }: { title: string; colors: BrandColor[]; big?: boolean }) {
  if (!colors.length) return null;
  return (
    <div className="min-w-0">
      <h3 className="mb-2 font-semibold text-ink">{title}</h3>
      <ul className={`grid ${big ? "grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2.5" : "grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-2"}`}>
        {colors.map((c, i) => {
          const name = c.name || c.role;
          return (
            <li key={c.hex + i} className="flex min-w-0 flex-col gap-1.5">
              <span aria-hidden className={`rounded-lg border border-line ${big ? "h-[92px]" : "h-[52px]"}`} style={{ backgroundColor: safeColor(c.hex) ?? undefined }} />
              <span className="min-w-0">
                {name && (
                  <span title={name} className="block truncate font-medium text-ink">
                    {name}
                  </span>
                )}
                <span className="block truncate font-mono text-[11px] text-ink2">{c.hex}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const SAMPLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789";

export function IdentityTab({ brain }: { brain: BrandBrain }) {
  const { colors, fonts } = brain;
  const gradient = safeGradient(colors?.signatureGradient);
  const { paper, ink } = brandPaper(brain);
  const face = fontStack(fonts?.sans);

  return (
    <div className="flex flex-wrap items-start gap-3">
      <Panel title="Colors and typography" className="grow-[2] basis-[440px]" bodyClass="flex flex-col gap-[18px] p-4">
        {colors && <Swatches big title="Brand" colors={colors.brand} />}
        {colors && (colors.neutrals.length > 0 || colors.semantic.length > 0) && (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(230px,100%),1fr))] gap-x-6 gap-y-[18px]">
            <Swatches title="Neutrals" colors={colors.neutrals} />
            <Swatches title="Semantic" colors={colors.semantic} />
          </div>
        )}
        {gradient && (
          <div>
            <h3 className="mb-2 font-semibold text-ink">Signature gradient</h3>
            <span role="img" aria-label={`Signature gradient: ${gradient}`} title={gradient} className="block h-12 rounded-lg border border-line" style={{ backgroundImage: gradient }} />
          </div>
        )}
        {fonts && (
          <div>
            <h3 className="mb-2 font-semibold text-ink">Typography</h3>
            <p className="text-[34px] leading-[42px] font-bold text-ink [overflow-wrap:anywhere]" style={{ fontFamily: face }}>
              {brain.name}
            </p>
            {fonts.families.length > 0 ? (
              <ul className="mt-2.5 grid grid-cols-[repeat(auto-fill,minmax(min(190px,100%),1fr))] gap-2.5">
                {fonts.families.map((f) => (
                  <li key={f.family} className="flex min-w-0 flex-col gap-1.5 rounded-md bg-raise px-3 py-2.5">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-ink">{f.family}</span>
                      <span className="rn-tag">{f.source}</span>
                    </span>
                    <span aria-hidden className="text-[40px] leading-[46px] text-ink" style={{ fontFamily: fontStack(f.family) }}>
                      Aa
                    </span>
                    <span aria-hidden className="text-[13px] leading-[19px] text-ink2 [overflow-wrap:anywhere]" style={{ fontFamily: fontStack(f.family) }}>
                      {SAMPLE}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              fonts.sans && <p className="mt-1 text-ink2">{fonts.sans}</p>
            )}
          </div>
        )}
        {!colors && !fonts && <p className="text-ink2">No colors or fonts were read from this site.</p>}
      </Panel>

      <Panel title="Logo & screenshot" className="grow basis-[260px]" bodyClass="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-3 rounded-lg border border-line px-[18px] py-4" style={{ backgroundColor: paper }}>
          <BrandPicture
            src={brain.logoUrl}
            alt={`${brain.name} logo`}
            className="max-h-12 max-w-[60%] shrink-0 object-contain"
            fallback={<BrandLetter name={brain.name} className="size-11 text-lg" />}
          />
          <span aria-hidden className="min-w-0 text-[18px] leading-6 font-bold [overflow-wrap:anywhere]" style={{ color: ink, fontFamily: face }}>
            {brain.name}
          </span>
        </div>
        <BrandPicture
          src={brain.screenshotUrl}
          alt={`Screenshot of the ${brain.name} homepage`}
          className="w-full rounded-lg border border-line"
          fallback={
            <p className="text-ink2">{brain.screenshotUrl ? "The screenshot could not be loaded." : "No screenshot (sidecar was unavailable)."}</p>
          }
        />
      </Panel>
    </div>
  );
}
