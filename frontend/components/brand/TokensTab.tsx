"use client";

import type { BrandBrain } from "@/lib/brand/types";
import { Panel } from "./Panel";
import { brandPaper, fontStack, safeColor, safeShadow, safeSize } from "./util";

/**
 * Tokens tab: the design primitives lifted off the site — corner radii, the type
 * ramp and the shadow scale — each rendered as the thing it describes.
 */
export function TokensTab({ brain }: { brain: BrandBrain }) {
  const tokens = brain.tokens;
  if (!tokens) return <p className="rounded-lg border border-line bg-panel p-4 text-xs text-ink2">No tokens extracted.</p>;

  const { paper, ink } = brandPaper(brain);
  const art = { backgroundColor: paper, color: ink };
  const primary = safeColor(brain.colors?.brand[0]?.hex) ?? ink;
  const none = <span>None extracted.</span>;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        <Panel title="Radii" art={art} className="grow basis-[280px]" bodyClass="flex flex-wrap content-center items-end gap-5 px-5 py-[22px]">
          {tokens.radii.map((t) => (
            <div key={t.name} className="flex flex-col items-center gap-1">
              <span aria-hidden className="relative block size-[84px] overflow-hidden border-2" style={{ borderRadius: safeSize(t.value) ?? 0, borderColor: primary }}>
                <span className="absolute inset-0 opacity-10" style={{ backgroundColor: primary }} />
              </span>
              <span className="font-medium">{t.name}</span>
              <span className="font-mono text-[11px]">{t.value}</span>
            </div>
          ))}
          {!tokens.radii.length && none}
        </Panel>

        <Panel title="Type ramp" art={art} className="grow basis-[280px]" bodyClass="flex flex-col gap-[7px] px-5 py-[18px]">
          {tokens.type.slice(0, 8).map((t) => (
            // Capped at 34px so a 96px display size doesn't blow out the card.
            <p key={t.name} className="truncate leading-tight" style={{ fontSize: `min(${safeSize(t.value) ?? "13px"}, 34px)`, fontFamily: fontStack(brain.fonts?.sans) }}>
              {t.name} — {t.value}
            </p>
          ))}
          {!tokens.type.length && none}
        </Panel>
      </div>

      <Panel title="Shadows" art={art} bodyClass="flex flex-wrap gap-7 px-6 pt-6 pb-[30px]">
        {tokens.shadows.map((t) => (
          <div key={t.name} className="flex w-[230px] flex-col gap-3">
            <span className="block h-[76px] rounded-xl bg-white px-3 py-2.5 font-semibold text-[#111827]" style={{ boxShadow: safeShadow(t.value) ?? undefined }}>
              {t.name}
            </span>
            <span className="font-mono text-[11px] [overflow-wrap:anywhere]">{t.value}</span>
          </div>
        ))}
        {!tokens.shadows.length && none}
      </Panel>
    </div>
  );
}
