"use client";

import { useState, type FormEvent } from "react";
import { teamApi } from "../api";
import { Button, Note, Panel, SUBHEAD, Segmented } from "../ui";
import { TextField } from "./fields";
import { ExtLink, projectRefFromUrl, supabaseLinks } from "./links";
import { SUPABASE_PLAN_LIMITS, type SupabasePlan, type SupabaseStatus } from "@/lib/backup/types";

/**
 * Connecting a Supabase project, and signing back in when the saved password stops working.
 *
 * Members sign in as an ordinary Supabase Auth user their admin created — never with the
 * project's secret / service_role key, which bypasses every permission. The form refuses one
 * if it's pasted, so there is no path that ends with that key saved on a laptop.
 */

const PLANS: SupabasePlan[] = ["free", "pro", "team", "enterprise"];
export const PLAN_OPTIONS = PLANS.map((p) => ({ value: p, label: SUPABASE_PLAN_LIMITS[p].label }));

/** A secret key pasted where the publishable one belongs: new-style `sb_secret_…`, or a legacy JWT with role service_role. */
function isSecretKey(key: string): boolean {
  const k = key.trim();
  if (k.startsWith("sb_secret_")) return true;
  const parts = k.split(".");
  if (parts.length !== 3) return false;
  try {
    const json = atob(parts[1].replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(parts[1].length / 4) * 4, "="));
    return (JSON.parse(json) as { role?: string }).role === "service_role";
  } catch {
    return false;
  }
}

function urlProblem(url: string): string | null {
  const u = url.trim();
  if (!u) return "Paste your project URL.";
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== "https:") return "Use the https:// project URL, like https://abcdefghijklmnop.supabase.co.";
    return null;
  } catch {
    return "That isn't a URL. It looks like https://abcdefghijklmnop.supabase.co.";
  }
}

function keyProblem(key: string): string | null {
  if (!key.trim()) return "Paste the publishable (anon) key.";
  if (isSecretKey(key)) {
    return "That's the secret key, which can bypass every permission in your project. Paste the publishable (anon) key instead. RanknestAI never needs the secret one.";
  }
  return null;
}

type Touched = Partial<Record<"url" | "key" | "email" | "password", boolean>>;

