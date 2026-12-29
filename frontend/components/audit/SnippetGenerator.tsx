"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { WandSparkles } from "lucide-react";
import { ProgressBar } from "@/components/settings/ui";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { plansApi, type AiEnvState } from "@/components/settings/api";
import {
  isKeySource,
  isPlanSource,
  KEY_ENV,
  normaliseSource,
  planBlockedMessage,
  SOURCE_LABELS,
} from "@/components/settings/plans/logic";
import { refreshPlans, refreshPlansIfStale, usePlansState } from "@/components/settings/plans/store";
import { SNIPPET_LIMITS } from "@/lib/audit/config";
import {
  columnsWarning,
  lintSnippet,
  parseColumns,
  SNIPPET_NAME_MAX,
  SNIPPET_PROMPT_MAX,
  SNIPPET_PROMPT_MIN,
  uniqueSnippetName,
  type SnippetIssue,
  type SnippetLint,
} from "@/lib/audit/snippet-lint";

/**
 * "Write with AI" in Audit settings → Custom JavaScript: the user says what to extract or check
 * on every page, the AI writes a snippet in this app's contract, the user reviews and edits it,
 * then adds it. Nothing is added, or spent, without a click: the examples only fill the box,
 * because a generation runs on the user's own key or plan.
 *
 * The server checks the AI's code and asks for one repair (lib/audit/snippet-ai); the preview runs
 * the same checks live on every edit, and Add stays off while any check fails, since one broken
 * snippet used to blank every snippet's results.
 */

/** Requests that work from one rendered page. Clicking one fills the box; it never generates. */
const SAMPLES: { label: string; prompt: string }[] = [
  {
    label: "GA4 / GTM tags",
    prompt:
      "Which Google tags are installed? Return the GA4 measurement IDs (G-…) and GTM container IDs (GTM-…) found on the page, or 'none'.",
  },
  {
    label: "Author byline",
    prompt:
      "Find the author's name from JSON-LD author, meta name=\"author\", a rel=\"author\" link or a visible byline. Error if there is none.",
  },
  {
    label: "FAQ count",
    prompt:
      "Count FAQ questions: questions in FAQPage schema, and visible FAQ items (details/summary or an FAQ section). Return both counts.",
  },
  {
    label: "hreflang check",
    prompt: "Count hreflang alternate links and say yes/no whether an x-default is present.",
  },
  {
    label: "Images without alt",
    prompt:
      "Count images with a missing or empty alt attribute (ignore 1x1 tracking pixels) and list the first 3 image URLs.",
  },
  {
    label: "Main content words",
    prompt:
      "Word count of the main article content only: use main, article or [role=main], excluding nav, header, footer, aside and cookie banners.",
  },
  {
    label: "Last updated date",
    prompt:
      "Find the last updated date from JSON-LD dateModified, the article:modified_time meta, or a visible 'Updated' / 'Last updated' line. Return it as YYYY-MM-DD.",
  },
  {
    label: "CTA above the fold",
    prompt:
      "Is a 'Book a demo', 'Get started' or 'Free trial' button or link visible above the fold? Return yes/no and the button text.",
  },
  {
    label: "Nofollow external links",
    prompt: "Count external links (to other domains), and how many of them have rel nofollow, sponsored or ugc.",
  },
  {
    label: "Schema @types",
    prompt: "List every schema.org @type in the page's JSON-LD, including inside @graph, de-duplicated.",
  },
  {
    label: "Breadcrumb trail",
    prompt: "Return the breadcrumb trail text from BreadcrumbList schema or a breadcrumb nav, joined with ' > '.",
  },
  {
    label: "Product price & stock",
    prompt: "From Product schema or itemprop markup, return the price, currency and availability.",
  },
];

/** How many examples show before "More examples". */
const SAMPLES_SHOWN = 4;

const NO_AI =
  "No AI source is set up. Add an OpenRouter or OpenAI key, or use your ChatGPT or Claude plan, in";

/** What POST /api/audit/snippets/generate answers (lib/audit/snippet-ai). */
interface GenerateReply {
  snippet?: { name: string; columns: string[]; about: string; code: string };
  repaired?: boolean;
  error?: string;
  message?: string;
  issues?: string[];
  code?: string;
  source?: string;
  resetsAt?: string;
}

interface Failure {
  message: string;
  /** The checks the AI's code still failed, for invalid_output. */
  issues?: string[];
  /** The failing code, shown read-only: it can never be added. */
  code?: string;
  /** The fix lives in Settings → API keys & models. */
  settings?: boolean;
}

interface Draft {
  name: string;
  /** Comma-separated, as the user edits it. */
  columns: string;
  about: string;
  code: string;
}

