"use client";

import { useState } from "react";
import { Ban, Loader2, Plus, X } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import type { BrandBrain, BrandUpdate, LintResult } from "@/lib/brand/types";
import { askBrand, explain, postJson } from "./api";
import { Panel } from "./Panel";
import { cleanPropertyName, markWords } from "./util";

/**
 * Blocked words tab: the active blocklist (extracted robotic/AI-tell words plus the
 * user's own), and a scratchpad that lints arbitrary copy against it.
 *
 * The active list is `bannedWords + customWords`, minus anything in `allowedWords`,
 * de-duplicated case-insensitively — which is why "allowing" an extracted word just
 * adds it to allowedWords rather than removing it from bannedWords: the next build
 * would bring it straight back.
 */

/** bannedWords + customWords − allowedWords, first spelling wins. */
function activeWords(brain: BrandBrain): string[] {
  const allowed = new Set(brain.allowedWords.map((w) => w.toLowerCase()));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...brain.bannedWords, ...brain.customWords]) {
    const key = raw.toLowerCase().trim();
    if (!key || allowed.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(raw.trim());
  }
  return out;
}

export function WordsTab({
  brain,
  property,
  patch,
}: {
  brain: BrandBrain;
  property: string;
  /** Returns why it wasn't saved, or null when it was. */
  patch: (update: BrandUpdate) => Promise<string | null>;
}) {
  const [input, setInput] = useState("");
  const [text, setText] = useState("");
  /** What was found, and the text it was found in: the box may have been edited since. */
  const [result, setResult] = useState<(LintResult & { text: string }) | null>(null);
  const [scanning, setScanning] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  const words = activeWords(brain);
  const custom = new Set(brain.customWords.map((w) => w.toLowerCase()));

  const change = async (update: BrandUpdate) => {
    setSaveError(null);
    const error = await patch(update);
    setSaveError(error);
    return !error;
  };

  const add = () => {
    const next = input
      .split(/[\n,]+/)
      .map((w) => w.trim())
      .filter(Boolean);
    if (!next.length) return;
    void change({ customWords: Array.from(new Set([...brain.customWords, ...next])) }).then((ok) => {
      // Only once they're saved, and not if more has been typed since.
      if (ok) setInput((now) => (now === input ? "" : now));
    });
  };

  const remove = (word: string) => {
    const key = word.toLowerCase();
    if (custom.has(key)) {
      void change({ customWords: brain.customWords.filter((w) => w.toLowerCase() !== key) });
    } else {
      void change({ allowedWords: Array.from(new Set([...brain.allowedWords, word])) });
    }
  };

  const scan = async () => {
    if (!text.trim()) return;
    setScanning(true);
    setScanError(null);
    const { data, problem } = await askBrand<LintResult>(property, "/api/brand/lint", postJson({ text, property }));
    setScanning(false);
    if (data) return setResult({ ...data, text });
    // An older result isn't about this text.
    setResult(null);
    setScanError(explain(problem, cleanPropertyName(property), "checked"));
  };

  const groups = [
    { name: "Added by you", words: words.filter((w) => custom.has(w.toLowerCase())) },
    { name: "Robotic words and phrases", words: words.filter((w) => !custom.has(w.toLowerCase())) },
  ].filter((g) => g.words.length);

  return (
    <div className="flex h-full min-h-[420px] flex-wrap gap-3">
      <Panel
        title="Blocked words & phrases"
        aside={<span className="text-ink2 tabular-nums">{words.length} active</span>}
        className="h-full min-h-[300px] flex-1 basis-[320px]"
        bodyClass="flex flex-col gap-3 p-4"
      >
        <p className="text-ink2">AI tools avoid these; the linter flags them. Click ✕ to allow one, or add your own.</p>

        <div className="flex items-start gap-2">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              // Enter adds, as before. Shift+Enter starts a new line.
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                add();
              }
            }}
            aria-label="Add words"
            placeholder="Add words (comma or newline separated)…"
            className="rn-in min-w-0 flex-1 resize-y"
          />
          <button type="button" onClick={add} disabled={!input.trim()} className="rn-btn rn-btn-pri">
            <Plus aria-hidden /> Add
          </button>
        </div>
        {saveError && (
          <p role="alert">
            <StatusMark tone="bad" wrap>
              {saveError}
            </StatusMark>
          </p>
        )}

        <div
          tabIndex={0}
          role="region"
          aria-label="Blocked words"
          className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto rounded-sm focus-visible:outline-2 focus-visible:outline-acc"
        >
          {groups.map((g) => (
            <div key={g.name}>
              <div className="sticky top-0 z-[1] flex items-center justify-between gap-2 bg-panel py-1">
                <h3 className="font-medium text-ink">{g.name}</h3>
                <span className="text-[11px] text-ink2 tabular-nums">{g.words.length}</span>
              </div>
              <ul className="mt-1 flex flex-wrap gap-1.5">
                {g.words.map((word) => {
                  const isCustom = custom.has(word.toLowerCase());
                  const label = isCustom ? `Remove “${word}”` : `Allow “${word}”`;
                  return (
                    <li
                      key={word}
                      className={`inline-flex min-h-7 items-center gap-0.5 rounded-md border py-px pr-0.5 pl-2.5 text-ink ${isCustom ? "border-acc bg-tint" : "border-line2 bg-raise"}`}
                    >
                      <span className="[overflow-wrap:anywhere]">{word}</span>
                      <button
                        type="button"
                        onClick={() => remove(word)}
                        aria-label={label}
                        title={label}
                        className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-ink2 hover:bg-line hover:text-ink focus-visible:outline-2 focus-visible:outline-acc"
                      >
                        <X aria-hidden className="size-3" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="Test your copy" className="h-full min-h-[300px] flex-1 basis-[320px]" bodyClass="flex flex-col gap-3 overflow-y-auto p-4">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={6}
          aria-label="Copy to test"
          placeholder="Paste any copy to scan for robotic / AI-tell words against this brand's list…"
          className="rn-in shrink-0 resize-y"
        />
        <button type="button" onClick={() => void scan()} disabled={scanning || !text.trim()} aria-busy={scanning || undefined} className="rn-btn rn-btn-pri self-start">
          {scanning ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Ban aria-hidden />} Scan
        </button>
        {scanError && (
          <p role="alert">
            <StatusMark tone="bad" wrap>
              {scanError}
            </StatusMark>
          </p>
        )}

        {result && (
          <>
            <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <StatusMark tone={result.total === 0 ? "ok" : "bad"} className="font-semibold text-ink">
                {result.total} flagged
              </StatusMark>
              <span className="text-ink2 tabular-nums">
                {result.wordCount} words · {result.density}/1k density
              </span>
            </div>
            {result.matches.length === 0 ? (
              <p className="text-ink">Clean — no robotic words found.</p>
            ) : (
              <>
                <p className="rounded-md bg-raise px-3.5 py-3 text-[13px] leading-6 whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
                  {markWords(
                    result.text,
                    result.matches.filter((m) => m.category !== "Structural tell").map((m) => m.word),
                  ).map((part, i) =>
                    part.hit ? (
                      <mark key={i} className="rounded-[3px] bg-tint py-0.5 font-semibold text-ink underline decoration-bad decoration-2 underline-offset-4">
                        {part.text}
                      </mark>
                    ) : (
                      part.text
                    ),
                  )}
                </p>
                <ul className="rounded-md border border-line">
                  {result.matches.map((m) => (
                    <li key={`${m.category} ${m.word}`} className="flex items-center justify-between gap-3 border-t border-line px-3 py-[7px] first:border-t-0">
                      <span className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{m.word}</span>
                      <span className="flex shrink-0 items-center gap-3">
                        <span className="text-[11px] text-ink2">{m.category === "custom" ? "Custom" : m.category}</span>
                        <span className="w-7 text-right font-semibold text-ink tabular-nums">×{m.count}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </Panel>
    </div>
  );
}
