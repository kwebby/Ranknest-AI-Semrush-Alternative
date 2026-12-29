import { Notice } from "@/components/airesponses/parts";
import { SiteText } from "@/components/v2/SiteIcon";
import { usedText } from "./model";

/**
 * Which competitors a report used. A saved report opens for free whatever its competitors are, so the
 * page always says which ones it used, and whether they're the ones in the form. AI chat can choose
 * them, so any site they name is untrusted.
 */
export function UsedCompetitors({ used }: { used: readonly string[] | null }) {
  return (
    <span className="[overflow-wrap:anywhere]">
      Competitors: <SiteText untrusted>{usedText(used)}</SiteText>
    </span>
  );
}

/** The report's competitors aren't the ones in the form, or nobody knows what they were. `onAsk` asks before a new analysis. */
export function DifferentCompetitors({ used, chosen, onAsk }: { used: readonly string[] | null; chosen: readonly string[]; onAsk: () => void }) {
  return (
    <Notice
      tone="mid"
      status={used ? "Different competitors" : "Competitors not known"}
      action={
        <button type="button" onClick={onAsk} className="rn-btn rn-btn-sm">
          {chosen.length ? "Run with these competitors" : "Run and find competitors"}
        </button>
      }
    >
      <SiteText untrusted>
        {[
          !used
            ? "It isn’t known which competitors this saved report used, because it was saved before the app kept them."
            : used.length
              ? `This report used ${used.join(", ")}.`
              : "This report found its own competitors.",
          chosen.length ? `You chose ${chosen.join(", ")}.` : "You left competitors empty, so a new analysis finds its own.",
          "A new analysis costs money, so it asks first.",
        ].join(" ")}
      </SiteText>
    </Notice>
  );
}
