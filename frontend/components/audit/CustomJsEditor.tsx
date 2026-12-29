"use client";

import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import {
  SNIPPET_LIMITS,
  SNIPPET_SCRIPT_ALLOWLIST,
  type AuditConfig,
  type CustomJsSnippet,
} from "@/lib/audit/config";
import { columnsWarning, lintSnippet, parseColumns } from "@/lib/audit/snippet-lint";
import { SnippetGenerator, SnippetLintNote } from "./SnippetGenerator";
import { Switch } from "./Switch";

/**
 * Custom JavaScript snippets, run on every rendered page.
 *
 * The contract is four methods (`data`, `error`, `wait`, `loadScript`) and a mandatory
 * return. Screaming Frog also ships saveText()/saveUrls(), which write to the user's
 * disk — we deliberately don't, so a snippet has no filesystem primitive at all.
 */

/** Ready-made snippets, because a blank editor is where this feature usually dies. */
const LIBRARY: { name: string; code: string; hint: string }[] = [
  {
    name: "Word count (rendered)",
    hint: "Counts words in the DOM after JavaScript, not in the raw HTML.",
    code: "return seofy.data(document.body.innerText.trim().split(/\\s+/).length);",
  },
  {
    name: "Price on page",
    hint: "Pulls a price out of a selector — swap the selector for your markup.",
    code: "const el = document.querySelector('[itemprop=\"price\"], .price');\nreturn el ? seofy.data(el.textContent.trim()) : seofy.error('no price element');",
  },
  {
    name: "Image / link counts",
    hint: "Returns two columns from one snippet — an array spreads across columns.",
    code: "return seofy.data([\n  document.querySelectorAll('img').length,\n  document.querySelectorAll('a').length,\n]);",
  },
  {
    name: "JSON-LD block count",
    hint: "How many structured-data blocks survive rendering.",
    code: "const n = document.querySelectorAll('script[type=\"application/ld+json\"]').length;\nreturn n ? seofy.data(n) : seofy.error('no JSON-LD');",
  },
  {
    name: "Consent banner present",
    hint: "Detects a cookie wall that may be hiding content from crawlers.",
    code: "const hit = [...document.querySelectorAll('div,section,aside')].some(\n  (el) => /cookie|consent|gdpr/i.test(el.className || '')\n);\nreturn seofy.data(hit ? 'yes' : 'no');",
  },
  {
    name: "Largest visible heading",
    hint: "The first H1 as actually rendered.",
    code: "const h = document.querySelector('h1');\nreturn h ? seofy.data(h.innerText.trim()) : seofy.error('no h1');",
  },
];

