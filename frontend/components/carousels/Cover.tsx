import { Images } from "lucide-react";
import { presetStyle } from "@/lib/carousels/preset-style";
import type { CarouselListItem } from "@/lib/carousels/useCarousels";
import { Picture, ownPicture } from "./parts";

/** A saved carousel's first picture, or its style's colours until it has one. */
export function Cover({ carousel, className = "" }: { carousel: Pick<CarouselListItem, "cover" | "presetId">; className?: string }) {
  const style = presetStyle(carousel.presetId);
  return (
    <Picture
      src={ownPicture(carousel.cover)}
      className={`block aspect-[4/5] w-full object-cover ${className}`}
      stand={
        <span aria-hidden className={`flex aspect-[4/5] w-full items-center justify-center ${className}`} style={{ background: style.bg, color: style.fg }}>
          <Images className="size-6 opacity-60" />
        </span>
      }
    />
  );
}
