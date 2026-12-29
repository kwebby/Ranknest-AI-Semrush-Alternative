"use client";

/**
 * Name, address and phone: what Google Maps shows against what the business's own website says
 * (GET /api/local/kb, read from its Knowledge Base on this computer, free). Search engines and AI
 * assistants trust a business more when these agree everywhere.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { SiteIcon } from "@/components/v2/SiteIcon";
import type { NapReport, NapStatus } from "@/lib/local/kb";
import type { LocalBusiness } from "@/lib/local/types";
import { Card, CardHead, LINK, Notice } from "../ui";

const FIELD = { name: "Name", address: "Address", phone: "Phone" } as const;
const STATUS: Record<NapStatus, [StatusTone, string]> = {
  found: ["ok", "Matches"],
  different: ["bad", "Different"],
  missing: ["mid", "Not on your site"],
};

/** A page address as a short path, for the table. */
const pathOf = (url: string): string => {
  try {
    const u = new URL(url);
    return u.pathname === "/" ? u.hostname : u.pathname;
  } catch {
    return url;
  }
};

export function NapCard({ business }: { business: LocalBusiness }) {
  const [report, setReport] = useState<NapReport | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/local/kb?business=${encodeURIComponent(business.id)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: NapReport & { error?: string }) => {
        if (!live) return;
        if (j.error) setProblem(j.error);
        else setReport(j);
      })
      .catch((err: Error) => live && setProblem(err.message));
    return () => {
      live = false;
    };
  }, [business.id, business.updatedAt]);

  const checked = report?.fields.filter((f) => f.status) ?? [];
  const off = checked.filter((f) => f.status !== "found").length;

  return (
    <Card as="section" padded={false} aria-labelledby="nap-head">
      <CardHead id="nap-head" title="Name, address and phone on your site">
        <span className="text-[11px] text-ink2">
          {report?.kb ? (off ? `${off} of ${checked.length} need a look` : checked.length ? "Everything matches Google Maps" : "") : "From your Knowledge Base, free"}
        </span>
      </CardHead>
      <div className="flex flex-col gap-3 p-4">
        {problem && <Notice tone="bad">{problem}</Notice>}
        {report && <p className="text-ink2">{report.note}</p>}
        {report && !report.kb && (
          <p>
            <Link href="/kb" className={LINK}>Build the Knowledge Base</Link> for your website to compare what it says with Google Maps.
          </p>
        )}
        {report?.kb && (
          <div className="overflow-x-auto">
            <table className="rn-tbl w-full">
              <caption className="sr-only">What Google Maps shows against what your website says</caption>
              <thead>
                <tr>
                  <th scope="col">Detail</th>
                  <th scope="col">On Google Maps</th>
                  <th scope="col">Your site</th>
                  <th scope="col">Where</th>
                </tr>
              </thead>
              <tbody>
                {report.fields.map((f) => {
                  const [tone, word] = f.status ? STATUS[f.status] : (["off", "Nothing to compare"] as [StatusTone, string]);
                  return (
                    <tr key={f.field}>
                      <th scope="row" className="font-medium">{FIELD[f.field]}</th>
                      <td className="max-w-[260px]">{f.google ?? "—"}</td>
                      <td>
                        <StatusMark tone={tone}>{word}</StatusMark>
                        {/* The user's own page's words, shown as text only. */}
                        {f.status === "different" && f.seen && <div className="mt-0.5 text-[11px] text-ink2">It says “{f.seen}”</div>}
                        {f.status === "found" && f.pages > 1 && <div className="mt-0.5 text-[11px] text-ink2">On {f.pages} pages</div>}
                      </td>
                      <td>
                        {f.url ? (
                          <a href={f.url} target="_blank" rel="noreferrer" className={`${LINK} inline-flex items-center gap-1.5`}>
                            <SiteIcon site={f.url} /> {pathOf(f.url)}
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {report?.kb && off > 0 && (
          <p className="text-[11px] text-ink2">Make your site say exactly what your Google listing says (same name, street address and phone), or fix the listing if the site is right. AI assistants and Google check both.</p>
        )}
      </div>
    </Card>
  );
}
