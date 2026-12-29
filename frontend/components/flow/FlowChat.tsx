"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BookOpen,
  ChevronDown,
  FileText,
  LayoutTemplate,
  Loader2,
  MessageSquare,
  Search,
  Send,
  Share2,
  Sparkles,
  Target,
  Volume2,
  Wrench,
  Zap,
} from "lucide-react";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { Menu, MenuChoice } from "./Menu";
import { ProblemLine } from "./ProblemLine";
import { useFormats } from "./useFormats";
import { FormatIcon } from "./social";
import { formatKind } from "./words";
import type { Depth, FlowNodeData } from "./types";

/**
 * The agentic side panel. One prompt box: the agent decides whether to research,
 * write, or repurpose, and the result appears on the canvas rather than in the
 * thread — the messages are only ever a narration of what it did.
 */

const STARTERS = ["Write a blog post about ", "Repurpose https://… into social posts", "Research "];

/** Loose format names the agent may return, mapped to real format ids. */
const FORMAT_ALIASES: Record<string, string> = {
  linkedin: "social_linkedin",
  x: "social_x",
  twitter: "social_x",
  instagram: "social_instagram",
  blog: "blog",
  pricing: "pricing",
};

type AgentTool = "write_content" | "research" | "repurpose_to_socials" | "answer";

const TOOL_BADGE: Record<AgentTool, { icon: ReactNode; label: string }> = {
  write_content: { icon: <FileText aria-hidden className="h-3 w-3" />, label: "Write content" },
  research: { icon: <Search aria-hidden className="h-3 w-3" />, label: "Research" },
  repurpose_to_socials: { icon: <Share2 aria-hidden className="h-3 w-3" />, label: "Repurpose → socials" },
  answer: { icon: <MessageSquare aria-hidden className="h-3 w-3" />, label: "Answer" },
};

interface AgentReply {
  tool: AgentTool;
  topic?: string;
  format?: string | null;
  url?: string | null;
  depth?: Depth;
  message: string;
}

interface ChatLine {
  role: "user" | "agent";
  text: string;
  thinking?: boolean;
  tool?: AgentTool;
  /** Tells the line apart while its work runs, and the card that work is on. */
  key?: number;
  cardId?: string;
}

