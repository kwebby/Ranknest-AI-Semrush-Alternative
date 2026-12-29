"use client";

/**
 * A competitor's full profile, bought with My Business Info: reviews per star, what reviews talk about,
 * attributes, opening hours and how busy it usually is. Everything here came from Google and the
 * business, so it's shown as text only.
 */

import { useState } from "react";
import { DAYS, type Day, type ProfileDetails as Details } from "@/lib/local/grid/parse";

const DAY_WORD: Record<Day, string> = { monday: "Mon", tuesday: "Tue", wednesday: "Wed", thursday: "Thu", friday: "Fri", saturday: "Sat", sunday: "Sun" };
const today = (): Day => DAYS[(new Date().getDay() + 6) % 7];

function Stars({ dist }: { dist: Record<string, number> }) {
  const total = Object.values(dist).reduce((s, n) => s + n, 0) || 1;
  return (
    <table className="w-full text-[11px]" aria-label="Reviews per star">
      <tbody>
        {["5", "4", "3", "2", "1"].map((k) => (
          <tr key={k}>
            <th scope="row" className="w-10 py-0.5 pr-2 text-left font-normal text-ink2">{k} star</th>
            <td className="py-0.5">
              <span className="block h-2 rounded-sm bg-raise">
                <span className="block h-full rounded-sm bg-[var(--s1)]" style={{ width: `${(dist[k] / total) * 100}%` }} />
              </span>
            </td>
            <td className="w-12 py-0.5 pl-2 text-right text-ink tabular-nums">{dist[k].toLocaleString("en-US")}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Busy({ popular }: { popular: NonNullable<Details["popular"]> }) {
  const days = DAYS.filter((d) => popular[d]?.length);
  const [day, setDay] = useState<Day>(days.includes(today()) ? today() : (days[0] ?? "monday"));
  const slots = popular[day] ?? [];
  if (!days.length) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Day">
        {days.map((d) => (
          <button key={d} type="button" className="rn-chip h-6 px-1.5 text-[11px]" aria-pressed={d === day} onClick={() => setDay(d)}>
            {DAY_WORD[d]}
          </button>
        ))}
      </div>
      <svg viewBox="0 0 240 56" className="w-full" role="img" aria-label={`How busy it usually is on ${DAY_WORD[day]}: ${slots.map((s) => `${s.hour}:00 ${s.value}%`).join(", ")}`}>
        {Array.from({ length: 24 }, (_, h) => {
          const v = slots.find((s) => s.hour === h)?.value ?? 0;
          return (
            <g key={h}>
              <title>{`${h}:00, ${v}% busy`}</title>
              <rect x={h * 10 + 1} y={44 - (v / 100) * 40} width={8} height={Math.max(0.5, (v / 100) * 40)} rx={1} fill="var(--s1)" />
            </g>
          );
        })}
        {[6, 12, 18].map((h) => (
          <text key={h} x={h * 10 + 5} y={55} fontSize={10} textAnchor="middle" fill="var(--ink2)">
            {h}:00
          </text>
        ))}
      </svg>
    </div>
  );
}

export function ProfileDetails({ details, at }: { details: Details; at: string | null }) {
  const hours = details.hours;
  return (
    <div className="flex flex-col gap-3 text-xs">
      {details.description && <p className="text-ink2 [overflow-wrap:anywhere]">{details.description}</p>}
      {details.ratingDistribution && (
        <section className="flex flex-col gap-1">
          <h4 className="font-semibold text-ink">Reviews per star</h4>
          <Stars dist={details.ratingDistribution} />
        </section>
      )}
      {details.topics.length > 0 && (
        <section className="flex flex-col gap-1">
          <h4 className="font-semibold text-ink">What reviews mention</h4>
          <ul className="flex flex-wrap gap-1">
            {details.topics.slice(0, 14).map((t) => (
              <li key={t.name} className="rn-tag">
                {t.name} <span className="text-ink3 tabular-nums">{t.count}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {hours && (
        <section className="flex flex-col gap-1">
          <h4 className="font-semibold text-ink">Opening hours</h4>
          <dl className="grid grid-cols-[3rem_1fr] gap-x-2 gap-y-0.5 text-[11px]">
            {DAYS.filter((d) => hours[d] !== undefined).map((d) => (
              <div key={d} className="contents">
                <dt className={`text-ink2 ${d === today() ? "font-semibold text-ink" : ""}`}>{DAY_WORD[d]}</dt>
                <dd className="tabular-nums">{hours[d]!.length ? hours[d]!.map((s) => `${s.open}–${s.close}`).join(", ") : "Closed"}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {details.popular && (
        <section className="flex flex-col gap-1">
          <h4 className="font-semibold text-ink">How busy it usually is</h4>
          <Busy popular={details.popular} />
        </section>
      )}
      {details.attributes.length > 0 && (
        <section className="flex flex-col gap-1">
          <h4 className="font-semibold text-ink">Attributes</h4>
          <ul className="flex flex-col gap-1">
            {details.attributes.slice(0, 8).map((g) => (
              <li key={g.group} className="text-[11px]">
                <span className="text-ink2">{g.group}: </span>
                {g.has.join(", ")}
                {g.lacks.length > 0 && <span className="text-ink2">{g.has.length ? "; " : ""}no {g.lacks.join(", ").toLowerCase()}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {details.peopleAlsoSearch.length > 0 && (
        <section className="flex flex-col gap-1">
          <h4 className="font-semibold text-ink">People also search for</h4>
          <p className="text-[11px] text-ink2 [overflow-wrap:anywhere]">{details.peopleAlsoSearch.map((p) => p.name).join(", ")}</p>
        </section>
      )}
      <p className="text-[11px] text-ink3">
        Profile checked {at ? new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "just now"}
        {details.lastUpdated ? `; Google last updated it ${details.lastUpdated.slice(0, 10)}` : ""}.
      </p>
    </div>
  );
}
