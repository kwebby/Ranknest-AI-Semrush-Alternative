"use client";

import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { PROVIDER_LINKS } from "@/lib/provider-links";
import { X_API_READING } from "@/lib/x/providers/x-api-prices";
import { priceList } from "@/lib/x/shapes";
import { AiModelCard } from "./AiModelCard";
import { BingKeyHelp, BingTestKey } from "./BingTestKey";
import { KEYS_SAVED_EVENT, plansApi } from "./api";
import { CODE, Field, INPUT_CLASS } from "./primitives";
import { SettingsPage } from "./SettingsPage";
import { Button, CARD_WIDTH } from "./ui";

/**
 * Settings → API keys & models (/settings/keys): the API keys form and the AI model card
 * from the original single-page Settings, behaviour unchanged. There is no "spend without
 * asking" switch: AI chat asks before every step that costs credits, always.
 *
 * Keys are kept in BOTH places on purpose: localStorage so the form repopulates
 * instantly on this machine, and — via POST /api/settings/env — .env.local on the
 * server, which is the only copy the API routes can actually read. A settings import
 * refreshes the localStorage copy through mergeIntoApiKeysCache() so this form shows
 * the imported keys the next time it opens.
 *
 * Each group says whether the server has its keys, from GET /api/settings/env, which answers only
 * yes or no for each one. A key's value never comes back from the server.
 */

export const KEYS_STORAGE_KEY = "seofy.apikeys";

/**
 * Must stay in step with SECRET_KEYS in app/api/settings/env/route.ts.
 *
 * A key that route accepts but this form leaves out could only ever be entered in first-run
 * onboarding, so anyone who skipped that could never add it.
 */
type ApiKeyField =
  | "dataforseoLogin"
  | "dataforseoPassword"
  | "openrouter"
  | "openai"
  | "gscClientId"
  | "gscClientSecret"
  | "googleApiKey"
  | "bingWebmaster"
  | "googleMaps"
  | "xApi";

type ApiKeys = Record<ApiKeyField, string>;

const EMPTY_KEYS: ApiKeys = {
  dataforseoLogin: "",
  dataforseoPassword: "",
  openrouter: "",
  openai: "",
  gscClientId: "",
  gscClientSecret: "",
  googleApiKey: "",
  bingWebmaster: "",
  googleMaps: "",
  xApi: "",
};

/** Only the fields this form has. A cache or an import from an older version may hold keys the app no longer uses. */
const known = (values: unknown): Partial<ApiKeys> =>
  Object.fromEntries(Object.entries(values && typeof values === "object" ? values : {}).filter(([k, v]) => Object.hasOwn(EMPTY_KEYS, k) && typeof v === "string"));

/**
 * Merge imported values into the form cache, keeping every field the import does not
 * carry. Only non-empty strings are taken: an import never blanks a key in the form.
 */
export function mergeIntoApiKeysCache(values: Record<string, string>): void {
  try {
    const raw = window.localStorage.getItem(KEYS_STORAGE_KEY);
    const next: ApiKeys = { ...EMPTY_KEYS, ...known(raw ? JSON.parse(raw) : null) };
    for (const [k, v] of Object.entries(known(values))) if (v) next[k as ApiKeyField] = v;
    window.localStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable or the cache was not JSON — the form falls back to empty fields */
  }
}

/** Locally-cached keys. `loaded` gates the copy into form state so we don't clobber typing. */
function useApiKeys() {
  const [keys, setKeys] = useState<ApiKeys>(EMPTY_KEYS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      try {
        const raw = window.localStorage.getItem(KEYS_STORAGE_KEY);
        if (raw) setKeys({ ...EMPTY_KEYS, ...known(JSON.parse(raw)) });
      } catch {}
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = useCallback((next: ApiKeys) => {
    setKeys(next);
    try {
      window.localStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(next));
    } catch {}
  }, []);

  return { keys, save, loaded };
}

/** Each field's name in GET /api/settings/env's `present` map. Must stay in step with SECRET_KEYS in lib/env-keys.ts. */
const ENV_NAME: Record<ApiKeyField, string> = {
  dataforseoLogin: "DATAFORSEO_USERNAME",
  dataforseoPassword: "DATAFORSEO_PASSWORD",
  openrouter: "OPENROUTER_API_KEY",
  openai: "OPENAI_API_KEY",
  gscClientId: "GOOGLE_CLIENT_ID",
  gscClientSecret: "GOOGLE_CLIENT_SECRET",
  googleApiKey: "GOOGLE_API_KEY",
  bingWebmaster: "BING_WEBMASTER_API_KEY",
  googleMaps: "GOOGLE_MAPS_API_KEY",
  xApi: "X_BEARER_TOKEN",
};

