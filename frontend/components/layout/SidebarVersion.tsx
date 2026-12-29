import { BrandMark } from "@/components/ui/BrandMark";

/** The end of the sidebar: the app's name and this build's version. */
export function SidebarVersion({ version, mini }: { version: string; mini: boolean }) {
  return (
    <div className={mini ? "flex flex-col items-center gap-1" : "flex min-w-0 items-center gap-1.5"}>
      {!mini && (
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-ink2">
          <BrandMark size={16} decorative />
          <span className="truncate">RanknestAI</span>
        </span>
      )}
      <span className="shrink-0 text-[11px] text-ink3">v{version}</span>
    </div>
  );
}
