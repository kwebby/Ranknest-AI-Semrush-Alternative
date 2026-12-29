"use client";

import { useEffect, useRef } from "react";
import { Download, X } from "lucide-react";
import { DIALOG_LAYER, Picture, ownPicture } from "@/components/carousels/parts";
import { useModal } from "@/components/kb/useModal";
import type { ThumbVariant } from "@/lib/thumbs/types";
import { DownloadLink } from "./VariantRow";

/** A variation at full size. Clicking outside the picture or pressing Escape closes it. */
export function Lightbox({ variant, title, onClose }: { variant: ThumbVariant | null; title: string; onClose: () => void }) {
  return variant ? <Open variant={variant} title={title} onClose={onClose} /> : null;
}

function Open({ variant, title, onClose }: { variant: ThumbVariant; title: string; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useModal(box, { onClose, first: close });
  const name = `${title || "Thumbnail"} · variation ${variant.idx + 1}`;

  // The page must not scroll behind it.
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = before;
    };
  }, []);

  return (
    <div className={`rn-scrim ${DIALOG_LAYER} flex items-center justify-center p-4`} role="presentation" onClick={onClose}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={name}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="rn-dialog flex max-h-full max-w-[1040px] flex-col overflow-hidden text-xs focus:outline-none"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2">
          <h2 className="min-w-0 flex-1 truncate font-semibold text-ink">{name}</h2>
          <DownloadLink variant={variant} title={title} className="rn-btn rn-btn-sm">
            <Download aria-hidden /> Download
          </DownloadLink>
          <button ref={close} type="button" onClick={onClose} aria-label="Close" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
            <X aria-hidden />
          </button>
        </div>
        <Picture src={ownPicture(variant.imageUrl)} alt={name} className="block min-h-0 max-w-full object-contain" style={{ maxHeight: "calc(100dvh - 120px)" }} eager />
        <p className="shrink-0 px-4 py-2 text-center text-[11px] text-ink2">Click outside or press Escape to close</p>
      </div>
    </div>
  );
}
