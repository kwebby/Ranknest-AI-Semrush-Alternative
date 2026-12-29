"use client";

import { useState, type FormEvent } from "react";
import { teamApi } from "../api";
import { CodeBlock } from "../primitives";
import { Button, Delayed, Note, Panel, SUBHEAD, Skeleton } from "../ui";
import { TextField } from "./fields";
import { ExtLink, supabaseLinks } from "./links";
import type { SupabaseStatus } from "@/lib/backup/types";

/**
 * The one-time setup: a private bucket, the members table and the functions that check who
 * may do what. Two ways in, because admins differ: paste the session-pooler connection string
 * once and let RanknestAI run it (the string is sent with this one request and never kept),
 * or copy the SQL into Supabase's SQL editor themselves and come back.
 */

function connectionProblem(cs: string): string | null {
  const s = cs.trim();
  if (!s) return "Paste the connection string.";
  if (!/^postgres(ql)?:\/\//i.test(s)) return "It starts with postgresql://. Copy the URI from the Connect dialog.";
  if (s.includes("[YOUR-PASSWORD]")) return "Replace [YOUR-PASSWORD] with your database password first.";
  if (/:6543\//.test(s)) return "That's the transaction pooler (port 6543). Use the Session pooler string (port 5432).";
  return null;
}

export function SetupPanel({ status, onStatus }: { status: SupabaseStatus; onStatus: (s: SupabaseStatus) => void }) {
  const links = supabaseLinks(status.config.projectRef);
  const [checking, setChecking] = useState(false);
  const [checkNote, setCheckNote] = useState<string | null>(null);

  // One Check again for both cases this state covers: the SQL was just run by hand, or an admin
  // has since added this login to the team.
  const check = async () => {
    setChecking(true);
    setCheckNote(null);
    try {
      const next = await teamApi.status(true);
      if (next.state === "needs_setup") setCheckNote("Checked again just now: the project still isn't ready.");
      onStatus(next);
    } catch (err) {
      setCheckNote(err instanceof Error ? err.message : "Couldn't check the project.");
    } finally {
      setChecking(false);
    }
  };

  return (
    <Panel
      title="Set up RanknestAI in this project"
      description={
        <>
          RanknestAI needs a private storage bucket, a members table and a few permission checks in your team&apos;s
          project. Whoever owns the project runs this once and becomes an admin. Already set up by your admin? Ask them to
          add you under Members, then check again.
        </>
      }
      action={
        <Button busy={checking} onClick={() => void check()}>
          Check again
        </Button>
      }
    >
      {status.message && (
        <Note tone="info" className="mb-4">
          {status.message}
        </Note>
      )}
      {checkNote && (
        <Note tone="warn" className="mb-4">
          {checkNote}
        </Note>
      )}
      <div className="grid items-start gap-5 [grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr))]">
        <RunForMe onStatus={onStatus} connectUrl={links.connect} />
        <RunMyself sqlEditorUrl={links.sqlEditor} />
      </div>
    </Panel>
  );
}

function RunForMe({ onStatus, connectUrl }: { onStatus: (s: SupabaseStatus) => void; connectUrl: string }) {
  const [cs, setCs] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = connectionProblem(cs);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (problem) return;
    setBusy(true);
    setError(null);
    try {
      const next = await teamApi.runSetup(cs.trim());
      setCs("");
      setTouched(false);
      if (next.state === "needs_setup") {
        setError(next.message || "The setup ran, but the project still isn't ready. Try the SQL option instead.");
      }
      onStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The setup didn't run.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex min-w-0 flex-col">
      <h3 className={SUBHEAD}>Run setup for me</h3>
      <p className="mb-3 mt-1 text-xs leading-[18px] text-ink2">
        In Supabase, open <ExtLink href={connectUrl}>Connect</ExtLink>, choose <strong className="font-semibold text-ink">Session pooler</strong>, copy the URI
        and put your database password in place of [YOUR-PASSWORD].
      </p>
      <TextField
        label="Session pooler connection string"
        secret
        placeholder="postgresql://postgres.abcd…:password@aws-0-….pooler.supabase.com:5432/postgres"
        value={cs}
        onChange={(e) => setCs(e.target.value)}
        onBlur={() => setTouched(true)}
        error={touched ? problem : null}
        hint="Used once to create the bucket, tables and permissions. Never saved."
      />
      {error && (
        <Note tone="error" className="mt-3">
          {error}
        </Note>
      )}
      <div className="flex pt-3">
        <Button type="submit" variant="primary" busy={busy}>
          Run setup
        </Button>
      </div>
    </form>
  );
}

function RunMyself({ sqlEditorUrl }: { sqlEditorUrl: string }) {
  const [sql, setSql] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setSql((await teamApi.setupSql()).sql);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't build the SQL.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col">
      <h3 className={SUBHEAD}>I&apos;ll run it myself</h3>
      <ol className="mb-3 mt-1 list-decimal space-y-0.5 pl-4 text-xs leading-[18px] text-ink2">
        <li>Copy the setup SQL.</li>
        <li>
          Paste it into the <ExtLink href={sqlEditorUrl}>SQL editor</ExtLink> and press Run.
        </li>
        <li>Come back and press Check again.</li>
      </ol>

      {sql === null ? (
        loading ? (
          <div className="min-h-[40px]">
            <Delayed>
              <Skeleton className="h-10 w-full" />
            </Delayed>
          </div>
        ) : (
          <div>
            <Button onClick={() => void load()}>Show the SQL</Button>
            {error && (
              <Note tone="error" className="mt-3" action={<Button onClick={() => void load()}>Try again</Button>}>
                {error}
              </Note>
            )}
          </div>
        )
      ) : (
        <CodeBlock label="Setup SQL" value={sql} copyLabel="Copy the setup SQL" scroll />
      )}
    </div>
  );
}
