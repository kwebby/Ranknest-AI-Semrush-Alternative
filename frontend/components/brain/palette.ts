import {
  Wrench,
  AtSign,
  Award,
  BadgeCheck,
  Building2,
  CalendarDays,
  ChartColumn,
  ClipboardCheck,
  DatabaseZap,
  Eye,
  File,
  FileText,
  Globe,
  GalleryHorizontal,
  Hash,
  Image,
  KeyRound,
  Library,
  Lightbulb,
  Link2,
  MapPin,
  ListOrdered,
  MessageCircle,
  MessagesSquare,
  Network,
  Palette,
  PenLine,
  Quote,
  Search,
  Sparkles,
  StickyNote,
  Swords,
  TrendingUp,
  UserCog,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import {
  BRAIN_ENTITY_KINDS,
  BRAIN_RUN_KINDS,
  type BrainEdgeKind,
  type BrainNodeKind,
} from "@/lib/brain/types";

/**
 * The Brain's colour and shape language.
 *
 * Two families, so the map can be read at a glance before a single label is legible:
 *
 *   - RUNS (things the user did) are ACTIVITY, drawn as squares. They are the sparks.
 *   - ENTITIES (what those runs were about) are MEMORY, drawn as dots. They are the hubs the
 *     sparks keep returning to.
 *
 * The colour says which area something belongs to. There are five, the design's chart colours, so
 * they stay apart in both themes: more than that and a legend stops helping. Within an area, the
 * name, the shape, the legend's counts and the hover card tell the kinds apart, so nothing depends
 * on colour alone.
 *
 * Colours are theme tokens. The graph reads their values itself (components/graph/engine.ts).
 *
 * Pure data + icons — safe on client and server.
 */

export type BrainArea = "research" | "content" | "ai" | "topics" | "sites";

/** In the order the legend lists them. */
export const AREAS: readonly { key: BrainArea; label: string; color: string }[] = [
  { key: "research", label: "Research", color: "var(--s2)" },
  { key: "content", label: "Site and content", color: "var(--s4)" },
  { key: "ai", label: "AI and chat", color: "var(--s5)" },
  { key: "topics", label: "Topics", color: "var(--s1)" },
  { key: "sites", label: "Sites and brands", color: "var(--s3)" },
];

const AREA_COLOR = Object.fromEntries(AREAS.map((a) => [a.key, a.color])) as Record<BrainArea, string>;

interface KindEntry {
  label: string;
  icon: LucideIcon;
  area: BrainArea;
  family: "activity" | "memory";
}

export interface KindMeta {
  label: string;
  icon: LucideIcon;
  color: string;
  family: "activity" | "memory";
  shape: "dot" | "square";
}

const KINDS: Record<BrainNodeKind, KindEntry> = {
  // activity: squares
  keyword: { label: "Keyword research", icon: KeyRound, area: "research", family: "activity" },
  serp: { label: "SERP analysis", icon: ListOrdered, area: "research", family: "activity" },
  backlinks: { label: "Backlinks", icon: Link2, area: "research", family: "activity" },
  domain: { label: "Competitor", icon: Swords, area: "research", family: "activity" },
  audit: { label: "Site audit", icon: ClipboardCheck, area: "content", family: "activity" },
  aivis: { label: "AI visibility", icon: Eye, area: "ai", family: "activity" },
  brandperf: { label: "Brand performance", icon: Award, area: "ai", family: "activity" },
  promptresearch: { label: "Prompt research", icon: Lightbulb, area: "ai", family: "activity" },
  airesponses: { label: "AI responses", icon: MessagesSquare, area: "ai", family: "activity" },
  llms: { label: "llms.txt", icon: FileText, area: "content", family: "activity" },
  chat: { label: "AI chat", icon: MessageCircle, area: "ai", family: "activity" },
  search: { label: "Search", icon: Search, area: "research", family: "activity" },
  trend: { label: "Trend", icon: TrendingUp, area: "research", family: "activity" },
  draft: { label: "X draft", icon: PenLine, area: "content", family: "activity" },
  tool: { label: "AI tool call", icon: Wrench, area: "ai", family: "activity" },
  xidea: { label: "X ideas", icon: Sparkles, area: "content", family: "activity" },
  xsource: { label: "X source", icon: Library, area: "content", family: "activity" },
  xsetup: { label: "X setup", icon: UserCog, area: "content", family: "activity" },
  carousel: { label: "Carousel", icon: GalleryHorizontal, area: "content", family: "activity" },
  thumb: { label: "Thumbnail", icon: Image, area: "content", family: "activity" },
  flow: { label: "AI Flow", icon: Workflow, area: "content", family: "activity" },
  planner: { label: "Planner", icon: CalendarDays, area: "content", family: "activity" },
  ilinks: { label: "Internal links", icon: Network, area: "content", family: "activity" },
  kbsync: { label: "KB sync", icon: DatabaseZap, area: "content", family: "activity" },
  brandvoice: { label: "Brand Voice", icon: Palette, area: "content", family: "activity" },
  report: { label: "Report", icon: ChartColumn, area: "content", family: "activity" },
  note: { label: "Note", icon: StickyNote, area: "ai", family: "activity" },
  local: { label: "Local business", icon: MapPin, area: "research", family: "activity" },
  // memory: dots
  term: { label: "Topic", icon: Hash, area: "topics", family: "memory" },
  site: { label: "Site", icon: Globe, area: "sites", family: "memory" },
  page: { label: "Page", icon: File, area: "sites", family: "memory" },
  prompt: { label: "Prompt", icon: Quote, area: "topics", family: "memory" },
  brand: { label: "Brand", icon: BadgeCheck, area: "sites", family: "memory" },
  property: { label: "Property", icon: Building2, area: "sites", family: "memory" },
  account: { label: "X account", icon: AtSign, area: "sites", family: "memory" },
};

export const KIND_META = Object.fromEntries(
  Object.entries(KINDS).map(([kind, { label, icon, area, family }]): [string, KindMeta] => [
    kind,
    { label, icon, color: AREA_COLOR[area], family, shape: family === "activity" ? "square" : "dot" },
  ]),
) as Record<BrainNodeKind, KindMeta>;

/** Unknown kinds (a newer server than this client) still render, just neutrally. */
const FALLBACK: KindMeta = { label: "Other", icon: Hash, color: "var(--ink3)", family: "memory", shape: "dot" };

export const kindMeta = (kind: string): KindMeta => KIND_META[kind as BrainNodeKind] ?? FALLBACK;

export const kindLabel = (kind: string): string => kindMeta(kind).label;

export const ACTIVITY_KINDS: readonly BrainNodeKind[] = BRAIN_RUN_KINDS;
export const MEMORY_KINDS: readonly BrainNodeKind[] = BRAIN_ENTITY_KINDS;

/** kind → colour, in the shape the engine wants. */
export const GRAPH_COLORS: Record<string, string> = Object.fromEntries(Object.entries(KIND_META).map(([kind, meta]) => [kind, meta.color]));

/** kind → name, under the hovered and selected nodes. */
export const GRAPH_LABELS: Record<string, string> = Object.fromEntries(Object.entries(KIND_META).map(([kind, meta]) => [kind, meta.label]));

/**
 * What each kind of connection is called. On the map a connection has its source's colour, which
 * keeps a cluster visually "owned" by the run that made it. "Similar" ones come from embeddings and
 * are drawn faint.
 */
export const EDGE_LABEL: Record<BrainEdgeKind, string> = {
  about: "About",
  mentions: "Mentions",
  derived: "Came from",
  within: "Part of",
  follows: "Followed by",
  similar: "Similar",
};

export const EDGE_ORDER: readonly BrainEdgeKind[] = ["about", "mentions", "derived", "within", "follows", "similar"];

export const edgeLabel = (kind: string): string => EDGE_LABEL[kind as BrainEdgeKind] ?? kind;

/**
 * The same, as the hover card and the timeline say it. "derived" and "follows" are stored new →
 * old and earlier → later, so from the other end they read backwards.
 */
export const EDGE_WORDS: Record<string, string> = {
  ...EDGE_LABEL,
  "derived:out": EDGE_LABEL.derived,
  "derived:in": "Led to",
  "follows:out": EDGE_LABEL.follows,
  "follows:in": "Follows",
};

/** How a connection reads from one of its ends ("out": this end is where it starts). */
export const edgeWord = (kind: string, way: "in" | "out"): string => EDGE_WORDS[`${kind}:${way}`] ?? edgeLabel(kind);
