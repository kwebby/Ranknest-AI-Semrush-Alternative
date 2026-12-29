"use client";

/**
 * Everything that shapes what the generator writes and draws.
 *
 * A left rail with one group visible at a time, rather than stacked cards: once a settings
 * screen has more than a couple of groups, a wall of panels means scanning everything to find
 * one control, and scroll position is not state — edit one field, reload, and you are back at
 * the top of a page you have to re-read.
 *
 * Save lives in the page header and always writes the whole object. A settings screen where
 * some changes persist and others do not is worse than one that always saves everything.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check, Database, ImageIcon, Plus, RotateCcw, Terminal, Type, UserX, type LucideIcon,
} from "lucide-react";
import { PageTools } from "@/components/v2/PageTools";
import { StatusMark } from "@/components/v2/StatusMark";
import {
  DEFAULT_AVOID_WORDS,
  DEFAULT_SETTINGS,
  PROMPT_TAGS,
  rulesToPrompt,
  type XSettings,
} from "@/lib/x/types";
import { useXData } from "@/lib/x/useXData";
import { RemoveFromX } from "./RemoveFromX";
import { send } from "./send";
import { Button, Card, CardHead, Field, FOCUS, inputClass, Notice, RemovableTag, Spinner, Switch } from "./ui";
import { useChoice } from "./useChoice";
import { useXProfile } from "./useXProfile";
import { XShell, XWaiting } from "./XShell";

interface ModelOption { id: string; name: string; provider: "openai" | "openrouter" }

type SectionKey = "voice" | "sources" | "images" | "prompt" | "remove";

/** Rail labels say what a user wants to change, never what the code calls it. */
const SECTIONS: { key: SectionKey; label: string; hint: string; icon: LucideIcon }[] = [
  { key: "voice", label: "Writing rules", hint: "Tone, emoji, hashtags, words to avoid", icon: Type },
  { key: "sources", label: "What it reads", hint: "Topics, niche notes, web search", icon: Database },
  { key: "images", label: "Images", hint: "Master prompt, aspect, model", icon: ImageIcon },
  { key: "prompt", label: "System prompt", hint: "The template and its tags", icon: Terminal },
  { key: "remove", label: "Remove a post or person", hint: "Take someone's posts out of this copy", icon: UserX },
];

const SECTION_KEYS = SECTIONS.map((x) => x.key);

/** Drawn at the size X gives each one in the feed, so the choice is the one you can see. */
const ASPECTS: { value: XSettings["imageAspect"]; label: string; width: number; height: number }[] = [
  { value: "4:5", label: "4:5 · tallest", width: 408, height: 510 },
  { value: "1:1", label: "1:1", width: 510, height: 510 },
  { value: "16:9", label: "16:9", width: 516, height: 290 },
];

const INTERVALS = [
  { label: "Every 15 minutes", value: 15 },
  { label: "Hourly", value: 60 },
  { label: "Every 6 hours", value: 360 },
  { label: "Daily", value: 1440 },
  { label: "Weekly", value: 10080 },
];

