"use client";

/**
 * Every X profile the user runs, as cards, or on a board by what each one still needs.
 *
 * The card answers the three questions someone actually has when they open this screen: whose
 * account is this, is its data fresh, and is anything waiting on me. So it leads with the
 * avatar, states last-indexed in relative time, and surfaces the un-indexed count rather than
 * hiding it one level down.
 *
 * Picking a profile or changing the view only shows what's already here.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Columns3, Info, LayoutGrid, Plus, Trash2, Users } from "lucide-react";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import type { XProfile } from "@/lib/x/types";
import { useXData } from "@/lib/x/useXData";
import { discardThreads, pauseThreads } from "./chatThreads";
import { discardProfileWork, savesEnded } from "./composer/work";
import { profileStage, setupStep, type ProfileStage } from "./logic";
import { XAvatar } from "./pictures";
import { read, remove } from "./send";
import {
  Busy, Button, Card, ConfirmDialog, Empty, Facts, FOCUS, IconButton, InspectorHead, InspectorSection, Lane, Lanes, Notice, Pagination, timeAgo,
} from "./ui";
import { useChoice } from "./useChoice";
import { useDelete } from "./useDelete";
import { profileHref } from "./XShell";
import { XWizard } from "./XWizard";

interface Stats {
  accounts: number;
  posts: number;
  indexed: number;
  pending: number;
  followers: number;
  avatarUrl: string | null;
  lastIndexedAt: string | null;
}

const PAGE_SIZE = 9;

const VIEWS: PageView<"cards" | "board">[] = [
  { value: "cards", label: "Cards", icon: LayoutGrid },
  { value: "board", label: "To do", icon: Columns3 },
];

const STAGES: { key: ProfileStage; label: string; tone: StatusTone; note: string }[] = [
  { key: "setup", label: "Finish setup", tone: "off", note: "The wizard was closed before the last step." },
  { key: "index", label: "Waiting to index", tone: "mid", note: "Some sources are not searchable yet." },
  { key: "ready", label: "Up to date", tone: "ok", note: "Everything added is in the brain." },
];

export function ProfilesPage() {
  const router = useRouter();
  const narrow = useNarrow();
  const live = !!useXData()?.on;
  const [profiles, setProfiles] = useState<XProfile[]>([]);
  const [stats, setStats] = useState<Record<string, Stats>>({});
  const [loading, setLoading] = useState(true);
  const [wizard, setWizard] = useState(false);
  const [page, setPage] = useState(0);
  const [view, setView] = useChoice("view", ["cards", "board"] as const, "cards");
  // Nothing picked yet: the first profile shows, where the panel has its own column. "" is closed.
  const [picked, setPicked] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await read<{ profiles?: XProfile[] }>("/api/x/profiles");
      if (!j) return;
      const list: XProfile[] = j.profiles ?? [];
      setProfiles(list);

      const entries = await Promise.all(
        list.map(async (p) => {
          const [acc, idx] = await Promise.allSettled([
            fetch(`/api/x/accounts?property=${encodeURIComponent(p.property)}`, { cache: "no-store" }).then((r) => r.json()),
            fetch(`/api/x/indexation?property=${encodeURIComponent(p.property)}`, { cache: "no-store" }).then((r) => r.json()),
          ]);
          const accounts = acc.status === "fulfilled" ? (acc.value.accounts ?? []) : [];
          const owner = accounts.find((a: { role: string }) => a.role === "owner");
          const summary = idx.status === "fulfilled" ? idx.value.summary : null;
          return [
            p.property,
            {
              accounts: accounts.length,
              posts: accounts.reduce((n: number, a: { postCount?: number }) => n + (a.postCount ?? 0), 0),
              indexed: summary?.indexed ?? 0,
              pending: summary?.pending ?? 0,
              followers: owner?.followers ?? 0,
              avatarUrl: owner?.avatarUrl ?? null,
              lastIndexedAt: owner?.lastIndexedAt ?? null,
            } satisfies Stats,
          ] as const;
        }),
      );
      setStats(Object.fromEntries(entries));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Deleting a profile also drops its accounts, posts, drafts, ideas AND its whole brain, so
  // it asks first. The trash icon sits in a card corner where a stray click lands easily —
  // this was not hypothetical.
  const deletion = useDelete<XProfile>(async (p) => {
    // A reply or a save that ended after this would leave a conversation or a draft with no profile.
    const [carryOn] = await Promise.all([pauseThreads(p.property), savesEnded(p.property)]);
    const reason = await remove(`/api/x/profiles?property=${encodeURIComponent(p.property)}`);
    if (reason) {
      carryOn();
      return reason;
    }
    // Nothing unsaved for it may come back to a new profile with the same handle.
    discardProfileWork(p.property);
    discardThreads(p.property);
    setProfiles((all) => all.filter((x) => x.property !== p.property));
    void load();
    return null;
  });

  const shown = useMemo(
    () => profiles.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE),
    [profiles, page],
  );

  if (wizard) {
    return (
      <XWizard
        onDone={(p) => router.push(profileHref(p.handle))}
        onCancel={() => {
          setWizard(false);
          void load();
        }}
      />
    );
  }

  const stageOf = (p: XProfile) => profileStage(p, stats[p.property]?.pending ?? 0);
  const status = (p: XProfile) => {
    const st = stats[p.property];
    const stage = stageOf(p);
    return (
      <StatusMark tone={stage === "setup" ? "off" : stage === "index" ? "mid" : "ok"}>
        {stage === "setup" ? `Setup step ${setupStep(p.onboardingStep, live)}` : stage === "index" ? `${st?.pending ?? 0} to index` : `${st?.indexed ?? 0} indexed`}
      </StatusMark>
    );
  };
  const updated = (p: XProfile) => timeAgo(stats[p.property]?.lastIndexedAt ?? p.updatedAt);

  const selected = picked === null ? (narrow ? null : (profiles[0] ?? null)) : (profiles.find((p) => p.id === picked) ?? null);
  const st = selected ? stats[selected.property] : undefined;
  const some = !loading && profiles.length > 0;

  return (
    <>
      <PageTools views={some ? VIEWS : undefined} view={view} onView={setView} ask="Which of my X profiles needs attention first?" />
      <Frame
        title="X Master"
        subtitle="Learn from your posts, score drafts against a fitted virality model, plan what to post."
        meta={some ? `${profiles.length} ${profiles.length === 1 ? "profile" : "profiles"}` : undefined}
        actions={
          <Button variant="primary" onClick={() => setWizard(true)}>
            <Plus aria-hidden /> New profile
          </Button>
        }
        flush={some && view === "board"}
        inspectorLabel="Profile details"
        inspector={
          some && selected ? (
            <>
              <InspectorHead
                kicker={
                  <>
                    <BrandIcon name="x" size={16} showTitle={false} /> @{selected.handle}
                  </>
                }
                title={selected.name}
                onClose={() => setPicked("")}
              />
              <InspectorSection title="Data">
                <Facts
                  rows={[
                    ["Number", `#${selected.seq}`],
                    ["Followers", st?.followers ? st.followers.toLocaleString() : "—"],
                    ["Posts", st?.posts ?? 0],
                    ["Accounts", st?.accounts ?? 0],
                    ["Indexed", st?.indexed ?? 0],
                    ["To index", st?.pending ?? 0],
                    ["Last updated", updated(selected)],
                  ]}
                />
                <p className="text-[11px] leading-4 text-ink2">
                  {(st?.followers ?? 0) >= 25_000
                    ? "Its drafts are scored against accounts of every size (the analysis population)."
                    : "Its drafts are scored against accounts under 25,000 followers (the sub25k population)."}
                </p>
              </InspectorSection>
              <InspectorSection title="Actions">
                <Link href={profileHref(selected.handle)} className="rn-btn rn-btn-pri">
                  Open profile
                </Link>
                <Link href={profileHref(selected.handle, "index")} className="rn-btn">
                  Open its index
                </Link>
                <Button onClick={() => deletion.ask(selected)}>Delete profile</Button>
              </InspectorSection>
            </>
          ) : null
        }
      >
        {loading ? (
          <Busy>Loading profiles…</Busy>
        ) : profiles.length === 0 ? (
          <Empty title="No profiles yet" action={<Button variant="primary" onClick={() => setWizard(true)}>Create your first profile</Button>}>
            A profile is one X account{live ? " plus the accounts you learn from" : ""}, its niche, its voice and
            everything you have indexed.
          </Empty>
        ) : view === "board" ? (
          <Lanes>
            {STAGES.map((stage) => {
              const rows = profiles.filter((p) => stageOf(p) === stage.key);
              return (
                <Lane key={stage.key} title={<StatusMark tone={stage.tone}>{stage.label}</StatusMark>} count={rows.length} note={stage.note}>
                  {rows.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={selected?.id === p.id}
                      onClick={() => setPicked(p.id)}
                      onDoubleClick={() => router.push(profileHref(p.handle))}
                      className={`flex cursor-pointer items-start gap-2.5 rounded-lg border bg-panel p-2.5 text-left hover:bg-raise ${selected?.id === p.id ? "border-acc" : "border-line"} ${FOCUS}`}
                    >
                      <XAvatar src={stats[p.property]?.avatarUrl} name={p.name} size={28} />
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="font-medium text-ink [overflow-wrap:anywhere]">
                          <span className="text-ink3">#{p.seq}</span> {p.name}
                        </span>
                        <span className="text-[11px] text-ink2 [overflow-wrap:anywhere]">@{p.handle}</span>
                        <span className="flex flex-wrap items-center justify-between gap-x-2 text-[11px]">
                          {status(p)}
                          <span className="text-ink3">Updated {updated(p)}</span>
                        </span>
                      </span>
                    </button>
                  ))}
                </Lane>
              );
            })}
          </Lanes>
        ) : (
          <>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(250px,100%),1fr))] gap-3">
              {shown.map((p) => {
                const s = stats[p.property];
                return (
                  <Card key={p.id} as="section" padded={false} aria-label={p.name} className={`relative ${selected?.id === p.id ? "border-acc" : ""}`}>
                    <Link href={profileHref(p.handle)} aria-label={`Open ${p.name}`} className={`flex h-full flex-col gap-2.5 rounded-lg p-3.5 ${FOCUS}`}>
                      <span className="flex items-start gap-3">
                        <XAvatar src={s?.avatarUrl} name={p.name} size={44} />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="min-h-8 pr-14 [overflow-wrap:anywhere]">
                            <span className="text-ink3">#{p.seq}</span> <span className="font-semibold">{p.name}</span>
                          </span>
                          <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-ink2">
                            <BrandIcon name="x" size={16} showTitle={false} />
                            <span className="truncate" title={`@${p.handle}`}>
                              @{p.handle}
                            </span>
                          </span>
                        </span>
                      </span>

                      <span className="line-clamp-2 text-[11px] leading-4 text-ink2">{p.niche || "No niche yet"}</span>

                      <span className="mt-auto grid grid-cols-3 gap-2 border-t border-line pt-2.5">
                        {([["Followers", s?.followers ? s.followers.toLocaleString() : "—"], ["Posts", s?.posts ?? 0], ["Accounts", s?.accounts ?? 0]] as const).map(([label, value]) => (
                          <span key={label} className="flex flex-col">
                            <span className="font-semibold tabular-nums">{value}</span>
                            <span className="text-[11px] text-ink3">{label}</span>
                          </span>
                        ))}
                      </span>

                      <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px]">
                        <span className="inline-flex items-center gap-1 text-ink3">
                          <Users className="size-3" aria-hidden />
                          Updated {updated(p)}
                        </span>
                        {status(p)}
                      </span>
                    </Link>

                    <div className="absolute top-2 right-2 flex">
                      <IconButton label={`Details for ${p.name}`} title="Details" aria-pressed={selected?.id === p.id} onClick={() => setPicked(p.id)} className="aria-pressed:text-acc-ink">
                        <Info aria-hidden />
                      </IconButton>
                      <IconButton label={`Delete ${p.name}`} title="Delete" onClick={() => deletion.ask(p)}>
                        <Trash2 aria-hidden />
                      </IconButton>
                    </div>
                  </Card>
                );
              })}
            </div>

            <Pagination page={page} pageSize={PAGE_SIZE} total={profiles.length} onPage={setPage} />
          </>
        )}
      </Frame>

      {deletion.item && (
        <ConfirmDialog
          title={`Delete ${deletion.item.name}?`}
          detail={
            <>
              This removes the profile, its tracked accounts, every indexed post, its drafts and
              ideas, and everything in its brain
              {stats[deletion.item.property]?.indexed
                ? ` — ${stats[deletion.item.property].indexed} indexed sources`
                : ""}
              . It cannot be undone.
            </>
          }
          confirmLabel="Delete everything"
          busy={deletion.busy}
          onCancel={deletion.cancel}
          onConfirm={() => void deletion.confirm()}
        >
          {deletion.problem && <Notice tone="bad">{deletion.problem}</Notice>}
        </ConfirmDialog>
      )}
    </>
  );
}
