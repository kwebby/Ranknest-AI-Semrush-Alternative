"use client";

import { useCallback, useState, type FormEvent } from "react";
import { Unplug } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { teamApi } from "../api";
import { Button, ConfirmDialog, Note, Panel, Segmented } from "../ui";
import { PLAN_OPTIONS } from "./ConnectForms";
import { TextField } from "./fields";
import { ExtLink, supabaseLinks } from "./links";
import type { SupabasePlan, SupabaseState, SupabaseStatus } from "@/lib/backup/types";

/** How the connection stands, in the words its own panel on this page explains. */
const STATE: Partial<Record<SupabaseState, { tone: StatusTone; word: string }>> = {
  ready: { tone: "ok", word: "Connected" },
  signed_out: { tone: "mid", word: "Signed out" },
  needs_setup: { tone: "mid", word: "Needs setup" },
  paused: { tone: "mid", word: "Paused" },
  restricted: { tone: "bad", word: "Restricted" },
  unreachable: { tone: "bad", word: "Can't be reached" },
};

/**
 * What this computer is connected to, and the few things that can change without starting
 * over: the plan the usage meters compare against, the optional access token, and Disconnect.
 * Disconnecting only forgets the connection here; nothing in the project is touched.
 */
export function ConnectionPanel({
  status,
  onStatus,
  onDisconnected,
}: {
  status: SupabaseStatus;
  onStatus: (s: SupabaseStatus) => void;
  onDisconnected: () => void;
}) {
  const c = status.config;
  const links = supabaseLinks(c.projectRef);
  const [planBusy, setPlanBusy] = useState(false);
  const [token, setToken] = useState("");
  const [tokenBusy, setTokenBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  // Stable so ConfirmDialog doesn't refocus Cancel when the page re-renders underneath it.
  const closeConfirm = useCallback(() => setConfirm(false), []);

  const changePlan = async (plan: SupabasePlan) => {
    if (plan === c.plan) return;
    setPlanBusy(true);
    setNote(null);
    try {
      onStatus(await teamApi.saveConfig({ plan }));
    } catch (err) {
      setNote({ tone: "error", text: err instanceof Error ? err.message : "Couldn't change the plan." });
    } finally {
      setPlanBusy(false);
    }
  };

  const saveToken = async (e: FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    setTokenBusy(true);
    setNote(null);
    try {
      const next = await teamApi.saveConfig({ accessToken: token.trim() });
      setToken("");
      setNote({ tone: "success", text: "Access token saved. RanknestAI can now tell when the project is paused." });
      onStatus(next);
    } catch (err) {
      setNote({ tone: "error", text: err instanceof Error ? err.message : "Couldn't save the token." });
    } finally {
      setTokenBusy(false);
    }
  };

  const disconnect = async () => {
    setDisconnecting(true);
    try {
      await teamApi.disconnect();
      setConfirm(false);
      onDisconnected();
    } catch (err) {
      setConfirm(false);
      setNote({ tone: "error", text: err instanceof Error ? err.message : "Couldn't disconnect." });
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <Panel
      id="team-connection"
      title="Connection"
      description="The Supabase project this computer uses."
      className="scroll-mt-[-44px]"
      action={
        <span className="text-xs text-ink">
          <StatusMark tone={STATE[status.state]?.tone ?? "bad"}>{STATE[status.state]?.word ?? "Needs a look"}</StatusMark>
        </span>
      }
    >
      <dl className="grid gap-2 text-xs [grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr))]">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-[5px] bg-raise px-2 py-1.5">
          <dt className="text-ink2">Project</dt>
          <dd className="min-w-0 break-all font-mono text-[11px] text-ink">
            <SiteIcon site={c.url} size={14} className="mr-1.5" />
            {c.url ?? "—"}
          </dd>
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-[5px] bg-raise px-2 py-1.5">
          <dt className="text-ink2">Signed in as</dt>
          <dd className="min-w-0 break-all text-ink">
            {status.user?.email ?? c.email ?? "—"}
            {status.user?.role && (
              <span className="ml-1.5 font-semibold text-acc-ink">{status.user.role === "admin" ? "Admin" : "Member"}</span>
            )}
          </dd>
        </div>
      </dl>
      {c.url && (
        <p className="mt-2.5 text-xs">
          <ExtLink href={status.dashboardUrl || links.project}>Open in Supabase</ExtLink>
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <span className="text-xs text-ink2">Plan</span>
        <Segmented
          label="Supabase plan"
          value={c.plan}
          options={PLAN_OPTIONS}
          onChange={(p) => void changePlan(p)}
          disabled={planBusy}
        />
      </div>

      <form onSubmit={(e) => void saveToken(e)} className="mt-4">
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            label={c.hasAccessToken ? "Access token · saved" : "Access token (optional)"}
            secret
            placeholder={c.hasAccessToken ? "Paste a new one to replace it" : "sbp_…"}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            className="min-w-0 max-w-[420px] flex-1 basis-64"
          />
          <Button type="submit" busy={tokenBusy} disabled={!token.trim()}>
            {c.hasAccessToken ? "Replace" : "Save"}
          </Button>
        </div>
        <p className="mt-1.5 text-[11px] leading-4 text-ink2">
          Only reads whether the project is paused or active. Create one in{" "}
          <ExtLink href={links.tokens}>Account → Access Tokens</ExtLink>.
        </p>
      </form>

      {note && (
        <Note tone={note.tone} className="mt-3">
          {note.text}
        </Note>
      )}

      <div className="mt-4 border-t border-line pt-3.5">
        <Button aria-haspopup="dialog" onClick={() => setConfirm(true)}>
          <Unplug aria-hidden /> Disconnect this project
        </Button>
      </div>

      {confirm && (
        <ConfirmDialog
          title="Disconnect from this Supabase project?"
          detail="RanknestAI forgets the project URL, key and your sign-in on this computer. Nothing in the project is deleted: your backups and the team settings stay there, and you can connect again any time."
          confirmLabel="Disconnect this project"
          busy={disconnecting}
          onConfirm={() => void disconnect()}
          onCancel={closeConfirm}
        />
      )}
    </Panel>
  );
}