/** A generation that came back without a snippet. */
type Miss = { kind: "error"; failure: Failure } | { kind: "unsupported"; reason: string };

type Phase =
  | { kind: "idle" }
  | { kind: "generating" }
  | Miss
  | {
      kind: "preview";
      draft: Draft;
      /**
       * "Write again" failed. The draft stays, edits and all, with the reason above it: a plan
       * limit or a lost AI source would otherwise take the only addable copy with it.
       */
      missed?: Miss;
    };

function failureOf(reply: GenerateReply): Failure {
  if (reply.error === "invalid_output") {
    return { message: "The AI's snippet didn't pass the checks:", issues: (reply.issues ?? []).slice(0, 3), code: reply.code };
  }
  let message = reply.message || (reply.error === "no_ai" ? `${NO_AI} Settings → API keys & models.` : "Something went wrong. Try again.");
  if (reply.error === "plan-limit" && reply.resetsAt) {
    const at = new Date(reply.resetsAt);
    if (!Number.isNaN(at.getTime())) {
      message += ` It resets ${at.toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}.`;
    }
  }
  return { message, settings: reply.error === "no_ai" || /Settings/.test(message) };
}

const LINK = "font-medium text-acc-ink underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
const BOX = "flex flex-col gap-1.5 rounded-md bg-raise px-2.5 py-2 text-[11px] leading-4 text-ink [overflow-wrap:anywhere]";