export function ConnectForm({ onStatus }: { onStatus: (s: SupabaseStatus) => void }) {
  const [url, setUrl] = useState("");
  const [anonKey, setAnonKey] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [plan, setPlan] = useState<SupabasePlan>("free");
  const [token, setToken] = useState("");
  const [touched, setTouched] = useState<Touched>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const links = supabaseLinks(projectRefFromUrl(url));
  const errors = {
    url: urlProblem(url),
    key: keyProblem(anonKey),
    email: email.trim() ? null : "Enter the e-mail of your Supabase login.",
    password: password ? null : "Enter the password of your Supabase login.",
  };
  const show = (k: keyof Touched) => (touched[k] ? errors[k] : null);
  const blur = (k: keyof Touched) => () => setTouched((t) => ({ ...t, [k]: true }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched({ url: true, key: true, email: true, password: true });
    if (Object.values(errors).some(Boolean)) return;
    setBusy(true);
    setError(null);
    try {
      const status = await teamApi.saveConfig({
        url: url.trim(),
        anonKey: anonKey.trim(),
        email: email.trim(),
        password,
        accessToken: token.trim() || undefined,
        plan,
      });
      setPassword("");
      onStatus(status);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the connection.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title="Connect your team's Supabase project"
      description="Your team's backups and settings go to your own project, never to RanknestAI's servers."
    >
      <form onSubmit={(e) => void submit(e)} noValidate className="space-y-4">
        <div className="grid gap-3.5 [grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr))]">
          <TextField
            label="Project URL"
            site={!errors.url}
            type="url"
            inputMode="url"
            placeholder="https://abcdefghijklmnop.supabase.co"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onBlur={blur("url")}
            error={show("url")}
            autoComplete="off"
            spellCheck={false}
            required
            hint={
              <>
                In Supabase: <ExtLink href={links.apiUrl}>Project Settings → Data API</ExtLink>
              </>
            }
          />
          <TextField
            label="Publishable (anon) key"
            secret
            placeholder="sb_publishable_… or eyJ…"
            value={anonKey}
            onChange={(e) => setAnonKey(e.target.value)}
            onBlur={blur("key")}
            error={show("key")}
            required
            hint={
              <>
                <ExtLink href={links.apiKeys}>Project Settings → API Keys</ExtLink>. Never the secret or service_role key.
              </>
            }
          />
          <TextField
            label="Your e-mail"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onBlur={blur("email")}
            error={show("email")}
            required
          />
          <TextField
            label="Your password"
            secret
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onBlur={blur("password")}
            error={show("password")}
            required
          />
        </div>
        <p className="text-[11px] leading-4 text-ink2">
          The e-mail and password are a Supabase login your admin creates for you in{" "}
          <ExtLink href={links.users}>Authentication → Users</ExtLink>. Setting up the team yourself? Create one for you
          there first.
        </p>

        <div>
          <h3 className={`mb-1.5 ${SUBHEAD}`}>Supabase plan</h3>
          <Segmented label="Supabase plan" value={plan} options={PLAN_OPTIONS} onChange={setPlan} />
          <p className="mt-1.5 text-[11px] leading-4 text-ink2">
            Used to show how close the project is to its limits. See it under{" "}
            <ExtLink href={links.billing}>Organization → Billing</ExtLink>.
          </p>
        </div>

        <TextField
          label="Access token (optional)"
          secret
          placeholder="sbp_…"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className="max-w-[420px]"
          hint={
            <>
              Only reads whether the project is paused or active. Create one in{" "}
              <ExtLink href={links.tokens}>Account → Access Tokens</ExtLink>.
            </>
          }
        />

        {error && <Note tone="error">{error}</Note>}

        <div className="flex">
          <Button type="submit" variant="primary" busy={busy}>
            Connect
          </Button>
        </div>
      </form>
    </Panel>
  );
}

/** The saved password stopped working (changed, or the login was removed). Ask only for what's missing. */
export function SignInForm({ status, onStatus }: { status: SupabaseStatus; onStatus: (s: SupabaseStatus) => void }) {
  const [email, setEmail] = useState(status.config.email ?? "");
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const links = supabaseLinks(status.config.projectRef);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!email.trim() || !password) return;
    setBusy(true);
    setError(null);
    try {
      const next = await teamApi.saveConfig({ email: email.trim(), password });
      setPassword("");
      if (next.state === "signed_out") setError("Supabase still didn't accept that e-mail and password.");
      onStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't sign in.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title="Sign in to Supabase again"
      description={
        status.config.email
          ? `Supabase didn't accept the saved sign-in for ${status.config.email}.`
          : "Supabase didn't accept the saved sign-in."
      }
    >
      <form onSubmit={(e) => void submit(e)} noValidate className="space-y-4">
        {status.message && !error && <Note tone="warn">{status.message}</Note>}
        <div className="grid gap-3.5 [grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr))]">
          <TextField
            label="Your e-mail"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={touched && !email.trim() ? "Enter the e-mail of your Supabase login." : null}
          />
          <TextField
            label="Your password"
            secret
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={touched && !password ? "Enter your password." : null}
          />
        </div>
        <p className="text-[11px] leading-4 text-ink2">
          Forgot it? Your admin can set a new password in <ExtLink href={links.users}>Authentication → Users</ExtLink>.
        </p>
        {error && <Note tone="error">{error}</Note>}
        <div className="flex">
          <Button type="submit" variant="primary" busy={busy}>
            Sign in
          </Button>
        </div>
      </form>
    </Panel>
  );
}
