"use client";

import { useCallback, useRef, useState } from "react";
import { FileKey2, Lock, RotateCcw } from "lucide-react";
import {
  SETTINGS_EXT,
  SETTINGS_SECTIONS,
  pickClientPrefs,
  type ImportMode,
  type SettingsApplyResult,
  type SettingsImportPreview,
  type SettingsInspectResult,
  type SettingsPreviewItem,
  type SettingsSectionId,
  type SettingsSource,
} from "@/lib/backup/types";
import { backupApi, readLocalStorage, settingsApi, writeLocalStorage } from "../api";
import { mergeIntoApiKeysCache } from "../ApiKeysSection";
import { StatusMark } from "@/components/v2/StatusMark";
import { Button, ConfirmDialog, Note, PassphraseField, Segmented, formatDateTime } from "../ui";
import { asApiError, fileNameOf } from "./shared";

/**
 * Settings import: pick a `.rnsettings` file (or read the team's published one) →
 * inspect (readable without the passphrase) → passphrase → preview → choose Merge /
 * Replace / Skip per section → confirm → apply.
 *
 * Nothing is written before the confirmation. The preview lists which keys the file would
 * touch and how each compares with this computer (not set / same / different) — never a
 * value. After the server applies its part, the renderer writes the client-side entries
 * into localStorage and refreshes the API-keys form cache, because the server cannot see
 * either.
 */

const MODE_OPTIONS: { value: ImportMode; label: string }[] = [
  { value: "merge", label: "Merge" },
  { value: "replace", label: "Replace" },
  { value: "skip", label: "Skip" },
];

const CURRENT_LABEL: Record<SettingsPreviewItem["current"], string> = {
  empty: "Not set here",
  same: "Same",
  different: "Different",
};

const CLIENT_SECTIONS: SettingsSectionId[] = ["ai_prefs", "audit_defaults", "app_prefs"];

const sectionLabel = (id: SettingsSectionId) => SETTINGS_SECTIONS.find((s) => s.id === id)?.label ?? id;

/**
 * How many items a choice would change: Merge fills what is empty — a whole item, or the
 * empty parts of one that is set (`mergeChanges`: a built Brand Voice with no word lists yet,
 * an X profile's missing groups); Replace overwrites what differs.
 */
function changeCount(items: SettingsPreviewItem[], mode: ImportMode): number {
  if (mode === "skip") return 0;
  if (mode === "merge") return items.filter((i) => i.current === "empty" || i.mergeChanges).length;
  return items.filter((i) => i.current !== "same").length;
}