export function SnippetGenerator({
  existingNames,
  full,
  onAdd,
}: {
  /** Names already in the list, so the AI (and Add) pick a different column title. */
  existingNames: string[];
  /** 10 of 10 snippets: nothing more can be added. */
  full: boolean;
  onAdd: (snippet: { name: string; code: string; columns: string[] }) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [showAll, setShowAll] = useState(false);
  const [added, setAdded] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  // A preview being regenerated comes back if the user cancels the new attempt or it fails.
  const restoreRef = useRef<Extract<Phase, { kind: "preview" }> | null>(null);

  /* ── is an AI source ready? Settings is the source of truth; the server has the last word ── */
  const [env, setEnv] = useState<AiEnvState | null>(null);
  const plans = usePlansState();
  const source = env ? normaliseSource(env.provider) : null;
  const setupProblem: string | null =
    !env || !source
      ? null
      : isKeySource(source)
        ? env.present[KEY_ENV[source]] && env.model
          ? null
          : NO_AI
        : planBlockedMessage(source, plans.status);
  const blockedRef = useRef(setupProblem);
  useEffect(() => {
    blockedRef.current = setupProblem;
  }, [setupProblem]);

  useEffect(() => {
    let alive = true;
    const readEnv = () =>
      plansApi
        .env()
        .then((next) => {
          if (alive) setEnv(next);
        })
        .catch(() => {
          // Unknown is not "missing": leave Generate on and let the server say what's wrong.
        });
    void readEnv();
    refreshPlansIfStale();
    // Fixed in Settings in another window? Read again when this one comes back: at once while
    // blocked, else only when the plan status is old.
    const again = () => {
      if (document.visibilityState === "hidden") return;
      void readEnv();
      if (blockedRef.current) void refreshPlans();
      else refreshPlansIfStale();
    };
    window.addEventListener("focus", again);
    return () => {
      alive = false;
      window.removeEventListener("focus", again);
    };
  }, []);

  // Collapsing the section unmounts this: stop a run nobody will see, so it doesn't hold a plan slot.
  useEffect(() => () => abortRef.current?.abort(), []);

  const busy = phase.kind === "generating";
  const text = prompt.trim();
  const canGenerate = !busy && !full && !setupProblem && text.length >= SNIPPET_PROMPT_MIN;

  const generate = async () => {
    if (!canGenerate) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    // Without the last attempt's failure: a cancel brings back the draft, not an old message.
    restoreRef.current = phase.kind === "preview" ? { kind: "preview", draft: phase.draft } : null;
    setAdded(false);
    setPhase({ kind: "generating" });
    // Reached only by the attempt still running: an aborted one returns first, so it can't take
    // the draft a newer attempt saved.
    const miss = (m: Miss) => {
      const kept = restoreRef.current;
      restoreRef.current = null;
      setPhase(kept ? { ...kept, missed: m } : m);
    };
    try {
      const res = await fetch("/api/audit/snippets/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: text, existingNames }),
        signal: ctrl.signal,
      });
      const reply = (await res.json().catch(() => ({}))) as GenerateReply;
      if (ctrl.signal.aborted) return;
      if (res.ok && reply.snippet) {
        const s = reply.snippet;
        restoreRef.current = null;
        setPhase({ kind: "preview", draft: { name: s.name, columns: s.columns.join(", "), about: s.about, code: s.code } });
        requestAnimationFrame(() => nameRef.current?.focus());
      } else if (reply.error === "unsupported") {
        miss({ kind: "unsupported", reason: reply.message || "That can't be read from a single page." });
      } else {
        miss({ kind: "error", failure: failureOf(reply) });
      }
    } catch {
      if (ctrl.signal.aborted) return;
      miss({ kind: "error", failure: { message: "Couldn't reach RanknestAI's local server. Try again." } });
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
    }
  };

  const cancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setPhase(restoreRef.current ?? { kind: "idle" });
    restoreRef.current = null;
  };

  const fill = (sample: string) => {
    setPrompt(sample);
    setAdded(false);
    requestAnimationFrame(() => {
      const el = promptRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(sample.length, sample.length);
    });
  };

  const draft = phase.kind === "preview" ? phase.draft : null;
  // Editing the kept draft means the user has moved on from the failed "Write again".
  const edit = (patch: Partial<Draft>) =>
    setPhase((prev) => (prev.kind === "preview" ? { kind: "preview", draft: { ...prev.draft, ...patch } } : prev));
  // The failure to show: on its own, or over the draft a failed "Write again" left in place.
  const missed: Miss | null =
    phase.kind === "error" || phase.kind === "unsupported" ? phase : phase.kind === "preview" ? (phase.missed ?? null) : null;

  // The same checks as the server, live on every edit. Cheap: the code is compiled, never run.
  const draftCode = draft ? draft.code : null;
  const lint = useMemo(() => (draftCode === null ? null : lintSnippet(draftCode)), [draftCode]);
  const columnsNote = draft ? columnsWarning(parseColumns(draft.columns), draft.code) : null;
  const canAdd = !!draft && !!lint && !lint.errors.length && !full && !!draft.name.trim();

  const add = () => {
    if (!draft || !canAdd) return;
    onAdd({ name: uniqueSnippetName(draft.name, existingNames), code: draft.code, columns: parseColumns(draft.columns) });
    setPhase({ kind: "idle" });
    setPrompt("");
    setAdded(true);
  };

  const planSource = source && isPlanSource(source);

  return (
    <div className="flex flex-col gap-2">
      <label className="rn-label">
        <span className="flex items-center gap-1.5">
          <WandSparkles className="size-3" aria-hidden /> Write with AI
        </span>
        <textarea
          ref={promptRef}
          value={prompt}
          onChange={(e) => {
            setPrompt(e.target.value);
            setAdded(false);
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void generate();
            } else if (e.key === "Escape" && busy) {
              e.preventDefault();
              cancel();
            }
          }}
          readOnly={busy}
          rows={3}
          maxLength={SNIPPET_PROMPT_MAX}
          aria-label="Write with AI: describe what to extract or check on each page"
          placeholder="e.g. Count the FAQ questions on each page"
          className={`rn-in ${busy ? "opacity-60" : ""}`}
        />
      </label>

      <div className="flex flex-wrap gap-1">
        {SAMPLES.slice(0, showAll ? SAMPLES.length : SAMPLES_SHOWN).map((sample) => (
          <button key={sample.label} type="button" onClick={() => fill(sample.prompt)} disabled={busy} title={sample.prompt} className="rn-chip px-2">
            {sample.label}
          </button>
        ))}
        <button type="button" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll} className="rn-btn rn-btn-quiet rn-btn-sm px-2">
          {showAll ? "Fewer examples" : "More examples"}
        </button>
      </div>

      {setupProblem && (
        <div role="alert" className={BOX}>
          <StatusMark tone="mid" wrap>
            {setupProblem === NO_AI ? (
              <>
                {NO_AI}{" "}
                <Link href="/settings/keys" prefetch={false} className={LINK}>
                  Settings → API keys &amp; models
                </Link>
                .
              </>
            ) : (
              <>
                {setupProblem}{" "}
                <Link href="/settings/keys" prefetch={false} className={LINK}>
                  Open Settings
                </Link>
              </>
            )}
          </StatusMark>
        </div>
      )}

      {busy ? (
        <div className="flex items-center gap-2">
          <span role="status" className="text-ink">
            Writing…
          </span>
          <span className="min-w-0 flex-1">
            <ProgressBar pct={null} label="Writing the snippet" />
          </span>
          <button type="button" onClick={cancel} className="rn-btn rn-btn-sm">
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => void generate()} disabled={!canGenerate} className="rn-btn self-start">
          <WandSparkles aria-hidden /> {phase.kind === "preview" ? "Write again" : "Generate"}
        </button>
      )}
      <p className="text-[11px] leading-4 text-ink2">
        {full
          ? `${SNIPPET_LIMITS.maxSnippets} of ${SNIPPET_LIMITS.maxSnippets} snippets. Delete one to add another.`
          : busy && planSource
            ? "Plans can take 20 seconds or more."
            : source && !setupProblem
              ? `Uses your AI from Settings (${SOURCE_LABELS[source].short}). Nothing is added until you click Add.`
              : "Nothing is added until you click Add."}
      </p>

      {missed?.kind === "error" && (
        <div role="alert" className={BOX}>
          <StatusMark tone="bad" wrap>
            <SiteText untrusted>{missed.failure.message}</SiteText>
          </StatusMark>
          {!!missed.failure.issues?.length && (
            <ul className="list-disc space-y-0.5 pl-4">
              {missed.failure.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
          {missed.failure.code && (
            <details>
              <summary className="cursor-pointer font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">Show what it wrote</summary>
              <pre className="mt-1 max-h-40 overflow-auto rounded-sm bg-panel p-1.5 font-mono text-[11px] whitespace-pre-wrap text-ink">{missed.failure.code}</pre>
            </details>
          )}
          {draft && <p>Your snippet below is unchanged.</p>}
          <p className="flex flex-wrap items-center gap-x-2">
            <button type="button" onClick={() => void generate()} disabled={!canGenerate} className={`cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${LINK}`}>
              Try again
            </button>
            {missed.failure.issues && <span>or describe it differently.</span>}
            {missed.failure.settings && (
              <Link href="/settings/keys" prefetch={false} className={LINK}>
                Open Settings
              </Link>
            )}
          </p>
        </div>
      )}

      {missed?.kind === "unsupported" && (
        <p role="status" className={BOX}>
          <span>
            A snippet can&apos;t do that: <SiteText untrusted>{missed.reason}</SiteText>
            {draft && " Your snippet below is unchanged."}
          </span>
        </p>
      )}

      {added && (
        <p aria-live="polite" className="text-[11px] leading-4 text-acc-ink">
          Added and switched on. Run the audit again to see its results.
        </p>
      )}

      {draft && lint && (
        <div className="flex flex-col gap-2 rounded-md border border-line bg-sunk p-2">
          <label className="rn-label">
            Name (column title)
            <input
              ref={nameRef}
              type="text"
              value={draft.name}
              onChange={(e) => edit({ name: e.target.value })}
              maxLength={SNIPPET_NAME_MAX}
              className="rn-in bg-panel"
            />
          </label>
          <label className="rn-label">
            Columns
            <input
              type="text"
              value={draft.columns}
              onChange={(e) => edit({ columns: e.target.value })}
              placeholder="One title per returned value, comma-separated"
              className="rn-in bg-panel"
            />
          </label>
          {draft.about && (
            <p className="text-[11px] leading-4 text-ink2">
              <SiteText untrusted>{draft.about}</SiteText>
            </p>
          )}
          <textarea
            value={draft.code}
            onChange={(e) => edit({ code: e.target.value })}
            rows={8}
            spellCheck={false}
            aria-label="Snippet code"
            className="rn-in bg-panel font-mono text-[11px] leading-[18px]"
          />
          <SnippetLintNote lint={lint} extra={columnsNote} />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={add} disabled={!canAdd} className="rn-btn rn-btn-pri">
              Add snippet
            </button>
            <button type="button" onClick={() => setPhase({ kind: "idle" })} className="rn-btn rn-btn-quiet">
              Discard
            </button>
          </div>
          {!!lint.errors.length && (
            <p className="text-[11px] leading-4 text-ink2">Fix the problems above to add it.</p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * What the checks found, under a code box: problems first, then notes. Shared with the hand-written
 * snippets in CustomJsEditor, where nothing here blocks saving.
 */
export function SnippetLintNote({ lint, extra }: { lint: SnippetLint; extra?: SnippetIssue | null }) {
  const warnings = extra ? [...lint.warnings, extra] : lint.warnings;
  if (!lint.errors.length && !warnings.length) return null;
  return (
    <ul className="flex flex-col gap-1 text-[11px] leading-4 text-ink">
      {lint.errors.map((issue) => (
        <li key={issue.code}>
          <StatusMark tone="bad" wrap>
            <span className="font-medium">Problem:</span> {issue.message}
          </StatusMark>
        </li>
      ))}
      {warnings.map((issue) => (
        <li key={issue.code}>
          <StatusMark tone="mid" wrap>
            <span className="font-medium">Note:</span> {issue.message}
          </StatusMark>
        </li>
      ))}
    </ul>
  );
}
