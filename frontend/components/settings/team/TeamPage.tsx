"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { teamApi } from "../api";
import { SettingsPage } from "../SettingsPage";
import { Button, CARD_WIDTH, Delayed, Note, Skeleton, formatRelative } from "../ui";
import { ConnectForm, SignInForm } from "./ConnectForms";
import { ConnectionPanel } from "./ConnectionPanel";
import { MembersPanel, TeamSettingsPanel, UsagePanel } from "./ReadyPanels";
import { SetupPanel } from "./SetupPanel";
import { ExtLink, supabaseLinks } from "./links";
import type { SupabaseState, SupabaseStatus } from "@/lib/backup/types";

/**
 * Settings → Team & sync: the team's own Supabase project as a shared place for backups and
 * one team settings file.
 *
 * The page is a state machine over GET /api/team's `state`. Each state that stops the team
 * working gets its own named panel with the cause and the fix (a paused Free project, a
 * project over its limits, a network that can't reach it), because "something went wrong"
 * is useless when the fix is "open the dashboard and press Resume".
 *
 * The status is cached for 60 s on the server; "Check again" and Refresh ask for a fresh one.
 */

/** A connected, set-up team's parts. In any other state there is one panel and the connection. */
const READY_SECTIONS = [
  { id: "team-usage", label: "Usage" },
  { id: "team-members", label: "Members" },
  { id: "team-settings", label: "Team settings" },
  { id: "team-connection", label: "Connection" },
];

export function TeamPage() {
  const [status, setStatus] = useState<SupabaseStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const load = useCallback(async (refresh: boolean) => {
    setChecking(true);
    setError(null);
    try {
      setStatus(await teamApi.status(refresh));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read the team connection.");
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => load(false));
  }, [load]);

  const recheck = () => void load(true);

  // Supabase errors carry URLs and hostnames, so every note and panel breaks long words.
  return (
    <SettingsPage
      title="Team & sync"
      description="Keep backups and one shared settings file in your team's own Supabase project. It isn't live sync: each person backs up their own data there, and teammates import the team settings when they choose."
      meta={status?.usage?.checkedAt ? `Checked ${formatRelative(status.usage.checkedAt)}` : undefined}
      sections={status?.state === "ready" && status.user?.role ? READY_SECTIONS : undefined}
    >

      {!status ? (
        error ? (
          <Note
            tone="error"
            className={CARD_WIDTH}
            action={
              <Button busy={checking} onClick={recheck}>
                Try again
              </Button>
            }
          >
            {error}
          </Note>
        ) : (
          <div className={`${CARD_WIDTH} min-h-[320px]`}>
            <Delayed>
              <div className="space-y-4">
                <Skeleton className="h-48 w-full" />
                <Skeleton className="h-32 w-full" />
              </div>
            </Delayed>
          </div>
        )
      ) : (
        <>
          {error && (
            <Note tone="warn" className={CARD_WIDTH}>
              Couldn&apos;t check again: {error}
            </Note>
          )}
          <StateView status={status} checking={checking} onStatus={setStatus} onRecheck={recheck} />
          {status.state !== "not_configured" && (
            <ConnectionPanel
              key={`${status.config.url}|${status.config.email}`}
              status={status}
              onStatus={setStatus}
              onDisconnected={recheck}
            />
          )}
        </>
      )}
    </SettingsPage>
  );
}

function StateView({
  status,
  checking,
  onStatus,
  onRecheck,
}: {
  status: SupabaseStatus;
  checking: boolean;
  onStatus: (s: SupabaseStatus) => void;
  onRecheck: () => void;
}) {
  const links = supabaseLinks(status.config.projectRef);
  const dashboard = status.dashboardUrl || links.project;
  const checkAgain = (
    <Button busy={checking} onClick={onRecheck}>
      Check again
    </Button>
  );

  switch (status.state as SupabaseState) {
    case "not_configured":
      return <ConnectForm onStatus={onStatus} />;
    case "signed_out":
      return <SignInForm status={status} onStatus={onStatus} />;
    case "needs_setup":
      return <SetupPanel status={status} onStatus={onStatus} />;
    case "paused":
      return (
        <Problem
          tone="mid"
          title="This Supabase project is paused"
          actions={
            <>
              <ExtLink href={dashboard}>Open dashboard</ExtLink>
              {checkAgain}
            </>
          }
          detail={status.message}
        >
          Free projects pause after about a week without activity. Backups and team settings can&apos;t reach it until
          it&apos;s resumed: open the Supabase dashboard, choose <strong className="font-semibold text-ink">Resume project</strong>, give it a few minutes,
          then check again.
          {status.projectStatus && <> (Supabase reports: {status.projectStatus}.)</>}
        </Problem>
      );
    case "unreachable":
      return (
        <Problem tone="bad" title="Can't reach your Supabase project" actions={checkAgain} detail={status.message}>
          RanknestAI couldn&apos;t connect to{" "}
          {status.config.url ? (
            <>
              <SiteIcon site={status.config.url} size={14} className="mr-1" />
              {status.config.url}
            </>
          ) : (
            "the project"
          )}
          . Check your internet connection and that
          the project URL below is right; a VPN or firewall can block it too.
        </Problem>
      );
    case "restricted":
      return (
        <Problem
          tone="bad"
          title="Supabase has restricted this project"
          actions={
            <>
              <ExtLink href={links.billing}>Open billing</ExtLink>
              <ExtLink href={dashboard}>Open dashboard</ExtLink>
              {checkAgain}
            </>
          }
          detail={status.message}
        >
          The project went over its plan&apos;s limits, so Supabase has made it read-only or turned its API off. Free up
          space (older backups are the usual culprit) or change the plan in the Supabase dashboard, then check again.
        </Problem>
      );
    case "ready":
      return (
        <>
          <UsagePanel status={status} refreshing={checking} onRefresh={onRecheck} />
          <MembersPanel key={`m-${status.user?.id}-${status.user?.role}`} status={status} />
          <TeamSettingsPanel key={`s-${status.user?.id}-${status.user?.role}`} status={status} />
        </>
      );
    default:
      return (
        <Problem tone="bad" title="Something went wrong talking to Supabase" actions={checkAgain}>
          {status.message || "Supabase gave an answer RanknestAI didn't expect."} If it keeps happening, check the project
          in the Supabase dashboard or disconnect and connect again.
        </Problem>
      );
  }
}

/** A named state: what happened, why, and the one or two actions that fix it. */
function Problem({
  tone,
  title,
  children,
  detail,
  actions,
}: {
  tone: StatusTone;
  title: string;
  children: ReactNode;
  detail?: string;
  actions: ReactNode;
}) {
  return (
    <section
      role="status"
      aria-label={title}
      className={`${CARD_WIDTH} flex flex-col gap-3 rounded-lg border border-line bg-panel px-4 py-3.5 [overflow-wrap:anywhere]`}
    >
      <h2 className="text-[13px] font-semibold leading-5 text-ink">
        <StatusMark tone={tone} wrap>
          {title}
        </StatusMark>
      </h2>
      <p className="max-w-[68ch] text-[13px] leading-[21px] text-ink2">{children}</p>
      {detail && <p className="text-[11px] leading-4 text-ink2">Details: {detail}</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">{actions}</div>
    </section>
  );
}
