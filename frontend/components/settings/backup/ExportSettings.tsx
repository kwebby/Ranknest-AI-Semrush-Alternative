"use client";

import { useCallback, useId, useState } from "react";
import { Lock } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import {
  API_KEY_PROVIDERS,
  SETTINGS_SECTIONS,
  formatBytes,
  pickClientPrefs,
  type ApiKeyProvider,
  type SettingsSectionId,
  type SettingsSelection,
} from "@/lib/backup/types";
import { backupApi, readLocalStorage, settingsApi, teamApi } from "../api";
import { Button, Checkbox, Note, PassphraseField, SUBHEAD, formatDateTime } from "../ui";
import { asApiError } from "./shared";

/**
 * Settings export: pick what goes in, lock the secret parts with a passphrase, then save
 * the `.rnsettings` file (a download)
 * or — mode "team" — publish it to the team's Supabase project for teammates to import.
 *
 * Every section starts ticked except the Supabase project (a complete file is the safe
 * default: an export that silently leaves things out is the classic trap). Never offered
 * at all: the Google sign-in and the plaintext key cache — they are not in SETTINGS_SECTIONS, so
 * their absence cannot be mistaken for an unticked box.
 */

export const DEFAULT_SECTIONS: SettingsSectionId[] = SETTINGS_SECTIONS.filter((s) => s.defaultOn).map((s) => s.id);
export const ALL_PROVIDERS: ApiKeyProvider[] = API_KEY_PROVIDERS.map((p) => p.id);

/** Each provider's own site, for its icon in the list. */
const PROVIDER_SITES: Record<ApiKeyProvider, string> = {
  openrouter: "openrouter.ai",
  openai: "openai.com",
  dataforseo: "dataforseo.com",
  google_cloud: "google.com",
  google_oauth: "google.com",
  bing: "bing.com",
  google_maps: "maps.google.com",
  x_api: "x.com",
};

/** What a secret section says beside its name. */
export function EncryptedTag({ children = "Encrypted" }: { children?: string }) {
  return (
    <span className="rn-tag">
      <Lock className="size-2.5" aria-hidden /> {children}
    </span>
  );
}

export function needsPassphrase(sections: SettingsSectionId[]): boolean {
  return SETTINGS_SECTIONS.some((s) => s.secret && sections.includes(s.id));
}

/** The selection sent to the server. Client-side prefs are filtered here, before they leave the page. */
export function buildSelection(
  sections: SettingsSectionId[],
  providers: ApiKeyProvider[],
  passphrase: string | undefined,
): SettingsSelection {
  return {
    sections,
    providers: sections.includes("api_keys") ? providers : undefined,
    passphrase: passphrase || undefined,
    client: pickClientPrefs(readLocalStorage(), sections),
  };
}

/** Section tick-list with the per-provider choice nested under API keys. */
export function SettingsPicker({
  sections,
  onSections,
  providers,
  onProviders,
  disabled,
}: {
  sections: SettingsSectionId[];
  onSections: (next: SettingsSectionId[]) => void;
  providers: ApiKeyProvider[];
  onProviders: (next: ApiKeyProvider[]) => void;
  disabled?: boolean;
}) {
  const legendId = useId();
  const toggle = <T extends string>(list: T[], id: T, on: boolean): T[] =>
    on ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id);

  return (
    <fieldset aria-labelledby={legendId} className="min-w-0" disabled={disabled}>
      <legend id={legendId} className={`mb-2.5 ${SUBHEAD}`}>
        What to include
      </legend>
      <div className="grid gap-x-4 gap-y-3 [grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr))]">
      {SETTINGS_SECTIONS.map((s) => (
        <div key={s.id} className={s.id === "api_keys" && sections.includes("api_keys") ? "col-span-full" : ""}>
          <Checkbox
            checked={sections.includes(s.id)}
            onChange={(on) => onSections(toggle(sections, s.id, on))}
            disabled={disabled}
            label={
              <span className="inline-flex flex-wrap items-center gap-1.5">
                {s.label}
                {s.secret && <EncryptedTag />}
              </span>
            }
            hint={s.description}
          />
          {s.id === "api_keys" && sections.includes("api_keys") && (
            <fieldset className="ml-[22px] mt-2 grid gap-x-4 gap-y-2.5 rounded-md border border-line px-3 pb-2.5 pt-1.5 [grid-template-columns:repeat(auto-fit,minmax(min(190px,100%),1fr))]">
              <legend className="px-1 text-[11px] text-ink2">Providers</legend>
              {API_KEY_PROVIDERS.map((p) => (
                <Checkbox
                  key={p.id}
                  checked={providers.includes(p.id)}
                  onChange={(on) => onProviders(toggle(providers, p.id, on))}
                  disabled={disabled}
                  label={
                    <span className="inline-flex items-center gap-1.5">
                      <SiteIcon site={PROVIDER_SITES[p.id]} size={14} untrusted /> {p.label}
                    </span>
                  }
                />
              ))}
            </fieldset>
          )}
        </div>
      ))}
      </div>
    </fieldset>
  );
}

