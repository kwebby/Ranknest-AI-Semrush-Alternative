"use client";

/**
 * An AI check's results: each engine's numbers, who the AI recommends most, the sites it reads, and every
 * prompt on every engine. Names and sites here come from AI answers: shown as text, icons only the app
 * already has (`untrusted`).
 */

import { Check, UserPlus } from "lucide-react";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import type { AiAnalysis, Cell } from "@/lib/local/ai/analyse";
import { ENGINE_ICON, ENGINE_LABEL, type AiEngine } from "@/lib/local/ai/types";
import { RaceList } from "../timeline/RaceList";
import { Card, CardHead, FOCUS } from "../ui";

export function EngineName({ engine, short = false }: { engine: AiEngine; short?: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <BrandIcon name={ENGINE_ICON[engine]} size={16} showTitle={false} />
      <span className="truncate">{short && engine === "ai_mode" ? "AI Mode" : ENGINE_LABEL[engine]}</span>
    </span>
  );
}

const pct = (v: number | null): string => (v === null ? "—" : `${Math.round(v * 100)}%`);

/** A cell's outcome as a mark and words. */
export function cellWord(c: Cell): { tone: StatusTone; word: string } {
  if (c.status === "posted" || c.status === "posting" || c.status === "asking") return { tone: "off", word: "Waiting" };
  if (c.status === "failed") return { tone: "off", word: "Failed" };
  if (c.status === "interrupted") return { tone: "off", word: "Stopped" };
  if (c.status === "lost") return { tone: "off", word: "Lost" };
  if (!c.answered) return { tone: "off", word: "No answer" };
  if (c.position === null) return { tone: "bad", word: c.cited ? "Not named, cited" : "Not named" };
  return { tone: c.position <= 3 ? "ok" : "mid", word: `#${c.position}${c.cited ? " · cited" : ""}` };
}

/** A share as a bar and its number. One colour for one measure; yours stands out by the word. */
function Bar({ value, you }: { value: number; you?: boolean }) {
  return (
    <span aria-hidden className="block h-1.5 w-full overflow-hidden rounded-sm bg-raise">
      <span className="block h-full rounded-sm" style={{ width: `${Math.max(2, Math.round(value * 100))}%`, background: you ? "var(--acc)" : "var(--s1)" }} />
    </span>
  );
}

