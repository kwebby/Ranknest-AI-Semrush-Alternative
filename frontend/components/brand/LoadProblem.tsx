import Link from "next/link";
import { CircleAlert, RotateCw } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { explainLoad, type Problem } from "./api";

/** In place of something that didn't load, so it never looks empty, or like another site's. */
export function LoadProblem({ what, problem, site, kept = false, onRetry }: {
  /** What didn't load, such as "This brand voice". */
  what: string;
  problem: Problem;
  site: string;
  /** There are unsaved changes, which come back once it loads. */
  kept?: boolean;
  onRetry: () => void;
}) {
  const gone = problem === "gone";
  return (
    <div role="alert" className="flex flex-col items-center gap-3 rounded-lg border border-line bg-panel px-5 py-12 text-center text-xs text-ink2">
      {gone ? <SiteIcon site={site} size={24} /> : <CircleAlert aria-hidden className="size-6 text-ink3" />}
      <h2 className="text-[13px] font-semibold text-ink">{gone ? `${site} isn't connected any more` : `${what} didn't load`}</h2>
      <p className="max-w-[60ch]">{`${explainLoad(problem)}${kept ? " Your unsaved changes are kept." : ""}`}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {!gone && (
          <button type="button" onClick={onRetry} className="rn-btn">
            <RotateCw aria-hidden /> Try again
          </button>
        )}
        {problem !== "failed" && (
          <Link href="/properties" className="rn-btn">
            Open Properties
          </Link>
        )}
      </div>
    </div>
  );
}
