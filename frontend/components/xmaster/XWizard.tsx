"use client";

/**
 * Step-by-step profile setup.
 *
 * With live X data (lib/x/data-provider), step 1 offers to check it: every later step that reads X
 * fails without a working key, and failing at step 4 with "no posts found" wastes the user's time.
 *
 * Without it, nothing is looked up: the profile learns from posts its owner pastes or uploads, and
 * from the posts step on it can be created there and then.
 *
 * Each step saves as it completes, so closing the app halfway does not lose the work — the
 * profile row carries `onboarding_step`, which always counts every step (WIZARD_STEPS).
 *
 * WHAT COSTS MONEY, and what starts it: with live X data, Check looks up one account, and "Create
 * profile" looks up the account and every inspiration account. Both show the price. Creating it also
 * indexes the posts that were given, which uses the embeddings key if there is one. Moving between
 * the steps only saves what was typed.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, Plus } from "lucide-react";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { Frame } from "@/components/v2/Frame";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { ROBOTIC_WORDS } from "@/lib/brand/lint";
import { ownPostsBody } from "@/lib/x/own-posts";
import { priceList, roundUsd, upToUsd } from "@/lib/x/shapes";
import { WIZARD_STEPS, wizardSteps, DEFAULT_SETTINGS, type WizardStepKey, type XProfile, type XSettings } from "@/lib/x/types";
import { useXData } from "@/lib/x/useXData";
import { handleOf } from "./logic";
import { NO_OWN_POSTS, ownPostsIn, OwnPostsField, type OwnDraft } from "./OwnPosts";
import { read, send } from "./send";
import { Busy, Button, Card, ChoiceCards, Facts, Field, inputClass, InspectorHead, InspectorSection, Notice, RemovableTag, Spinner, Switch } from "./ui";

interface ProviderStatus {
  configured: boolean; working: boolean; state: string; message: string;
}

const NO_HANDLE = "That isn't an X handle. Use @name, or a link to the profile.";

const INTERVALS = [
  { label: "Every 15 minutes", value: 15 },
  { label: "Hourly", value: 60 },
  { label: "Every 6 hours", value: 360 },
  { label: "Daily", value: 1440 },
  { label: "Weekly", value: 10080 },
];

export function XWizard({ onDone, onCancel }: { onDone: (p: XProfile) => void; onCancel: () => void }) {
  const narrow = useNarrow();
  const x = useXData();
  const live = !!x?.on;
  const steps = wizardSteps(live);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  /**
   * Separate from `busy` on purpose. `save()` owns `busy` and clears it in its own `finally`,
   * so with one flag the final step would lose its spinner the moment the profile row is written,
   * while the accounts and the posts are still being added.
   */
  const [finishing, setFinishing] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /** The profile was made, but not everything was added to it. */
  const [partly, setPartly] = useState<XProfile | null>(null);

  const [status, setStatus] = useState<ProviderStatus | null>(null);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  /** Typed, when nothing can look the account up. */
  const [followers, setFollowers] = useState("");
  const [inspirations, setInspirations] = useState<string[]>([]);
  const [inspInput, setInspInput] = useState("");
  const [niche, setNiche] = useState("");
  const [audience, setAudience] = useState("");
  const [goals, setGoals] = useState("");
  const [own, setOwn] = useState<OwnDraft>(NO_OWN_POSTS);
  const [brandingMode, setBrandingMode] = useState<"brand" | "custom">("custom");
  const [colors, setColors] = useState({ primary: "#1D9BF0", accent: "#0F141A" });
  const [voiceMode, setVoiceMode] = useState<"manual" | "learned">("learned");
  const [voiceText, setVoiceText] = useState("");
  const [settings, setSettings] = useState<XSettings>(DEFAULT_SETTINGS);
  const [property, setProperty] = useState<string | null>(null);

  /** Free, unless `again`: then it checks now, with one paid look-up. */
  const checkProvider = useCallback(async (again = false) => {
    setBusy(true);
    setStatus(await read<ProviderStatus>(`/api/x/provider-status${again ? "?again=1" : ""}`));
    setBusy(false);
  }, []);

  useEffect(() => { if (live) void checkProvider(); }, [live, checkProvider]);

  /**
   * Persist whatever the current step produced, then advance.
   *
   * The profile row cannot be created until it has an identity, and the handle only arrives
   * one step AFTER the name. So anything before that is buffered in component state
   * and written when the handle lands. Saving early returned "property or handle required".
   */
  async function save(patch: Record<string, unknown>, advance = true) {
    const identified = !!property || !!handleOf(handle);
    if (!identified) {
      if (advance) setStep((s) => Math.min(s + 1, steps.length - 1));
      return null;
    }
    setBusy(true); setErr(null);
    const r = await send<{ profile?: XProfile }>("POST", "/api/x/profiles", { property, ...(handleOf(handle) ? { handle: handleOf(handle) } : {}), ...patch });
    setBusy(false);
    const saved = r.ok ? r.data.profile : undefined;
    if (!saved) {
      setErr(`This step isn't saved. ${r.reason ?? "Try again."}`);
      return null;
    }
    setProperty(saved.property);
    if (advance) setStep((s) => Math.min(s + 1, steps.length - 1));
    return saved;
  }

  /** Returns what couldn't be added. */
  async function addAccounts(prop: string): Promise<string[]> {
    const problems: string[] = [];
    const count = Number(followers.replace(/[,\s]/g, ""));
    const add = async (h: string, role: "owner" | "inspiration") => {
      const r = await send("POST", "/api/x/accounts", { property: prop, handle: h, role, ...(!live && followers.trim() && Number.isFinite(count) ? { followers: count } : {}) });
      if (!r.ok) problems.push(`@${h}: ${r.reason}`);
    };
    // The owner first: their follower count decides which fitted population scores every
    // draft, so it must be real before anything is scored.
    const owner = handleOf(handle)!;
    setFinishing(`${live ? `Looking up @${owner} on X` : `Adding @${owner}`}…`);
    await add(owner, "owner");
    if (!live) return problems;
    for (let i = 0; i < inspirations.length; i++) {
      const h = inspirations[i];
      setFinishing(`Adding @${h} (${i + 1} of ${inspirations.length})…`);
      await add(h, "inspiration");
    }
    return problems;
  }

  async function finish() {
    setErr(null);
    setPartly(null);
    if (!handleOf(handle)) return setErr(NO_HANDLE);
    setFinishing("Creating the profile…");
    try {
      const profile = await save({
        // Finished early, this step isn't saved yet.
        ...(last ? {} : typedIn(s.key)),
        voiceMode,
        voice: voiceText.trim()
          ? { tone: [], description: voiceText.trim(), avoid: [] }
          : null,
        settings,
        onboardingStep: WIZARD_STEPS.length,
        onboardedAt: new Date().toISOString(),
      }, false);
      if (!profile) { setFinishing(null); return; }
      const problems = await addAccounts(profile.property);

      if (mine.posts.length) {
        setFinishing(`${indexing}…`);
        const r = await send("POST", "/api/x/samples", { property: profile.property, ...ownPostsBody(mine.posts) });
        if (!r.ok) problems.push(`Your posts: ${r.reason}`);
      }
      if (problems.length) {
        // What worked is kept, so trying again only does the rest.
        setErr(`Your profile is saved, but some of it couldn't be added. ${problems.join(" ")} Press Create profile to try again. What already worked isn't ${live ? "paid for again" : "added twice"}.`);
        setPartly(profile);
        setFinishing(null);
        return;
      }

      setFinishing("Opening your profile…");
      onDone(profile);
      // Deliberately NOT cleared here: onDone navigates away, and clearing would flash the
      // button back to its idle label for the last frame before the route changes.
    } catch (err) {
      setErr((err as Error).message.slice(0, 200));
      setFinishing(null);
    }
  }

  const s = steps[step];
  const at = (key: WizardStepKey): boolean => s.key === key;
  const badFollowers = !live && !!followers.trim() && !/^\d{1,3}(?:[,\s]?\d{3})*$/.test(followers.trim());
  const canNext =
    at("provider") ? !!x?.on
    : at("profile") ? name.trim().length > 0
    : at("handle") ? handle.replace(/^@/, "").trim().length > 0
    : true;

  /** What a step's fields are saved as. The others save at the end. */
  const typedIn = (key: WizardStepKey): Record<string, unknown> =>
    key === "niche" ? { niche, audience, goals } : key === "branding" ? { brandingMode, colors } : {};

  const handleName = handleOf(handle) ?? "";
  const mine = ownPostsIn(own);
  const indexing = `Indexing ${mine.posts.length} of your posts`;
  // The same words finish() reports, in the order it does them.
  const jobs = [
    "Creating the profile",
    live ? `Looking up @${handleName} on X` : `Adding @${handleName}`,
    ...(live ? inspirations.map((h, i) => `Adding @${h} (${i + 1} of ${inspirations.length})`) : []),
    ...(mine.posts.length ? [indexing] : []),
    "Opening your profile",
  ];
  const job = finishing ? jobs.indexOf(finishing.replace(/…$/, "")) : -1;
  const last = step === steps.length - 1;
  // Nothing after the posts is needed, and all of it can be changed later in Settings.
  const early = !live && !last && step >= steps.findIndex((w) => w.key === "samples");
  const addInspiration = () => {
    if (!inspInput.trim()) return;
    const h = handleOf(inspInput);
    setErr(h ? null : NO_HANDLE);
    if (!h) return;
    setInspirations((v) => [...new Set([...v, h])]);
    setInspInput("");
  };
  const providerTitle = !status
    ? null
    : status.working
      ? "Connected to X data"
      : status.state === "unchecked"
        ? "Set up, not checked yet"
      : status.state === "out_of_credit"
        ? "Key valid, no credit"
        : status.configured
          ? "Key present, not working"
          : "No key";

  if (!x) {
    return (
      <Frame title="New profile" actions={<Button variant="quiet" onClick={onCancel}>Cancel</Button>}>
        <Busy>Checking what this copy can read…</Busy>
      </Frame>
    );
  }

  return (
    <Frame
      title="New profile"
      subtitle={live ? "Each step saves as you go." : "Each step saves as you go. Nothing is looked up on X, so it learns from the posts you give it."}
      meta={`Step ${step + 1} of ${steps.length}`}
      inspectorLabel="So far"
      // Below the page in a small window, where the step itself needs the room.
      inspector={
        narrow ? null : (
          <>
            <InspectorHead kicker="New profile" title="So far" />
            <InspectorSection>
              <Facts
                rows={[
                  ...(live ? [["X data", providerTitle ?? "Checking…"] as const] : []),
                  ["Name", name || "Not set"],
                  ["Handle", handleName.trim() ? `@${handleName.trim()}` : "Not set"],
                  live
                    ? ["Learning from", inspirations.length ? `${inspirations.length} ${inspirations.length === 1 ? "account" : "accounts"}` : "Nobody yet"]
                    : ["Followers", followers.trim() || "Not set"],
                  ["Niche", niche || "Not set"],
                  ["Audience", audience || "Not set"],
                  ["Goals", goals || "Not set"],
                  ["Your posts", mine.posts.length],
                  ["Colours", brandingMode === "custom" ? "Custom" : "From Brand Voice"],
                  ["Voice", voiceMode === "manual" ? "Written" : "Learned"],
                  ["Ideas", settings.suggestEnabled ? (INTERVALS.find((i) => i.value === settings.suggestIntervalMinutes)?.label ?? "On") : "Off"],
                ]}
              />
              <p className="text-[11px] leading-4 text-ink2">The profile is created once it has a name and a handle.</p>
            </InspectorSection>
          </>
        )
      }
    >
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-3">
        <ol aria-label="Steps" className="flex flex-wrap gap-1.5">
          {steps.map((w, i) => (
            <li
              key={w.key}
              aria-current={i === step ? "step" : undefined}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] leading-4 ${i === step ? "border-acc bg-tint font-medium text-ink" : "border-line2 text-ink2"}`}
            >
              {i < step ? <Check className="size-3 text-acc-ink" role="img" aria-label="Done" /> : <span className="tabular-nums">{i + 1}.</span>}
              {w.title}
            </li>
          ))}
        </ol>

        <Card as="section" padded={false} aria-labelledby="x-step">
          <div className="border-b border-line px-4 py-2.5">
            <h2 id="x-step" className="text-xs font-semibold">
              {s.title}
            </h2>
            <p className="text-[11px] leading-4 text-ink2">{s.hint}</p>
          </div>

          <div className="flex flex-col gap-3 p-4">
            {err && <Notice tone="bad">{err}</Notice>}
            {partly && (
              <div>
                <Button onClick={() => onDone(partly)} disabled={!!finishing}>Open the profile without the rest</Button>
              </div>
            )}

            {at("provider") && x.on && (
              <>
                {busy && !status && <Busy>Checking…</Busy>}
                {status && (
                  <div role="status" className="flex flex-col items-start gap-1.5 rounded-lg border border-line2 bg-raise px-3 py-2.5">
                    <StatusMark tone={status.working ? "ok" : status.configured && status.state !== "unchecked" ? "mid" : "off"} className="font-semibold">
                      {providerTitle}
                    </StatusMark>
                    <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">
                      <SiteText>{status.message}</SiteText>
                    </p>
                  </div>
                )}
                <div className="flex items-center gap-2.5">
                  <Button onClick={() => void checkProvider(true)} disabled={busy}>
                    {status && status.state !== "unchecked" ? "Check again" : "Check"}, {upToUsd(x.prices.profile)}
                  </Button>
                  {busy && status && (
                    <span role="status" className="inline-flex items-center gap-1.5 text-[11px] text-ink2">
                      <Spinner className="size-3.5" /> Checking…
                    </span>
                  )}
                </div>
                <Help>
                  RanknestAI reads X through <SiteIcon site={x.site} size={14} className="mr-1" />
                  {x.label} with your own key, and you pay for what&apos;s read: {priceList(x)}. Checking is optional. Every button
                  that reads X shows the most it can cost first.
                </Help>
              </>
            )}

            {at("profile") && (
              <Field label="Profile name">
                <input value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="e.g. My founder account" className={inputClass} />
              </Field>
            )}

            {at("handle") && (
              <>
                <Field label="Handle">
                  <XInput value={handle} onChange={setHandle} autoFocus placeholder="@yourhandle or https://x.com/yourhandle" />
                </Field>
                <div role="img" aria-label="Accounts under 25,000 followers are scored against one group of posts, and larger accounts against another" className="grid grid-cols-2 gap-0.5 leading-4">
                  <span className="flex flex-col rounded-l-md bg-raise px-2.5 py-2">
                    <span className="font-medium">Under 25,000 followers</span>
                    <span className="text-[11px] text-ink2">Scored against small accounts</span>
                  </span>
                  <span className="flex flex-col rounded-r-md bg-raise px-2.5 py-2">
                    <span className="font-medium">25,000 and over</span>
                    <span className="text-[11px] text-ink2">Scored against the whole group</span>
                  </span>
                </div>
                {live ? (
                  <Help>
                    Your follower count is read from X, not guessed — it selects which fitted
                    population scores your drafts, and the effects differ sharply above and below
                    25,000 followers.
                  </Help>
                ) : (
                  <Field
                    label="Followers (optional)"
                    hint={badFollowers ? "Use a whole number, such as 1200." : "This picks which group your drafts are scored against. Left empty, it's the small accounts."}
                  >
                    <input value={followers} onChange={(e) => setFollowers(e.target.value)} inputMode="numeric" placeholder="e.g. 1200" aria-invalid={badFollowers || undefined} className={inputClass} />
                  </Field>
                )}
              </>
            )}

            {at("inspiration") && (
              <>
                <div className="flex items-end gap-2">
                  <Field label="Account to learn from" className="min-w-0 flex-1">
                    <XInput
                      value={inspInput}
                      onChange={setInspInput}
                      onEnter={addInspiration}
                      placeholder="@handle, then Enter"
                    />
                  </Field>
                  <Button onClick={addInspiration}>
                    <Plus aria-hidden /> Add
                  </Button>
                </div>
                {inspirations.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {inspirations.map((h) => (
                      <RemovableTag key={h} label={`Remove @${h}`} onRemove={() => setInspirations((v) => v.filter((x) => x !== h))}>
                        <BrandIcon name="x" size={16} showTitle={false} /> @{h}
                      </RemovableTag>
                    ))}
                  </div>
                )}
                <Help>
                  Their posts are indexed into the same brain as yours, so suggestions can draw on
                  what works in your corner of X. Reposts are left out — they are someone else&apos;s words.
                  Reading an account&apos;s posts starts on the Index page, not here.
                </Help>
              </>
            )}

            {at("niche") && (
              <>
                <Field label="Niche">
                  <input value={niche} onChange={(e) => setNiche(e.target.value)} autoFocus placeholder="e.g. bootstrapped SaaS" className={inputClass} />
                </Field>
                <Field label="Audience">
                  <input value={audience} onChange={(e) => setAudience(e.target.value)} placeholder="Who you want reading this" className={inputClass} />
                </Field>
                <Field label="Goals">
                  <textarea value={goals} onChange={(e) => setGoals(e.target.value)} rows={3} placeholder="What a good month on X looks like" className={inputClass} />
                </Field>
              </>
            )}

            {at("samples") && (
              <>
                <OwnPostsField value={own} onChange={setOwn} />
                <Help>
                  {live
                    ? "Optional, but the fastest way to teach the voice — and the only signal available if your account is new. Indexed when the profile is created."
                    : "Optional, but this is what the profile learns your voice from. You can add more on its Index page. Everything after this step can wait, so you can create the profile now."}
                </Help>
              </>
            )}

            {at("branding") && (
              <>
                <ChoiceCards
                  label="Colours"
                  value={brandingMode}
                  onChange={setBrandingMode}
                  options={[
                    ["custom", "Custom colours", "Pick them here"],
                    ["brand", "Use a brand", "Pull from Brand Voice"],
                  ]}
                />
                {brandingMode === "custom" && (
                  <div className="flex flex-wrap gap-4">
                    {([["primary", "Primary"], ["accent", "Accent"]] as const).map(([k, label]) => (
                      <label key={k} className="flex items-center gap-2">
                        <input
                          type="color"
                          value={colors[k]}
                          onChange={(e) => setColors((c) => ({ ...c, [k]: e.target.value }))}
                          className="h-8 w-12 cursor-pointer rounded-md border border-line2 bg-transparent p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                )}
                <Help>Used when generating images for posts.</Help>
              </>
            )}

            {at("voice") && (
              <>
                <ChoiceCards
                  label="Voice"
                  value={voiceMode}
                  onChange={setVoiceMode}
                  options={[
                    ["learned", "Learn it", "Distil from indexed posts"],
                    ["manual", "Write it", "Describe it yourself"],
                  ]}
                />
                <Field label={voiceMode === "manual" ? "How you sound" : "Notes"}>
                  <textarea
                    value={voiceText}
                    onChange={(e) => setVoiceText(e.target.value)}
                    rows={5}
                    placeholder={voiceMode === "manual"
                      ? "Direct, concrete, no hype. Short sentences. Concrete numbers over adjectives."
                      : "Optional notes to steer what gets learned…"}
                    className={inputClass}
                  />
                </Field>
                <Help>{LINTER_NOTE}</Help>
              </>
            )}

            {at("settings") && (
              <>
                <Switch
                  label="Suggest new ideas"
                  on={settings.suggestEnabled}
                  onChange={(on) => setSettings((v) => ({ ...v, suggestEnabled: on }))}
                />
                <Field label="How often">
                  <select
                    value={settings.suggestIntervalMinutes}
                    onChange={(e) => setSettings((v) => ({ ...v, suggestIntervalMinutes: Number(e.target.value) }))}
                    className={inputClass}
                  >
                    {INTERVALS.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}
                  </select>
                </Field>
                <p className="rounded-lg border border-line2 bg-raise px-3 py-2.5 leading-[18px]">
                  This runs while RanknestAI is running on your computer, so a schedule here is a
                  cadence, not a guarantee.
                </p>
              </>
            )}

            {finishing && (
              <>
                <ul className="flex flex-col gap-1.5">
                  {jobs.map((label, i) => (
                    <li key={label} className="flex flex-wrap items-center justify-between gap-x-3">
                      <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
                      <StatusMark tone={i < job ? "ok" : i === job ? "mid" : "off"}>{i < job ? "Done" : i === job ? "Running" : "Waiting"}</StatusMark>
                    </li>
                  ))}
                </ul>
                <span aria-hidden className="block h-0.5 rounded-full bg-line">
                  <span className="block h-0.5 rounded-full bg-acc transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${(Math.max(0, job) / jobs.length) * 100}%` }} />
                </span>
              </>
            )}
          </div>

          <div className="flex flex-col gap-2 border-t border-line p-4">
            {last && x.on && (
              <Help>
                Creating the profile looks up {inspirations.length + 1} {inspirations.length ? "accounts" : "account"} on X, for {upToUsd(roundUsd((inspirations.length + 1) * x.prices.profile))}.
              </Help>
            )}
            <div className="flex items-center justify-between gap-2">
              <Button variant="quiet" disabled={!!finishing} onClick={() => (step === 0 ? onCancel() : setStep((n) => n - 1))}>
                <ArrowLeft aria-hidden /> {step === 0 ? "Cancel" : "Back"}
              </Button>
              {early && (
                <Button className="ml-auto" onClick={() => void finish()} disabled={busy || !!finishing}>
                  Create profile now
                </Button>
              )}
              <Button
                variant="primary"
                disabled={!canNext || badFollowers || busy || !!finishing}
                aria-busy={busy || !!finishing || undefined}
                onClick={() => {
                  if (last) return void finish();
                  // The name has no identity to save against yet — it is buffered and
                  // written together with the handle on the next step, which creates the row.
                  if (at("profile")) return void save({ name, onboardingStep: 2 });
                  if (at("handle")) {
                    const h = handleOf(handle);
                    if (!h) return setErr(NO_HANDLE);
                    setHandle(h);
                    return void save({
                      name, handle: h, profileUrl: `https://x.com/${h}`, onboardingStep: 3,
                    });
                  }
                  if (at("niche")) return void save({ ...typedIn("niche"), onboardingStep: 5 });
                  if (at("branding")) return void save({ ...typedIn("branding"), onboardingStep: 7 });
                  setStep((n) => n + 1);
                }}
              >
                {busy || finishing ? <Spinner /> : null}
                {last ? (finishing ? "Creating…" : "Create profile") : "Continue"}
                {!last && !finishing && <ArrowRight aria-hidden />}
              </Button>
            </div>

            {finishing && (
              // Naming the step matters more than the spinner: "Looking up @handle on X…" explains a
              // wait that a bare spinner does not.
              <p role="status" className="flex items-center justify-end gap-1.5 text-[11px] text-ink2">
                <Spinner className="size-3" />
                {finishing}
              </p>
            )}
          </div>
        </Card>
      </div>
    </Frame>
  );
}

/** Counted from the linter's own list (lib/brand/lint), so it can't fall behind it. */
export const LINTER_NOTE = `Either way, RanknestAI's robotic-phrasing linter still applies — ${ROBOTIC_WORDS.length} words and 6 sentence shapes that read as AI-written.`;

const Help = ({ children }: { children: ReactNode }) => <p className="max-w-[90ch] text-[11px] leading-[17px] text-ink2">{children}</p>;

/** A field for an X handle. */
function XInput({ value, onChange, onEnter, ...rest }: { value: string; onChange: (v: string) => void; onEnter?: () => void; placeholder: string; autoFocus?: boolean }) {
  return (
    <span className="relative block">
      <span className="pointer-events-none absolute top-2 left-2.5 flex">
        <BrandIcon name="x" size={16} showTitle={false} />
      </span>
      <input
        {...rest}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onEnter ? (e) => e.key === "Enter" && onEnter() : undefined}
        className={`${inputClass} pl-9`}
      />
    </span>
  );
}