export function EngineResults({ a }: { a: AiAnalysis }) {
  return (
    <Card as="section" padded={false} aria-labelledby="eng-head" className="flex flex-col">
      <CardHead id="eng-head" title="Each engine" />
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[560px]">
          <thead>
            <tr>
              <th scope="col">Engine</th>
              <th scope="col" className="text-right">Answers</th>
              <th scope="col" className="text-right">Named you</th>
              <th scope="col" className="w-[22%]">Share</th>
              <th scope="col" className="text-right">Average place</th>
              <th scope="col" className="text-right">Cited your site</th>
            </tr>
          </thead>
          <tbody>
            {a.engines.map((e) => (
              <tr key={e.engine}>
                <td>
                  <EngineName engine={e.engine} />
                  {(e.waiting > 0 || e.failed > 0) && (
                    <div className="text-[11px] text-ink2">
                      {[e.waiting ? `${e.waiting} waiting` : "", e.failed ? `${e.failed} didn't come back` : ""].filter(Boolean).join(" · ")}
                    </div>
                  )}
                </td>
                <td className="text-right whitespace-nowrap tabular-nums">
                  {e.answers} of {e.asked}
                </td>
                <td className="text-right tabular-nums">{e.mentioned}</td>
                <td>
                  <span className="flex items-center gap-2">
                    <span className="w-9 shrink-0 text-right tabular-nums">{pct(e.share)}</span>
                    <Bar value={e.share ?? 0} />
                  </span>
                </td>
                <td className="text-right tabular-nums">{e.avgPosition === null ? "—" : `#${e.avgPosition}`}</td>
                <td className="text-right tabular-nums">{e.cited}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** Follow a business the AI names (adds its cid to `watched`: Tracking and Competitors show it); again to stop. */
export function FollowButton({ name, on, onClick }: { name: string; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      title={on ? `Following ${name}. Click to stop.` : `Follow ${name}: Tracking and Competitors show it`}
      className={`rn-btn rn-btn-sm rn-btn-quiet h-6 shrink-0 px-1.5 text-[11px] ${FOCUS}`}
    >
      {on ? <Check className="size-3" aria-hidden /> : <UserPlus className="size-3" aria-hidden />}
      {on ? "Following" : "Follow"}
      <span className="sr-only"> {name}</span>
    </button>
  );
}

/**
 * Who the answers name, most first. Between checks (the timeline) each row slides to its new place and its
 * bar grows or shrinks; the first gets the crown and "#1". Names come from AI answers: plain text.
 */
export function Leaderboard({ a, max = 12, watched = [], onFollow, reduced = false, compact = false }: { a: AiAnalysis; max?: number; watched?: string[]; onFollow?: (cid: string) => void; reduced?: boolean; compact?: boolean }) {
  const list = a.leaderboard.slice(0, max);
  const you = a.leaderboard.find((c) => c.you);
  const shown = you && !list.includes(you) ? [...list, you] : list;
  return (
    <Card as="section" padded={false} aria-labelledby="board-head" className="flex flex-col">
      <CardHead id="board-head" title="Who AI recommends">
        <span className="text-[11px] text-ink2">By answers naming them · average place in the answer</span>
      </CardHead>
      {shown.length ? (
        <div className={compact ? "px-3 py-2" : "p-4"}>
          <RaceList
            label="Businesses AI names, most first"
            reduced={reduced}
            compact={compact}
            ranks={shown.map((c) => a.leaderboard.indexOf(c) + 1)}
            rows={shown.map((c) => ({
              key: c.key,
              you: c.you,
              value: c.share,
              name: (
                <>
                  {c.domain && <SiteIcon site={c.domain} size={14} untrusted />}
                  <span className={`truncate ${c.you ? "font-semibold" : ""}`} title={c.name}>
                    {c.name}
                  </span>
                  {c.you && <span className="rn-tag">You</span>}
                  {!c.known && (
                    <span className="rn-tag" title="Not on your map scans or nearby-business searches">
                      Not scanned
                    </span>
                  )}
                </>
              ),
              valueText: (
                <>
                  {c.answers} of {a.answers} · #{c.avgPosition}
                </>
              ),
              aside: onFollow && c.cid && !c.you ? <FollowButton name={c.name} on={watched.includes(c.cid)} onClick={() => onFollow(c.cid!)} /> : undefined,
            }))}
          />
        </div>
      ) : (
        <p className="px-4 py-3 text-ink2">No business was named in the answers yet.</p>
      )}
    </Card>
  );
}

/** The sites the answers cite, most first, moving between checks the same way. */
export function Sources({ a, max = 12, reduced = false, compact = false }: { a: AiAnalysis; max?: number; reduced?: boolean; compact?: boolean }) {
  const list = a.sources.slice(0, max);
  return (
    <Card as="section" padded={false} aria-labelledby="src-head" className="flex flex-col">
      <CardHead id="src-head" title="Sites AI reads">
        <span className="text-[11px] text-ink2">Be listed on these: the answers cite them</span>
      </CardHead>
      {list.length ? (
        <div className={compact ? "px-3 py-2" : "p-4"}>
          <RaceList
            label="Sites the answers cite, most first"
            reduced={reduced}
            compact={compact}
            crown={false}
            rows={list.map((s) => ({
              key: s.domain,
              you: s.kind === "you",
              value: s.share,
              name: (
                <>
                  <SiteIcon site={s.domain} size={14} untrusted />
                  <span className="truncate" title={s.domain}>
                    {s.domain}
                  </span>
                  {s.kind === "you" && <span className="rn-tag">Your site</span>}
                  {s.kind === "business" && (
                    <span className="rn-tag" title={s.name ? `${s.name}'s own site` : "Another business's own site"}>
                      Competitor
                    </span>
                  )}
                </>
              ),
              valueText: (
                <>
                  {s.answers} of {a.answers} answers
                </>
              ),
            }))}
          />
        </div>
      ) : (
        <p className="px-4 py-3 text-ink2">The answers cited no sources.</p>
      )}
    </Card>
  );
}

/** Every prompt on every engine. A cell opens its answer. */
export function Matrix({ a, prompts, engines, selected, onSelect, scroll }: { a: AiAnalysis; prompts: string[]; engines: AiEngine[]; selected: string | null; onSelect: (key: string) => void; /** Height classes: the table scrolls in its own box with its header in place. */ scroll?: string }) {
  const byKey = new Map(a.cells.map((c) => [c.key, c]));
  return (
    <Card as="section" padded={false} aria-labelledby="mx-head">
      <CardHead id="mx-head" title="Every prompt on every engine">
        <span className="text-[11px] text-ink2">Your place in each answer. Open one to read it.</span>
      </CardHead>
      <div className={scroll ? `overflow-auto ${scroll}` : "overflow-x-auto"}>
        <table className="rn-tbl min-w-[620px]">
          <thead className={scroll ? "sticky top-0 z-[1]" : undefined}>
            <tr>
              <th scope="col">Prompt</th>
              {engines.map((e) => (
                <th key={e} scope="col">
                  <EngineName engine={e} short />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {prompts.map((p, i) => (
              <tr key={i}>
                <td className="max-w-[340px]">
                  <span className="[overflow-wrap:anywhere]">{p}</span>
                </td>
                {engines.map((e) => {
                  const c = byKey.get(`${i}:${e}`);
                  if (!c) return <td key={e} className="text-ink3">—</td>;
                  const { tone, word } = cellWord(c);
                  const on = selected === c.key;
                  return (
                    <td key={e} className={on ? "bg-tint" : ""}>
                      <button
                        type="button"
                        aria-pressed={on}
                        data-cell={c.key}
                        onClick={() => onSelect(c.key)}
                        title={`${ENGINE_LABEL[e]}: ${word}. Open the answer.`}
                        className={`rounded-sm text-left hover:underline ${FOCUS}`}
                      >
                        <StatusMark tone={tone}>{word}</StatusMark>
                        <span className="sr-only"> for “{p}” on {ENGINE_LABEL[e]}. Open the answer.</span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