export function SettingsPage({ handle }: { handle: string }) {
  const { profile, owner, property, loading, reload } = useXProfile(handle);
  const [s, setS] = useState<XSettings>(DEFAULT_SETTINGS);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [section, setSection] = useChoice<SectionKey>("section", SECTION_KEYS, "voice");
  const [word, setWord] = useState("");
  const [topic, setTopic] = useState("");
  const x = useXData();
  /** Typed here, because nothing can read it from X. Null until it's changed. */
  const [followers, setFollowers] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  /** Why the last save didn't work. */
  const [problem, setProblem] = useState<string | null>(null);
  /** Which profile's settings are here, how many changes have been made to them, and how many of those are saved. */
  const here = useRef({ property: "", changes: 0, saved: 0 });

  useEffect(() => {
    if (!profile) return;
    // Reading the profile again never replaces changes that aren't saved yet.
    if (here.current.property === profile.property && here.current.changes !== here.current.saved) return;
    if (here.current.property !== profile.property) setProblem(null);
    here.current = { property: profile.property, changes: 0, saved: 0 };
    setFollowers(null);
    setS({
      ...DEFAULT_SETTINGS,
      ...profile.settings,
      rules: { ...DEFAULT_SETTINGS.rules, ...(profile.settings?.rules ?? {}) },
      indexing: { ...DEFAULT_SETTINGS.indexing, ...(profile.settings?.indexing ?? {}) },
    });
    setDirty(false);
  }, [profile]);

  useEffect(() => {
    void fetch("/api/image-models", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) =>
        setModels(
          (j?.groups ?? []).flatMap((g: { provider: "openai" | "openrouter"; models: { id: string; name: string }[] }) =>
            (g.models ?? []).map((m) => ({ ...m, provider: g.provider })),
          ),
        ),
      )
      .catch(() => setModels([]));
  }, []);

  const patch = useCallback((fn: (x: XSettings) => XSettings) => {
    here.current.changes += 1;
    setS(fn);
    setDirty(true);
  }, []);

  const save = useCallback(async () => {
    setBusy(true);
    setProblem(null);
    const sent = here.current;
    const { changes } = sent;
    const count = followers === null ? null : Number(followers.replace(/[,\s]/g, "") || 0);
    if (count !== null && !Number.isSafeInteger(count)) {
      setProblem("Your settings aren't saved. Followers has to be a whole number, such as 1200.");
      setBusy(false);
      return;
    }
    let r = await send("POST", "/api/x/profiles", { property, settings: s });
    if (r.ok && count !== null) r = await send("POST", "/api/x/accounts", { property, handle: owner?.handle ?? profile?.handle ?? handle, role: "owner", followers: count });
    // Another profile's settings may be on screen by now.
    if (here.current === sent) {
      if (r.ok) {
        sent.saved = changes;
        // Anything changed meanwhile isn't saved yet.
        setDirty(sent.changes !== changes);
        setSaved(sent.changes === changes);
        setTimeout(() => setSaved(false), 2000);
      } else setProblem(`Your settings aren't saved. ${r.reason}`);
    }
    if (r.ok) await reload();
    setBusy(false);
  }, [property, s, followers, owner?.handle, profile?.handle, handle, reload]);

  const rule = <K extends keyof XSettings["rules"]>(k: K, v: XSettings["rules"][K]) =>
    patch((x) => ({ ...x, rules: { ...x.rules, [k]: v } }));

  if (!profile) return <XWaiting handle={handle} loading={loading} />;

  const indexing = <K extends keyof XSettings["indexing"]>(k: K, v: XSettings["indexing"][K]) =>
    patch((x) => ({ ...x, indexing: { ...x.indexing, [k]: v } }));
  const addWord = () => {
    if (!word.trim()) return;
    rule("avoidWords", [...new Set([...s.rules.avoidWords, word.trim().toLowerCase()])]);
    setWord("");
  };
  const addTopic = () => {
    if (!topic.trim()) return;
    indexing("topics", [...new Set([...s.indexing.topics, topic.trim()])]);
    setTopic("");
  };
  const line = "border-t border-line py-2.5";

  return (
    <>
      <PageTools ask={`How should I set up the writing rules for @${profile.handle} on X?`} />
      <XShell
        profile={profile}
        owner={owner}
        flush
        title="Settings"
        subtitle="How this profile writes, what it reads, and what its images look like."
        actions={
          <>
            {dirty && <span role="status" className="text-xs"><StatusMark tone="mid">Unsaved changes</StatusMark></span>}
            <Button variant="primary" onClick={() => void save()} disabled={busy} aria-busy={busy || undefined}>
              {busy ? <Spinner /> : saved ? <Check aria-hidden /> : null}
              {saved ? "Saved" : "Save settings"}
            </Button>
          </>
        }
      >
        {problem && (
          <div className="!shrink-0 px-4 pb-3">
            <Notice tone="bad">{problem}</Notice>
          </div>
        )}
        <div className="flex min-h-0 flex-1 gap-4 px-4 text-xs">
          {/* The rail is the table of contents. */}
          <nav aria-label="Settings sections" className="flex w-[220px] shrink-0 flex-col gap-1 overflow-y-auto p-0.5 pb-(--tools-room) max-[1060px]:w-[190px]">
            {SECTIONS.map((sec) => {
              const Icon = sec.icon;
              const active = section === sec.key;
              return (
                <button
                  key={sec.key}
                  type="button"
                  onClick={() => setSection(sec.key)}
                  aria-current={active ? "true" : undefined}
                  className={`flex w-full shrink-0 cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-left ${
                    active ? "border-acc bg-tint" : "border-transparent hover:border-line hover:bg-panel"
                  } ${FOCUS}`}
                >
                  <Icon className={`mt-0.5 size-4 shrink-0 ${active ? "text-acc-ink" : "text-ink2"}`} aria-hidden />
                  <span className="min-w-0">
                    <span className="block font-semibold">{sec.label}</span>
                    <span className="mt-0.5 block text-[11px] leading-4 text-ink2">{sec.hint}</span>
                  </span>
                </button>
              );
            })}
          </nav>

          {/* `key`: each area starts at its own top. */}
          <div key={section} className="min-w-0 flex-1 overflow-y-auto p-0.5 pb-(--tools-room)">
            {/* ------------------------------------------------------------- voice */}
            {section === "voice" && (
              <Card as="section" padded={false} aria-labelledby="xs-voice">
                <CardHead id="xs-voice" title="Writing rules">
                  <span className="rn-tag">house rules — not measured</span>
                </CardHead>
                <div className="flex flex-col gap-4 p-4">
                  <p className="max-w-[90ch] leading-[18px] text-ink2">
                    Your preferences, enforced on every draft. Separate from the corpus findings,
                    which are evidence rather than instruction. Where they conflict, these win.
                  </p>

                  <Field label="Tone">
                    <textarea value={s.rules.tone} onChange={(e) => rule("tone", e.target.value)} rows={2} className={inputClass} />
                  </Field>

                  <div>
                    <h3 className="pb-2 font-semibold">In every draft</h3>
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-x-8">
                      <Switch className={line} label="Break posts into paragraphs" hint="Blank line between beats." on={s.rules.lineSpacing} onChange={(v) => rule("lineSpacing", v)} />
                      <Switch className={line} label="Open with a line that earns the stop" hint={'e.g. "Unpopular opinion:"'} on={s.rules.strongOpener} onChange={(v) => rule("strongOpener", v)} />
                      <Switch className={line} label="Call to action must use the link" hint="Never invents one." on={s.rules.ctaIncludesUrl} onChange={(v) => rule("ctaIncludesUrl", v)} />
                      <Switch className={line} label="No em dashes" on={s.rules.noEmDash} onChange={(v) => rule("noEmDash", v)} />
                      <Switch className={line} label="No engagement bait" hint="Reply-gating measured -28.4%." on={s.rules.noEngagementBait} onChange={(v) => rule("noEngagementBait", v)} />
                      <Switch className={line} label="Allow directional emoji" hint="👇 → signposts. Read as bait." on={s.rules.directionalEmojis} onChange={(v) => rule("directionalEmojis", v)} />
                      <Switch className={line} label="Allow expressive emoji" hint="😂 🔥 💀 carry tone rather than point." on={s.rules.expressiveEmojis} onChange={(v) => rule("expressiveEmojis", v)} />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Emoji">
                      <select value={s.rules.emojis} onChange={(e) => rule("emojis", e.target.value as never)} className={inputClass}>
                        <option value="none">None</option>
                        <option value="sparing">At most one</option>
                        <option value="free">As it sees fit</option>
                      </select>
                    </Field>
                    <Field label="Hashtags (max)" hint="1–2 measured -22%, 3–5 measured -34%.">
                      <select value={s.rules.maxHashtags} onChange={(e) => rule("maxHashtags", Number(e.target.value))} className={inputClass}>
                        <option value={0}>None</option>
                        <option value={1}>1</option>
                        <option value={2}>2</option>
                      </select>
                    </Field>
                  </div>

                  <div className="flex flex-col gap-2.5">
                    <div className="flex flex-wrap items-end gap-2">
                      <Field label="Never use these words" className="min-w-0 flex-[1_1_200px]">
                        <input
                          value={word}
                          onChange={(e) => setWord(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && addWord()}
                          placeholder="Add a word, then Enter"
                          className={inputClass}
                        />
                      </Field>
                      <Button onClick={addWord}>
                        <Plus aria-hidden /> Add
                      </Button>
                      <Button variant="quiet" onClick={() => rule("avoidWords", DEFAULT_AVOID_WORDS)}>
                        <RotateCcw aria-hidden /> Restore the default list
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {s.rules.avoidWords.map((w) => (
                        <RemovableTag key={w} label={`Allow ${w}`} onRemove={() => rule("avoidWords", s.rules.avoidWords.filter((x) => x !== w))}>
                          {w}
                        </RemovableTag>
                      ))}
                    </div>
                  </div>
                </div>
              </Card>
            )}

            {/* ----------------------------------------------------------- sources */}
            {section === "sources" && (
              <Card as="section" padded={false} aria-labelledby="xs-sources">
                <CardHead id="xs-sources" title="What it reads" />
                <div className="flex flex-col gap-4 p-4">
                  {x && !x.on && (
                    <Field label="Your followers" hint="Nothing reads your account from X in this copy, so type it. It picks which group your drafts are scored against: accounts under 25,000 followers, or everyone.">
                      <input
                        value={followers ?? (owner?.followers ? String(owner.followers) : "")}
                        onChange={(e) => {
                          const typed = e.target.value;
                          setFollowers(typed);
                          patch((now) => now);
                        }}
                        inputMode="numeric"
                        placeholder="e.g. 1200"
                        className={inputClass}
                      />
                    </Field>
                  )}

                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-end gap-2">
                      <Field label="Topics to cover" className="min-w-0 flex-1">
                        <input
                          value={topic}
                          onChange={(e) => setTopic(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && addTopic()}
                          placeholder="e.g. pricing, churn, launches"
                          className={inputClass}
                        />
                      </Field>
                      <Button onClick={addTopic}>
                        <Plus aria-hidden /> Add
                      </Button>
                    </div>
                    {s.indexing.topics.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {s.indexing.topics.map((t) => (
                          <RemovableTag key={t} label={`Remove ${t}`} onRemove={() => indexing("topics", s.indexing.topics.filter((y) => y !== t))}>
                            {t}
                          </RemovableTag>
                        ))}
                      </div>
                    )}
                    <p className="text-[11px] leading-4 text-ink2">Steers idea generation and the web search.</p>
                  </div>

                  <Field label="More on the niche">
                    <textarea
                      value={s.indexing.nicheNotes}
                      onChange={(e) => indexing("nicheNotes", e.target.value)}
                      rows={4}
                      placeholder="Anything the generator should know that is not in your posts."
                      className={inputClass}
                    />
                  </Field>

                  <Switch
                    label="Search the web before writing"
                    hint="The default for new drafts. The composer can override it per generation."
                    on={s.indexing.webSearch}
                    onChange={(v) => indexing("webSearch", v)}
                  />

                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Suggest ideas">
                      <select
                        value={s.suggestEnabled ? "on" : "off"}
                        onChange={(e) => patch((x) => ({ ...x, suggestEnabled: e.target.value === "on" }))}
                        className={inputClass}
                      >
                        <option value="on">On</option>
                        <option value="off">Off</option>
                      </select>
                    </Field>
                    <Field label="How often" hint="Only while the app is open.">
                      <select
                        value={s.suggestIntervalMinutes}
                        onChange={(e) => patch((x) => ({ ...x, suggestIntervalMinutes: Number(e.target.value) }))}
                        className={inputClass}
                      >
                        {INTERVALS.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}
                      </select>
                    </Field>
                  </div>
                </div>
              </Card>
            )}

            {/* ------------------------------------------------------------ images */}
            {section === "images" && (
              <Card as="section" padded={false} aria-labelledby="xs-images">
                <CardHead id="xs-images" title="Images" />
                <div className="flex flex-col gap-4 p-4">
                  <Field label="Master image prompt" hint="Prepended to every generation. Supports the same {tags} as the system prompt.">
                    <textarea
                      value={s.imagePrompt}
                      onChange={(e) => patch((x) => ({ ...x, imagePrompt: e.target.value }))}
                      rows={5}
                      className={`${inputClass} leading-[18px]`}
                    />
                  </Field>

                  <div className="flex flex-col gap-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <h3 id="xs-aspect" className="font-semibold">Aspect</h3>
                      <p className="text-[11px] text-ink2">X crops nothing. These are drawn at their relative size in the feed.</p>
                    </div>
                    <div role="group" aria-labelledby="xs-aspect" className="flex flex-wrap items-end gap-7 rounded-lg border border-line bg-sunk p-5">
                      {ASPECTS.map((a) => {
                        const on = s.imageAspect === a.value;
                        return (
                          <button
                            key={a.value}
                            type="button"
                            aria-pressed={on}
                            onClick={() => patch((x) => ({ ...x, imageAspect: a.value }))}
                            className={`flex cursor-pointer flex-col gap-1.5 rounded-sm text-left text-[11px] ${on ? "font-semibold text-acc-ink" : "text-ink2 hover:text-ink"} ${FOCUS}`}
                          >
                            {a.label}
                            <span
                              className={`flex items-center justify-center bg-panel font-normal text-ink2 tabular-nums ${on ? "border-2 border-acc" : "border border-line2"}`}
                              style={{ width: a.width / 4.5, height: a.height / 4.5 }}
                            >
                              {a.width} × {a.height}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Quality">
                      <select value={s.imageQuality} onChange={(e) => patch((x) => ({ ...x, imageQuality: e.target.value as never }))} className={inputClass}>
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                      </select>
                    </Field>
                    <Field label="Model">
                      <select
                        value={s.imageModel ?? ""}
                        onChange={(e) => {
                          const m = models.find((x) => x.id === e.target.value);
                          patch((x) => ({ ...x, imageModel: e.target.value || null, imageProvider: m?.provider ?? x.imageProvider }));
                        }}
                        className={inputClass}
                      >
                        <option value="">Default</option>
                        {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                      </select>
                    </Field>
                  </div>

                  <Field label="Style direction">
                    <input
                      value={s.styleDirection}
                      onChange={(e) => patch((x) => ({ ...x, styleDirection: e.target.value }))}
                      placeholder="e.g. muted film photography, lots of negative space"
                      className={inputClass}
                    />
                  </Field>

                  <Switch
                    label="Offer image generation"
                    hint="Turn off to hide the image box in the composer entirely."
                    on={s.imagesEnabled}
                    onChange={(v) => patch((x) => ({ ...x, imagesEnabled: v }))}
                  />
                </div>
              </Card>
            )}

            {/* ------------------------------------------------------------ prompt */}
            {section === "prompt" && (
              <Card as="section" padded={false} aria-labelledby="xs-prompt">
                <CardHead id="xs-prompt" title="System prompt">
                  <Button size="sm" onClick={() => patch((x) => ({ ...x, systemPrompt: DEFAULT_SETTINGS.systemPrompt }))}>
                    <RotateCcw aria-hidden /> Reset
                  </Button>
                </CardHead>
                <div className="flex flex-col gap-2.5 p-4">
                  <Field label="Prompt">
                    <textarea
                      value={s.systemPrompt}
                      onChange={(e) => patch((x) => ({ ...x, systemPrompt: e.target.value }))}
                      rows={10}
                      className={`${inputClass} font-mono leading-[19px]`}
                    />
                  </Field>
                  <p className="text-[11px] leading-4 text-ink2">
                    Click a tag to append it. Unknown tags are left as written, so a typo is visible
                    rather than silently blank.
                  </p>
                </div>
                <ul aria-label="Tags" className="divide-y divide-line border-t border-line">
                  {PROMPT_TAGS.map((t) => (
                    <li key={t.tag}>
                      <button
                        type="button"
                        onClick={() => patch((x) => ({ ...x, systemPrompt: `${x.systemPrompt}${t.tag}` }))}
                        className={`flex w-full cursor-pointer items-center gap-3 px-4 py-2 text-left hover:bg-raise focus-visible:-outline-offset-2 ${FOCUS}`}
                      >
                        <span className="w-20 shrink-0 font-mono">{t.tag}</span>
                        <span className="min-w-0 flex-1 text-ink2">{t.what}</span>
                        <span className="shrink-0 text-[11px] text-ink3">{s.systemPrompt.includes(t.tag) ? "In the prompt" : "Not used"}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <details className="border-t border-line px-4 py-3">
                  <summary className={`cursor-pointer rounded-sm font-medium ${FOCUS}`}>
                    Preview the rules block this produces
                  </summary>
                  <pre className="mt-2 rounded-md bg-raise p-2.5 font-body text-xs leading-[18px] whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {rulesToPrompt(s.rules)}
                  </pre>
                </details>
              </Card>
            )}

            {/* ------------------------------------------------------------ remove */}
            {section === "remove" && <RemoveFromX />}
          </div>
        </div>
      </XShell>
    </>
  );
}