type Outcome =
  | { tone: "success"; text: string }
  | { tone: "error"; text: string };

export function ExportSettings({ mode, onDone }: { mode: "file" | "team"; onDone?: () => void }) {
  const [sections, setSections] = useState<SettingsSectionId[]>(DEFAULT_SECTIONS);
  const [providers, setProviders] = useState<ApiKeyProvider[]>(ALL_PROVIDERS);
  const [passphrase, setPassphrase] = useState("");
  const [passValid, setPassValid] = useState(false);
  const [working, setWorking] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const secret = needsPassphrase(sections);
  const providersOk = !sections.includes("api_keys") || providers.length > 0;
  const canExport = sections.length > 0 && providersOk && (!secret || passValid) && !working;
  const onValid = useCallback((v: boolean) => setPassValid(v), []);

  const run = async () => {
    setWorking(true);
    setOutcome(null);
    try {
      const sel = buildSelection(sections, providers, secret ? passphrase : undefined);
      if (mode === "team") {
        const { meta } = await teamApi.publishSettings(sel);
        setOutcome({
          tone: "success",
          text: `Published for your team · ${formatDateTime(meta.publishedAt)} · ${formatBytes(meta.bytes)}. Teammates can import it from Team & sync.`,
        });
        onDone?.();
        return;
      }
      const built = await settingsApi.export(sel);
      const a = document.createElement("a");
      a.href = backupApi.downloadUrl("export", built.ref);
      a.download = built.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setOutcome({ tone: "success", text: `Downloading ${built.name} (${formatBytes(built.bytes)}).` });
      onDone?.();
    } catch (err) {
      setOutcome({ tone: "error", text: asApiError(err).message });
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="space-y-4">
      <SettingsPicker
        sections={sections}
        onSections={setSections}
        providers={providers}
        onProviders={setProviders}
        disabled={working}
      />

      {secret && (
        <div className="max-w-md">
          <PassphraseField value={passphrase} onChange={setPassphrase} onValidChange={onValid} mode="create" />
          <p className="mt-1.5 text-[11px] leading-4 text-ink2">
            {mode === "team"
              ? "Teammates need this passphrase to import. There is no way to recover it."
              : "You'll need it to import this file. There is no way to recover it."}
          </p>
        </div>
      )}

      <Note tone="warn">
        {mode === "team"
          ? "Anyone on your team with this passphrase can read these API keys. Share the passphrase with them directly, not alongside the file."
          : "Anyone with this file and its passphrase can read your API keys. Store it somewhere only you control."}
      </Note>
      <p className="text-[11px] leading-4 text-ink2">Never in this file: your Google sign-in.</p>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => void run()} disabled={!canExport} busy={working}>
          {mode === "team" ? "Publish to team" : "Export settings…"}
        </Button>
        {sections.length === 0 && <span className="text-[11px] text-ink2">Tick at least one section.</span>}
        {!providersOk && <span className="text-[11px] text-ink2">Tick at least one provider, or untick API keys.</span>}
      </div>

      {outcome && (
        <Note tone={outcome.tone}>{outcome.text}</Note>
      )}
    </div>
  );
}