export function CustomJsEditor({
  config,
  onChange,
}: {
  config: AuditConfig;
  onChange: (next: (prev: AuditConfig) => Partial<AuditConfig>) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const snippets = config.crawl.snippets;

  const setSnippets = (next: (prev: CustomJsSnippet[]) => CustomJsSnippet[]) =>
    onChange((prev) => ({ crawl: { ...prev.crawl, snippets: next(prev.crawl.snippets) } }));

  const add = (preset?: { name: string; code: string; columns?: string[] }) => {
    if (snippets.length >= SNIPPET_LIMITS.maxSnippets) return;
    const id = `snip_${Math.random().toString(36).slice(2, 9)}`;
    setSnippets((prev) => [
      ...prev,
      {
        id,
        name: preset?.name ?? `Snippet ${prev.length + 1}`,
        code: preset?.code ?? "return seofy.data(document.title);",
        enabled: true,
        ...(preset?.columns?.length ? { columns: preset.columns } : {}),
      },
    ]);
    setOpenId(id);
  };

  // The generator's checks, on hand-written code too. Not a gate here (the user may be halfway
  // through typing), but a syntax error used to blank every snippet's results with no word why.
  const lints = useMemo(() => new Map(snippets.map((s) => [s.id, lintSnippet(s.code)])), [snippets]);

  const update = (id: string, patch: Partial<CustomJsSnippet>) =>
    setSnippets((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));

  const remove = (id: string) => setSnippets((prev) => prev.filter((s) => s.id !== id));

  return (
    <div className="flex flex-col gap-3">
      {!config.crawl.renderJs && (
        <div className="rounded-md bg-raise px-2.5 py-2 text-[11px] leading-4 text-ink">
          <StatusMark tone="mid" wrap>
            Custom JavaScript needs a real browser. Turn on <strong className="font-semibold">Render JavaScript</strong>{" "}above
            or these snippets will not run.
          </StatusMark>
        </div>
      )}

      <SnippetGenerator
        existingNames={snippets.map((s) => s.name)}
        full={snippets.length >= SNIPPET_LIMITS.maxSnippets}
        onAdd={add}
      />

      {snippets.map((snippet) => {
        const open = openId === snippet.id;
        const broken = !!lints.get(snippet.id)?.errors.length;
        return (
          <div key={snippet.id} className="flex flex-col gap-2 rounded-md border border-line bg-sunk p-2">
            <div className="flex items-center gap-2">
              <Switch checked={snippet.enabled} onChange={(enabled) => update(snippet.id, { enabled })} label={`Enable ${snippet.name}`} />
              <input
                type="text"
                value={snippet.name}
                onChange={(e) => update(snippet.id, { name: e.target.value })}
                aria-label="Snippet name"
                className="rn-in min-w-0 flex-1 bg-panel"
              />
              <button
                type="button"
                onClick={() => remove(snippet.id)}
                title="Delete snippet"
                aria-label={`Delete ${snippet.name}`}
                className="rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon"
              >
                <Trash2 aria-hidden />
              </button>
            </div>
            <div className="flex items-center justify-between gap-2">
              <button type="button" onClick={() => setOpenId(open ? null : snippet.id)} aria-expanded={open} className="rn-btn rn-btn-quiet rn-btn-sm -ml-1 px-2">
                {open ? "Hide" : "Edit"}
              </button>
              {broken && (
                <StatusMark tone="bad" className="text-[11px]">
                  <span title="This snippet has a problem. Open it to see what.">Has a problem</span>
                </StatusMark>
              )}
            </div>
            {open && (
              <div className="flex flex-col gap-2 border-t border-line pt-2">
                <textarea
                  value={snippet.code}
                  // Not cut at the limit: a silently shortened paste becomes a syntax error. The
                  // check below says it's too long instead.
                  onChange={(e) => update(snippet.id, { code: e.target.value })}
                  rows={7}
                  spellCheck={false}
                  aria-label={`Code of ${snippet.name}`}
                  placeholder="return seofy.data(document.title);"
                  className="rn-in bg-panel font-mono text-[11px] leading-[18px]"
                />
                {lints.get(snippet.id) && (
                  <SnippetLintNote
                    lint={lints.get(snippet.id)!}
                    extra={columnsWarning(snippet.columns ?? [], snippet.code)}
                  />
                )}
                <ColumnsField
                  columns={snippet.columns}
                  onChange={(columns) => update(snippet.id, { columns: columns.length ? columns : undefined })}
                />
                <p className="text-[11px] leading-4 text-ink2 [overflow-wrap:anywhere]">
                  Runs in the page after it settles. You must <strong className="font-semibold">return</strong>{" "}
                  <code className={CODE}>seofy.data(v)</code> — an array becomes multiple columns — or{" "}
                  <code className={CODE}>seofy.error(msg)</code>. Also available: <code className={CODE}>seofy.wait(ms)</code> and{" "}
                  <code className={CODE}>seofy.loadScript(url)</code> (https, only {SNIPPET_SCRIPT_ALLOWLIST.join(", ")}). A
                  snippet still running after {SNIPPET_LIMITS.timeoutMs / 1000} seconds is skipped.
                </p>
              </div>
            )}
          </div>
        );
      })}

      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={() => add()} disabled={snippets.length >= SNIPPET_LIMITS.maxSnippets} className="rn-btn rn-btn-sm">
          <Plus aria-hidden /> Blank
        </button>
        <span className="text-[11px] text-ink2">
          {snippets.length}/{SNIPPET_LIMITS.maxSnippets}
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <h3 className="text-[11px] text-ink2">Library</h3>
        <div className="flex flex-wrap gap-1">
          {LIBRARY.map((preset) => (
            <button
              key={preset.name}
              type="button"
              onClick={() => add(preset)}
              title={preset.hint}
              disabled={snippets.length >= SNIPPET_LIMITS.maxSnippets}
              className="rn-chip px-2"
            >
              {preset.name}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Code inside a sentence. */
const CODE = "rounded-sm bg-raise px-0.5 font-mono text-ink";

/**
 * Column titles for a snippet that returns a list. Kept as typed while editing (a parsed list
 * would swallow the comma before the next title) and tidied on blur.
 */
function ColumnsField({
  columns,
  onChange,
}: {
  columns: string[] | undefined;
  onChange: (columns: string[]) => void;
}) {
  const [text, setText] = useState(() => (columns ?? []).join(", "));
  return (
    <label className="rn-label">
      Column titles (optional, comma-separated)
      <input
        type="text"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange(parseColumns(e.target.value));
        }}
        onBlur={() => setText(parseColumns(text).join(", "))}
        placeholder="e.g. Images, Links"
        className="rn-in bg-panel"
      />
    </label>
  );
}