export function ImportSettings({ source, onDone }: { source?: SettingsSource; onDone?: () => void }) {
  const [picked, setPicked] = useState<{ source: SettingsSource; label: string } | null>(null);
  const [inspect, setInspect] = useState<SettingsInspectResult | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [passError, setPassError] = useState<string | null>(null);
  const [preview, setPreview] = useState<SettingsImportPreview | null>(null);
  const [choices, setChoices] = useState<Partial<Record<SettingsSectionId, ImportMode>>>({});
  const [expanded, setExpanded] = useState<Partial<Record<SettingsSectionId, boolean>>>({});
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState<null | "upload" | "inspect" | "preview" | "apply">(null);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<SettingsApplyResult | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const reset = useCallback(() => {
    setPicked(null);
    setInspect(null);
    setPassphrase("");
    setPassError(null);
    setPreview(null);
    setChoices({});
    setExpanded({});
    setConfirming(false);
    setError(null);
    setApplied(null);
  }, []);

  const runInspect = async (src: SettingsSource, label: string) => {
    setPicked({ source: src, label });
    setError(null);
    setWorking("inspect");
    try {
      setInspect(await settingsApi.inspect(src));
    } catch (err) {
      setError(asApiError(err).message);
    } finally {
      setWorking(null);
    }
  };

  const pick = () => {
    setError(null);
    fileInput.current?.click();
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(SETTINGS_EXT)) {
      setError(`That isn't a RanknestAI settings file (${SETTINGS_EXT}).`);
      return;
    }
    setWorking("upload");
    setError(null);
    try {
      const up = await backupApi.upload(file);
      setWorking(null);
      await runInspect({ kind: "upload", ref: up.ref }, file.name);
    } catch (err) {
      setError(asApiError(err).message);
      setWorking(null);
    }
  };

  const runPreview = async () => {
    if (!inspect) return;
    setWorking("preview");
    setPassError(null);
    setError(null);
    try {
      const clientKeys = pickClientPrefs(readLocalStorage(), CLIENT_SECTIONS);
      const p = await settingsApi.preview(inspect.token, inspect.encrypted ? passphrase : undefined, clientKeys);
      setPreview(p);
      setChoices(Object.fromEntries(p.sections.map((s) => [s.id, s.defaultMode])));
    } catch (err) {
      const e = asApiError(err);
      if (e.code === "bad_passphrase" || e.code === "passphrase_required") {
        setPassError(e.code === "bad_passphrase" ? "That passphrase doesn't unlock this file." : "Enter the passphrase.");
      } else setError(e.message);
    } finally {
      setWorking(null);
    }
  };

  const runApply = async () => {
    if (!inspect) return;
    setWorking("apply");
    setError(null);
    try {
      const res = await settingsApi.apply(inspect.token, inspect.encrypted ? passphrase : undefined, choices);
      for (const block of res.client) writeLocalStorage(block.entries, block.mode);
      if (res.apiKeysForForm && Object.keys(res.apiKeysForForm).length) mergeIntoApiKeysCache(res.apiKeysForForm);
      setApplied(res);
      setConfirming(false);
      setPassphrase("");
      onDone?.();
    } catch (err) {
      const e = asApiError(err);
      setConfirming(false);
      if (e.code === "bad_passphrase") {
        setPreview(null);
        setPassError("That passphrase doesn't unlock this file.");
      } else setError(e.message);
    } finally {
      setWorking(null);
    }
  };

  /* ───────── views ───────── */

  const hiddenInput = (
    <input
      ref={fileInput}
      type="file"
      accept={SETTINGS_EXT}
      className="sr-only"
      tabIndex={-1}
      aria-hidden
      onChange={(e) => {
        void onFile(e.target.files?.[0]);
        e.target.value = "";
      }}
    />
  );

  if (applied) {
    const lines = applied.applied.filter((a) => a.changed > 0);
    return (
      <div className="space-y-3">
        <Note
          tone="success"
          action={
            <Button onClick={() => window.location.reload()}>
              Reload now
            </Button>
          }
        >
          <p className="font-semibold">Settings imported.</p>
          {lines.length ? (
            <ul className="mt-1 list-disc pl-4">
              {lines.map((a) => (
                <li key={a.id}>
                  {sectionLabel(a.id)}: {a.changed} changed
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1">Nothing needed changing. This computer already had these settings.</p>
          )}
          <p className="mt-1">Theme, sidebar and chat preferences take effect after a reload.</p>
        </Note>
        <Button variant="quiet" onClick={reset}>
          <RotateCcw aria-hidden /> Import another file
        </Button>
      </div>
    );
  }

  if (!inspect) {
    return (
      <div className="space-y-3">
        {hiddenInput}
        {source?.kind === "team" ? (
          <Button onClick={() => void runInspect(source, "Team settings")} busy={working === "inspect"}>
            <FileKey2 aria-hidden />{" "}Review the team&apos;s settings
          </Button>
        ) : source ? (
          <Button onClick={() => void runInspect(source, "Settings file")} busy={working === "inspect"}>
            <FileKey2 aria-hidden /> Review this settings file
          </Button>
        ) : (
          <Button onClick={() => void pick()} busy={working === "upload" || working === "inspect"}>
            <FileKey2 aria-hidden />
            {working === "upload" ? "Uploading…" : working === "inspect" ? "Reading…" : "Choose a settings file…"}
          </Button>
        )}
        {error && (
          <Note
            tone="error"
            action={
              picked ? (
                <Button onClick={() => void runInspect(picked.source, picked.label)}>
                  Retry
                </Button>
              ) : undefined
            }
          >
            {error}
          </Note>
        )}
      </div>
    );
  }

  const header = (
    <div className="rounded-md bg-raise px-3 py-2.5">
      <p className="text-xs font-medium text-ink [overflow-wrap:anywhere]">
        {inspect.label || picked?.label || "Settings file"}
      </p>
      <p className="mt-0.5 text-[11px] leading-4 text-ink2">
        Made {formatDateTime(inspect.createdAt)} · RanknestAI {inspect.appVersion}
        {inspect.encrypted ? " · Passphrase protected" : ""}
      </p>
      <ul className="mt-2 space-y-1">
        {inspect.summary.map((s) => (
          <li key={s.id} className="flex flex-wrap items-baseline gap-x-2 text-[11px] leading-4">
            <span className="inline-flex items-center gap-1 text-ink">
              {s.secret && <Lock className="size-3 text-ink2" aria-label="Encrypted" />}
              {s.label}
            </span>
            <span className="text-ink2">
              {s.items} {s.items === 1 ? "item" : "items"}
              {s.detail ? ` · ${s.detail}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );

  if (!preview) {
    return (
      <div className="space-y-4">
        {header}
        {inspect.encrypted && (
          <div className="max-w-md">
            <PassphraseField
              value={passphrase}
              onChange={(v) => {
                setPassphrase(v);
                setPassError(null);
              }}
              mode="unlock"
              label="Passphrase for this file"
            />
            {passError && (
              <p role="alert" className="mt-1.5 text-xs text-ink">
                <StatusMark tone="bad" wrap>
                  {passError}
                </StatusMark>
              </p>
            )}
          </div>
        )}
        {error && <Note tone="error">{error}</Note>}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            onClick={() => void runPreview()}
            busy={working === "preview"}
            disabled={inspect.encrypted && !passphrase}
          >
            See what would change
          </Button>
          <Button variant="quiet" onClick={reset} disabled={working !== null}>
            {source ? "Cancel" : "Choose another file"}
          </Button>
        </div>
      </div>
    );
  }

  const plan = preview.sections.map((s) => ({ ...s, mode: choices[s.id] ?? s.defaultMode }));
  const total = plan.reduce((n, s) => n + changeCount(s.items, s.mode), 0);
  const replacing = plan.some((s) => s.mode === "replace" && changeCount(s.items, "replace") > 0);

  return (
    <div className="space-y-4">
      {header}
      <p className="text-xs leading-[18px] text-ink2">
        {/* The {" "} is needed: the compiler drops that space when the text wraps and has an entity in it. */}
        <b className="font-semibold text-ink">Merge</b> fills only what is empty on this computer.{" "}
        <b className="font-semibold text-ink">Replace</b>{" "}
        overwrites what the file has. Neither removes anything the file doesn&apos;t mention.
      </p>
      <ul className="space-y-2.5">
        {plan.map((s) => {
          const open = expanded[s.id] ?? s.items.length <= 6;
          const shown = open ? s.items : s.items.slice(0, 6);
          const n = changeCount(s.items, s.mode);
          return (
            <li key={s.id} className="rounded-md bg-raise px-3 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-ink">{s.label}</p>
                  <p className="text-[11px] leading-4 text-ink2">
                    {s.mode === "skip" ? "Left as it is" : n === 0 ? "Nothing would change" : `${n} would change`}
                  </p>
                </div>
                <Segmented
                  label={`${s.label}: how to import`}
                  value={s.mode}
                  options={MODE_OPTIONS}
                  onChange={(v) => setChoices((c) => ({ ...c, [s.id]: v }))}
                  disabled={working === "apply"}
                />
              </div>
              {s.items.length > 0 && (
                <ul className="mt-2 divide-y divide-line text-xs">
                  {shown.map((item) => (
                    <li key={item.key} className="flex items-center justify-between gap-3 py-1.5">
                      <span className="min-w-0 truncate text-ink" title={item.label}>
                        {item.label}
                      </span>
                      {/* A difference gets a mark as well: Replace would overwrite it. */}
                      <span className="shrink-0 text-[11px] text-ink2">
                        {item.current === "different" ? (
                          <StatusMark tone="mid">{item.mergeChanges ? "Partly set here" : CURRENT_LABEL.different}</StatusMark>
                        ) : (
                          CURRENT_LABEL[item.current]
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {s.items.length > 6 && (
                <Button
                  variant="quiet"
                  size="sm"
                  className="-ml-2.5 mt-1"
                  aria-expanded={open}
                  onClick={() => setExpanded((e) => ({ ...e, [s.id]: !open }))}
                >
                  {open ? "Show fewer" : `Show all ${s.items.length}`}
                </Button>
              )}
            </li>
          );
        })}
      </ul>

      {error && <Note tone="error">{error}</Note>}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => setConfirming(true)} disabled={total === 0 || working !== null}>
          Import…
        </Button>
        <Button variant="quiet" onClick={reset} disabled={working !== null}>
          Cancel
        </Button>
        {total === 0 && (
          <span className="text-[11px] text-ink2">Nothing to change with these choices.</span>
        )}
      </div>

      {confirming && (
        <ConfirmDialog
          title="Import these settings?"
          tone={replacing ? "danger" : "primary"}
          confirmLabel="Import"
          busy={working === "apply"}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void runApply()}
          detail={
            <>
              <ul className="list-disc space-y-0.5 pl-4">
                {plan
                  .filter((s) => s.mode !== "skip" && changeCount(s.items, s.mode) > 0)
                  .map((s) => (
                    <li key={s.id}>
                      {s.label}: {s.mode === "merge" ? "fill" : "replace"} {changeCount(s.items, s.mode)} of {s.items.length}
                    </li>
                  ))}
              </ul>
              {replacing && (
                <p className="mt-2">
                  Values being replaced are overwritten on this computer. This can&apos;t be undone. Export your current
                  settings first if you may want them back.
                </p>
              )}
            </>
          }
        />
      )}
    </div>
  );
}