export function FlowChat({
  property,
  selectedData,
  onGenerate,
  onResearch,
  onRepurpose,
  onShow,
}: {
  property: string | null;
  selectedData: FlowNodeData | null;
  /** `onCard` is told which card the work is on, as soon as there is one (never, if it's cancelled). */
  onGenerate: (topic: string, depth: Depth, formatId?: string, onCard?: (id: string) => void) => void;
  onResearch: (topic: string, depth: Depth, onCard?: (id: string) => void) => void;
  onRepurpose: (opts: { url?: string }, onCard?: (id: string) => void) => void;
  /** Move the canvas to a card: new ones are often outside the window. */
  onShow: (cardId: string) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [depth, setDepth] = useState<Depth>("deep");
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [busy, setBusy] = useState(false);
  const { formats, problem: formatsProblem, reload: reloadFormats } = useFormats(property);
  const [formatId, setFormatId] = useState("");
  const [formatOpen, setFormatOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lineKey = useRef(0);

  // A format belongs to one property.
  const formatFor = useRef(property);
  if (formatFor.current !== property) {
    formatFor.current = property;
    if (formatId) setFormatId("");
  }

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [lines]);

  const activeFormat = formats.find((f) => f.id === formatId) ?? null;

  const send = async () => {
    const text = prompt.trim();
    if (!text || busy) return;

    setPrompt("");
    setLines((prev) => [
      ...prev,
      { role: "user", text },
      { role: "agent", text: "Analyzing your request…", thinking: true },
    ]);
    setBusy(true);

    let reply: AgentReply | null = null;
    try {
      reply = (await fetch("/api/flow/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: text,
          hasSelection: !!selectedData,
          selectionTitle: selectedData?.title,
          property,
        }),
      }).then((r) => (r.ok ? r.json() : null))) as AgentReply | null;
    } catch {
      /* fall through to the local default below */
    }

    if (!reply?.tool) {
      reply = {
        tool: "write_content",
        topic: text,
        format: null,
        url: null,
        depth,
        message: `Writing about “${text.slice(0, 50)}”.`,
      };
    }

    const chosenDepth = reply.depth ?? depth;
    const key = (lineKey.current += 1);
    const onCard = (cardId: string) => setLines((prev) => prev.map((line) => (line.key === key ? { ...line, cardId } : line)));
    setLines((prev) => [...prev.slice(0, -1), { role: "agent", text: reply!.message, tool: reply!.tool, key }]);
    setBusy(false);

    switch (reply.tool) {
      case "research":
        onResearch(reply.topic || text, chosenDepth, onCard);
        break;
      case "repurpose_to_socials":
        onRepurpose({ url: reply.url ?? undefined }, onCard);
        break;
      case "answer":
        break;
      default: {
        const format = formatId || (reply.format ? (FORMAT_ALIASES[reply.format] ?? reply.format) : "");
        onGenerate(reply.topic || text, chosenDepth, format || undefined, onCard);
      }
    }
  };

  return (
    <section aria-label="AI Flow chat" className="flex w-[360px] flex-none flex-col border-r border-line bg-panel max-[1060px]:w-[280px]">
      <div className="flex min-h-12 shrink-0 items-center gap-2.5 border-b border-line px-4">
        <span aria-hidden className="flex size-[26px] shrink-0 items-center justify-center rounded-[7px] bg-acc text-on-acc">
          <Sparkles className="h-[15px] w-[15px]" />
        </span>
        <h1 className="text-[13px] font-semibold text-ink">AI Flow</h1>
        <span className="rn-tag ml-auto">agentic</span>
      </div>

      <div ref={scrollRef} role="log" aria-label="Messages" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto p-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc">
        {lines.length === 0 ? (
          <div>
            <h2 className="mb-1.5 text-sm font-semibold text-ink">What should we create?</h2>
            <p className="mb-3 text-xs leading-[18px] text-ink2">
              Tell me anything — I figure out whether to <b>research</b>, <b>write</b>, or <b>repurpose</b> (drop a
              link or select a doc), then do it on the canvas in your brand voice.
            </p>
            <div className="space-y-1.5">
              {STARTERS.map((starter) => (
                <button
                  key={starter}
                  type="button"
                  onClick={() => {
                    setPrompt(starter);
                    inputRef.current?.focus();
                  }}
                  className="block min-h-9 w-full rounded-[7px] border border-line2 px-3 py-2 text-left text-xs text-ink2 hover:border-acc hover:text-ink"
                >
                  {starter}
                  {starter.endsWith(" ") ? "…" : ""}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {lines.map((line, i) =>
              line.role === "user" ? (
                <p
                  key={i}
                  className="ml-6 rounded-[10px] rounded-br-[3px] bg-tint px-3 py-2 text-xs leading-[18px] text-ink [overflow-wrap:anywhere]"
                >
                  {/* The user's own words, but a pasted address is still one this app was never asked to visit. */}
                  <SiteText untrusted>{line.text}</SiteText>
                </p>
              ) : (
                <div
                  key={i}
                  className="mr-6 flex flex-col items-start gap-1.5 rounded-[10px] rounded-bl-[3px] border border-line2 px-3 py-2 text-xs leading-[18px] [overflow-wrap:anywhere]"
                >
                  {line.thinking ? (
                    <span className="inline-flex items-center gap-1.5 text-ink2">
                      <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> {line.text}
                    </span>
                  ) : (
                    <>
                      {line.tool && (
                        <span className="rn-tag">
                          <Wrench aria-hidden className="h-[11px] w-[11px]" />
                          {TOOL_BADGE[line.tool].icon}
                          {TOOL_BADGE[line.tool].label}
                        </span>
                      )}
                      <p className="text-ink2">
                        <SiteText untrusted>{line.text}</SiteText>
                      </p>
                      {line.cardId ? (
                        <button
                          type="button"
                          title="Show it on the canvas"
                          onClick={() => onShow(line.cardId!)}
                          className="min-h-6 text-left text-[11px] text-acc-ink hover:underline"
                        >
                          ↗ on the canvas
                        </button>
                      ) : (
                        line.tool && line.tool !== "answer" && <p className="text-[11px] text-ink3">↗ on the canvas</p>
                      )}
                    </>
                  )}
                </div>
              ),
            )}
          </div>
        )}
      </div>

      <div className="flex shrink-0 flex-col gap-2 border-t border-line p-3">
        {formatsProblem && <ProblemLine onRetry={reloadFormats}>{formatsProblem}</ProblemLine>}
        {selectedData && (
          <div className="flex min-w-0 items-center gap-[7px] rounded-md border border-acc bg-tint px-2.5 py-1.5 text-xs">
            <FileText aria-hidden className="h-3.5 w-3.5 shrink-0 text-acc-ink" />
            <span className="truncate font-medium text-ink">{selectedData.title || selectedData.kind}</span>
            <span className="ml-auto shrink-0 text-[11px] text-acc-ink">active · context</span>
          </div>
        )}

        <textarea
          id="flow-chat-input"
          ref={inputRef}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
          }}
          rows={2}
          aria-label="Message AI Flow"
          placeholder="Ask anything — research, write, or repurpose a link…  (⌘↵)"
          className="rn-in resize-none"
        />

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setDepth((d) => (d === "deep" ? "quick" : "deep"))}
            title="Research depth"
            aria-label={`Research depth: ${depth}. Change to ${depth === "deep" ? "quick" : "deep"}`}
            className="rn-chip"
          >
            {depth === "deep" ? <Target aria-hidden /> : <Zap aria-hidden />} {depth}
          </button>

          <div data-menu-host className="relative">
            <button
              type="button"
              onClick={() => setFormatOpen((o) => !o)}
              title="Force a content format (else the agent picks)"
              aria-haspopup="menu"
              aria-expanded={formatOpen}
              aria-pressed={!!activeFormat}
              className="rn-chip max-w-[158px] max-[1060px]:max-w-[130px]"
            >
              <LayoutTemplate aria-hidden />
              <span className="truncate">{activeFormat ? activeFormat.name : "Auto format"}</span>
              <ChevronDown aria-hidden className="!size-3" />
            </button>

            {formatOpen && (
              <Menu
                label="Content format"
                onClose={() => setFormatOpen(false)}
                className="absolute bottom-full left-0 z-20 mb-1.5 max-h-64 w-[250px] overflow-y-auto max-[1060px]:-left-[76px]"
              >
                <MenuChoice
                  on={!formatId}
                  label="Auto format"
                  note="agent picks"
                  onPick={() => {
                    setFormatId("");
                    setFormatOpen(false);
                  }}
                />
                {formats.length === 0 && (
                  <p className="px-2.5 py-2 text-[11px] text-ink2">
                    {!property ? "Select a property to load formats." : (formatsProblem ?? "No formats yet.")}
                  </p>
                )}
                {formats.map((format) => (
                  <MenuChoice
                    key={format.id}
                    on={formatId === format.id}
                    label={format.name}
                    note={formatKind(format.type)}
                    icon={<FormatIcon format={format} />}
                    onPick={() => {
                      setFormatId(format.id);
                      setFormatOpen(false);
                    }}
                  />
                ))}
              </Menu>
            )}
          </div>

          <button
            type="button"
            onClick={() => void send()}
            disabled={!prompt.trim() || busy}
            aria-label={busy ? "Analyzing your request" : undefined}
            className="rn-btn rn-btn-pri ml-auto max-[1060px]:px-2.5"
          >
            {busy ? (
              <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" />
            ) : (
              <>
                <span className="max-[1060px]:sr-only">Send</span> <Send aria-hidden />
              </>
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rn-tag">
            <Volume2 aria-hidden className="h-3 w-3" /> brand voice
          </span>
          <span className="rn-tag">
            <BookOpen aria-hidden className="h-3 w-3" /> RAG internal links
          </span>
          {!property && (
            <StatusMark tone="bad" wrap className="text-[11px] text-ink2">
              select a property for voice + links
            </StatusMark>
          )}
        </div>
      </div>
    </section>
  );
}