const SECTIONS = [
  { id: "keys-title", label: "API Keys" },
  { id: "keys-dataforseo", label: "Keyword & SERP Data" },
  { id: "keys-openrouter", label: "OpenRouter" },
  { id: "keys-openai", label: "OpenAI" },
  { id: "keys-google", label: "Google Search Console" },
  { id: "keys-bing", label: "Bing Webmaster Tools" },
  { id: "keys-maps", label: "Google Maps" },
  { id: "keys-youtube", label: "YouTube" },
  { id: "keys-x", label: "X" },
  { id: "where-ai-runs", label: "Where AI runs" },
];

const LINK = "font-medium text-acc-ink underline underline-offset-2 hover:no-underline";

/** One provider: its name and whether its keys are saved on the left, its fields on the right. */
function KeyGroup({ id, title, hint, status, children }: { id: string; title: ReactNode; hint: string; status: { tone: StatusTone; text: string } | null; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-name`} className="flex scroll-mt-2 flex-wrap items-start gap-x-4 gap-y-3 border-t border-line p-4">
      <div className="flex max-w-[230px] min-w-0 flex-[1_1_190px] flex-col gap-1.5">
        <h3 id={`${id}-name`} className="flex items-center gap-1.5 text-xs font-semibold text-ink">
          {title}
        </h3>
        <p className="text-[11px] leading-4 text-ink2">{hint}</p>
        <div className="min-h-4 text-[11px] leading-4 text-ink2">{status && <StatusMark tone={status.tone}>{status.text}</StatusMark>}</div>
      </div>
      <div className="flex min-w-0 flex-[3_1_400px] flex-col gap-2.5">{children}</div>
    </section>
  );
}

const PAIR = "grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr))]";
const HELP = "text-[11px] leading-4 text-ink2";

export function ApiKeysSection() {
  const { keys, save, loaded } = useApiKeys();

  const [form, setForm] = useState<ApiKeys>(keys);
  const [keysSaved, setKeysSaved] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [syncing, setSyncing] = useState(false);
  /** Which keys the server has (never their values). Null until it answers. */
  const [present, setPresent] = useState<Record<string, boolean> | null>(null);

  // Copy the cached keys into the form once they are read (and only then, so typing that
  // started before the read is not clobbered by an empty object).
  useEffect(() => {
    if (!loaded) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) setForm(keys);
    });
    return () => {
      cancelled = true;
    };
  }, [loaded, keys]);

  useEffect(() => {
    let alive = true;
    const read = () => {
      void plansApi
        .env()
        .then((env) => {
          if (alive) setPresent(env.present);
        })
        .catch(() => null); // "Where AI runs" below says when it can't be read.
    };
    read();
    window.addEventListener(KEYS_SAVED_EVENT, read);
    return () => {
      alive = false;
      window.removeEventListener(KEYS_SAVED_EVENT, read);
    };
  }, []);

  const saveKeys = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    save(form);
    setKeysSaved(true);
    setTimeout(() => setKeysSaved(false), 2000);
    setSyncing(true);
    setNote(null);
    try {
      const res = await fetch("/api/settings/env", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const json = (await res.json()) as { note?: string };
      setNote({ ok: true, text: json.note ?? "Saved on this computer." });
      // "Where AI runs" below reads which keys exist once; tell it to read again.
      if (res.ok) window.dispatchEvent(new Event(KEYS_SAVED_EVENT));
    } catch {
      setNote({ ok: false, text: "Couldn't save your keys. The log in Settings → System status says why." });
    } finally {
      setSyncing(false);
    }
  };

  /** `empty` shows while the server has no such key. A saved one shows dots in its place, never its value. */
  const bind = (field: ApiKeyField, empty: string) => ({
    value: form[field],
    onChange: (e: ChangeEvent<HTMLInputElement>) => setForm((prev) => ({ ...prev, [field]: e.target.value })),
    placeholder: present?.[ENV_NAME[field]] ? "Saved ••••••••" : empty,
    autoComplete: "off",
    spellCheck: false,
    className: INPUT_CLASS,
  });

  const statusOf = (...fields: ApiKeyField[]): { tone: StatusTone; text: string } | null => {
    if (!present) return null;
    // Blank fields are never sent, so clearing one changes nothing.
    if (fields.some((f) => form[f].trim() && form[f] !== keys[f])) return { tone: "mid", text: "Not saved yet" };
    const n = fields.filter((f) => present[ENV_NAME[f]]).length;
    if (n === fields.length) return { tone: "ok", text: "Saved" };
    return n ? { tone: "mid", text: "Partly set" } : { tone: "off", text: "Not set" };
  };

  return (
    <SettingsPage
      title="API keys & models"
      description="The keys that power live data and AI, and the model RanknestAI uses. Keys stay on this computer."
      meta="Keys stay on this computer"
      sections={SECTIONS}
    >
      <form onSubmit={saveKeys} aria-labelledby="keys-title" className={`${CARD_WIDTH} rounded-lg border border-line bg-panel`}>
        {/* Save stays in view while the groups scroll under it. */}
        <div className="sticky top-0 z-[5] flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2 rounded-t-lg bg-panel px-4 py-2.5">
          <div className="min-w-0 flex-1 basis-64">
            <h2 id="keys-title" className="scroll-mt-[-44px] text-[13px] font-semibold leading-5 text-ink">
              API Keys
            </h2>
            <p className={HELP}>
              Saving{" "}
              <b className="font-semibold text-ink">
                syncs these into <code className={CODE}>.env.local</code>
              </b>{" "}
              on the server so OAuth and API calls can use them.
            </p>
          </div>
          <div className="flex items-center gap-3">
            {keysSaved && (
              <span role="status" className="text-xs text-ink">
                <StatusMark tone="ok">Saved</StatusMark>
              </span>
            )}
            <Button type="submit" variant="primary" disabled={syncing}>
              {syncing ? "Saving…" : "Save & sync to .env"}
            </Button>
          </div>
          {note && (
            <p role={note.ok ? "status" : "alert"} className="basis-full text-xs text-ink">
              <StatusMark tone={note.ok ? "ok" : "bad"} wrap>
                {note.text}
              </StatusMark>
            </p>
          )}
        </div>

        <KeyGroup
          id="keys-dataforseo"
          title={
            <>
              <SiteIcon site="dataforseo.com" size={16} />{" "}Keyword &amp; SERP Data
            </>
          }
          hint="Search volume, keyword, SERP & backlink data"
          status={statusOf("dataforseoLogin", "dataforseoPassword")}
        >
          <div className={PAIR}>
            <Field label="API Login">
              <input {...bind("dataforseoLogin", "email / login")} />
            </Field>
            <Field label="API Password">
              <input {...bind("dataforseoPassword", "Your API password")} type="password" />
            </Field>
          </div>
          <p className={HELP}>
            No account yet?{" "}
            <a href={PROVIDER_LINKS.dataforseo} target="_blank" rel="noreferrer" className={LINK}>
              Create a DataForSEO account
            </a>
            . It is pay as you go, with no subscription. New accounts get $1 of free credit, and Google SERP results are $0.60 per
            1,000 requests, so you can test with real data before topping up.
          </p>
        </KeyGroup>

        <KeyGroup
          id="keys-openrouter"
          title={
            <>
              <SiteIcon site="openrouter.ai" size={16} /> OpenRouter
            </>
          }
          hint="Multi-model LLM gateway"
          status={statusOf("openrouter")}
        >
          <Field label="API Key">
            <input {...bind("openrouter", "sk-or-...")} type="password" />
          </Field>
          <p className={HELP}>
            Get a key at{" "}
            <a href={PROVIDER_LINKS.openrouter} target="_blank" rel="noreferrer" className={LINK}>
              <SiteIcon site="openrouter.ai" size={14} className="mr-1" />
              openrouter.ai/keys
            </a>
          </p>
        </KeyGroup>

        <KeyGroup
          id="keys-openai"
          title={
            <>
              <SiteIcon site="openai.com" size={16} /> OpenAI
            </>
          }
          hint="GPT models & embeddings"
          status={statusOf("openai")}
        >
          <Field label="API Key">
            <input {...bind("openai", "sk-...")} type="password" />
          </Field>
          <p className={HELP}>
            Get a key at{" "}
            <a href={PROVIDER_LINKS.openai} target="_blank" rel="noreferrer" className={LINK}>
              <SiteIcon site="platform.openai.com" size={14} className="mr-1" />
              platform.openai.com/api-keys
            </a>
          </p>
        </KeyGroup>

        <KeyGroup
          id="keys-google"
          title={
            <>
              <BrandIcon name="google" size={16} showTitle={false} /> Google Search Console
            </>
          }
          hint="OAuth client for property data"
          status={statusOf("gscClientId", "gscClientSecret")}
        >
          <div className={PAIR}>
            <Field label="Client ID">
              <input {...bind("gscClientId", "xxxx.apps.googleusercontent.com")} />
            </Field>
            <Field label="Client Secret">
              <input {...bind("gscClientSecret", "Your client secret")} type="password" />
            </Field>
          </div>
          <p className={HELP}>
            Server-side, set <code className={CODE}>GOOGLE_CLIENT_ID</code> &amp; <code className={CODE}>GOOGLE_CLIENT_SECRET</code> in{" "}
            <code className={CODE}>.env.local</code> to enable live OAuth. Add the redirect URI shown under{" "}
            <Link href="/settings/webhooks" className={LINK}>
              Webhooks
            </Link>{" "}
            to your Google Cloud OAuth client.
          </p>
        </KeyGroup>

        <KeyGroup
          id="keys-bing"
          title={
            <>
              <BrandIcon name="bing" size={16} showTitle={false} /> Bing Webmaster Tools
            </>
          }
          hint="Bing clicks, queries, crawl & AI citations"
          status={statusOf("bingWebmaster")}
        >
          <Field label="API Key">
            <input {...bind("bingWebmaster", "Paste your Bing API key")} type="password" />
          </Field>
          <BingTestKey saved={!!present?.BING_WEBMASTER_API_KEY} unsaved={!!form.bingWebmaster.trim() && form.bingWebmaster !== keys.bingWebmaster} />
          <BingKeyHelp />
        </KeyGroup>

        {/* Optional: the Local maps draw their own street map without it (lib/local/tiles). */}
        <KeyGroup
          id="keys-maps"
          title={
            <>
              <BrandIcon name="google" size={16} showTitle={false} /> Google Maps Platform
            </>
          }
          hint="Optional, Google Maps under the Local maps"
          status={statusOf("googleMaps")}
        >
          <Field label="Google Maps Platform key">
            <input {...bind("googleMaps", "AIza...")} type="password" />
          </Field>
          <p className={HELP}>
            Shows Google Maps under the Local grid and competitor maps. It needs the{" "}
            <a href="https://console.cloud.google.com/apis/library/tile.googleapis.com" target="_blank" rel="noreferrer" className={LINK}>
              <SiteIcon site="console.cloud.google.com" size={14} className="mr-1" />
              Map Tiles API
            </a>{" "}
            enabled, with billing on, in your Google Cloud project: 100,000 map tiles a month are free, then $0.60 per 1,000.
          </p>
        </KeyGroup>

        {/* Optional: it only turns on one tab of Trends. It's here as well as in onboarding, so
            someone who skipped that can still add it. */}
        <KeyGroup id="keys-youtube" title="YouTube" hint="Optional, the YouTube tab of Trends" status={statusOf("googleApiKey")}>
          <Field
            label={
              <>
                <BrandIcon name="google" size={16} showTitle={false} /> Google API Key
              </>
            }
          >
            <input {...bind("googleApiKey", "AIza...")} type="password" />
          </Field>
          <p className={HELP}>
            The Google key is a <strong className="font-semibold text-ink">YouTube Data API v3</strong> key, not the OAuth client above,
            and it enables the YouTube tab. Everything else in Trends works without it.
          </p>
        </KeyGroup>

        {/* Optional, and only here: X charges for every read, so onboarding doesn't ask for it. */}
        <KeyGroup
          id="keys-x"
          title={
            <>
              <BrandIcon name="x" size={16} showTitle={false} /> X API (optional)
            </>
          }
          hint="Live posts, profiles and trends from X"
          status={statusOf("xApi")}
        >
          <Field label="Bearer token">
            <input {...bind("xApi", "Paste your app's Bearer token")} type="password" />
          </Field>
          <p className={HELP}>
            Turns on trackers, reading accounts and searching X. Everything else, X Master included, works without it. X charges you for
            what&apos;s read: {priceList(X_API_READING)}. Each button shows the most it can cost first.
          </p>
          <p className={HELP}>
            Get the token, buy credits and set a spending limit in{" "}
            <a href={PROVIDER_LINKS.x} target="_blank" rel="noreferrer" className={LINK}>
              <SiteIcon site="x.com" size={14} className="mr-1" />
              X&apos;s developer console
            </a>
            . The token can only read. X&apos;s{" "}
            <a href="https://developer.x.com/en/developer-terms/agreement-and-policy.html" target="_blank" rel="noreferrer" className={LINK}>
              developer terms
            </a>{" "}
            then apply to you: what&apos;s deleted on X has to be removed here too, under X Master → Settings.
          </p>
        </KeyGroup>
      </form>

      <AiModelCard />
    </SettingsPage>
  );
}
