import { StatusMark } from "@/components/v2/StatusMark";

/** Scores as a mark, a number and a word. The limits are the ones the shared SpamBadge and the Toxic filter use. */

export const spamWord = (score: number): string => (score >= 30 ? "toxic" : score >= 10 ? "some risk" : "low");

export function SpamMark({ score }: { score: number | null | undefined }) {
  if (score == null) return <span className="text-ink3">—</span>;
  return (
    <StatusMark tone={score >= 30 ? "bad" : score >= 10 ? "mid" : "ok"}>
      {score}, {spamWord(score)}
    </StatusMark>
  );
}

/** How likely a subnet is to be a link network. */
export function RiskMark({ risk }: { risk: number }) {
  return (
    <StatusMark tone={risk >= 66 ? "bad" : risk >= 40 ? "mid" : "ok"}>
      {risk}, {risk >= 66 ? "high" : risk >= 40 ? "medium" : "low"}
    </StatusMark>
  );
}

/** DataForSEO ranks are 0–1000; the app shows the familiar 0–100 Domain Rating. */
export function Dr({ rank }: { rank: number }) {
  return (
    <span title="Domain Rating (0–100)" className="font-medium">
      {Math.round(rank / 10)}
    </span>
  );
}
