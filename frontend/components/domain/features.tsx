import type { ReactNode } from "react";
import { CircleQuestionMark, Film, Image as ImageIcon, MapPin, MessagesSquare, Newspaper, ShoppingBag, Sparkles, Star } from "lucide-react";

/** The search features a keyword's results page shows, as icons with names. */
export const SERP_FEATURE: Record<string, { icon: ReactNode; label: string }> = {
  ai_overview: { icon: <Sparkles className="h-3.5 w-3.5" />, label: "AI Overview" },
  featured_snippet: { icon: <Star className="h-3.5 w-3.5" />, label: "Featured snippet" },
  people_also_ask: { icon: <CircleQuestionMark className="h-3.5 w-3.5" />, label: "People Also Ask" },
  video: { icon: <Film className="h-3.5 w-3.5" />, label: "Video" },
  images: { icon: <ImageIcon className="h-3.5 w-3.5" />, label: "Image pack" },
  local_pack: { icon: <MapPin className="h-3.5 w-3.5" />, label: "Local pack" },
  shopping: { icon: <ShoppingBag className="h-3.5 w-3.5" />, label: "Shopping" },
  popular_products: { icon: <ShoppingBag className="h-3.5 w-3.5" />, label: "Products" },
  top_stories: { icon: <Newspaper className="h-3.5 w-3.5" />, label: "Top stories" },
  discussions_and_forums: { icon: <MessagesSquare className="h-3.5 w-3.5" />, label: "Discussions" },
};

export function SerpFeatures({ types }: { types: string[] }) {
  const known = types.filter((t) => SERP_FEATURE[t]);
  if (!known.length) return <span className="text-ink3">—</span>;
  return (
    <span className="inline-flex items-center gap-1 text-ink2">
      {known.slice(0, 5).map((t) => (
        <span key={t} role="img" title={SERP_FEATURE[t].label} aria-label={SERP_FEATURE[t].label}>
          {SERP_FEATURE[t].icon}
        </span>
      ))}
    </span>
  );
}
