import {
  BrainCircuit,
  CalendarClock,
  CalendarDays,
  ArrowUpNarrowWide,
  BookOpen,
  Bot,
  ChartLine,
  DatabaseBackup,
  FileChartColumnIncreasing,
  FileCodeCorner,
  FileDown,
  FileImage,
  FileSearch,
  FileSpreadsheet,
  FileText,
  Gauge,
  GitCompareArrows,
  GitMerge,
  Globe,
  HardDrive,
  Images,
  KeyRound,
  Library,
  MonitorPlay,
  LayoutDashboard,
  LayoutList,
  Link2,
  MessageSquare,
  MessageSquareText,
  MessagesSquare,
  MousePointerClick,
  Network,
  Palette,
  Plug,
  Radar,
  RefreshCw,
  Rocket,
  ScanEye,
  ScanSearch,
  Search,
  SearchCheck,
  Share2,
  Split,
  Sparkles,
  Stamp,
  Target,
  TrendingUp,
  User,
  Users,
  Waypoints,
  Webhook,
  Workflow,
  type LucideIcon,
  MapPinned,
  Store,
  Grid3x3,
  LineChart,
  Swords,
  KeySquare,
  MessageSquareQuote,
} from "lucide-react";
import { XLogo } from "@/components/icons/XLogo";

/**
 * Sidebar navigation — the single source of truth for the nav tree.
 * Add a tool here and it appears in the sidebar flyout (do NOT edit Sidebar.tsx).
 */

export interface NavChild {
  label: string;
  href: string;
  icon: LucideIcon;
  description: string;
  /** Other words the ⌘K palette finds this tool by — e.g. a name it used to have. Never shown. */
  aliases?: string[];
}

export interface NavGroup {
  key: string;
  label: string;
  eyebrow: string;
  icon: LucideIcon;
  children: NavChild[];
}

export const NAV: NavGroup[] = [
  {
    key: "dashboard",
    label: "Dashboard",
    eyebrow: "Overview",
    icon: LayoutDashboard,
    children: [
      // The AI home; the Search Console numbers it used to show are Performance, right below.
      {
        label: "Overview",
        href: "/dashboard",
        icon: LayoutDashboard,
        description: "Ask AI · today's insights",
        aliases: ["home", "ai home", "insights", "ai insights"],
      },
      {
        label: "Performance",
        href: "/dashboard/performance",
        icon: ChartLine,
        description: "Clicks, impressions, CTR, position",
        aliases: ["search performance", "search console", "gsc", "clicks", "impressions", "metrics"],
      },
      {
        label: "Bing",
        href: "/dashboard/bing",
        icon: Radar,
        description: "Bing clicks, crawl and Copilot citations",
        aliases: ["bing webmaster tools", "bing webmaster", "copilot", "ai performance", "submit urls"],
      },
      { label: "Trends", href: "/dashboard/trends", icon: TrendingUp, description: "Trending today — Trends, News, YouTube, RSS" },
      {
        label: "Planner",
        href: "/dashboard/planner",
        icon: CalendarDays,
        description: "Month, week and day boards for notes, stickers and sketches",
        aliases: ["notes", "calendar", "whiteboard", "board"],
      },
      { label: "What's New", href: "/whats-new", icon: Rocket, description: "Latest features & fixes" },
    ],
  },
  {
    key: "ai",
    label: "AI",
    eyebrow: "Assistant",
    icon: Sparkles,
    children: [
      { label: "Brain", href: "/brain", icon: BrainCircuit, description: "Everything you have done, connected" },
      { label: "AI Chat", href: "/ai/chat", icon: MessageSquare, description: "AI chat interface" },
      { label: "AI Flow", href: "/flow", icon: Workflow, description: "Node-based AI content studio" },
      { label: "Carousels", href: "/ai/carousels", icon: Images, description: "AI Instagram carousels" },
      { label: "Thumb AI", href: "/ai/thumbnails", icon: MonitorPlay, description: "AI YouTube thumbnails" },
      { label: "X Master", href: "/ai/x-master", icon: XLogo, description: "Write, score and plan X posts in your voice" },
      { label: "LLMs.txt Generator", href: "/ai/llms-txt", icon: FileCodeCorner, description: "Generate llms.txt for AI" },
    ],
  },
  {
    key: "seo",
    label: "SEO",
    eyebrow: "Search",
    icon: Search,
    children: [
      { label: "Keyword Research", href: "/seo/keyword-research", icon: Search, description: "Discover keywords + volume" },
      { label: "SERP Analyzer", href: "/seo/serp-analyzer", icon: SearchCheck, description: "Analyze any engine's SERP" },
      { label: "Backlink Analyzer", href: "/seo/backlinks", icon: Waypoints, description: "Backlink profile + link gap" },
      { label: "Competitor Analysis", href: "/seo/domain", icon: Globe, description: "Traffic, keywords, competitors" },
      {
        label: "Site Audits",
        href: "/seo/audit",
        icon: FileSearch,
        description: "Every crawl, scored",
        aliases: ["site audit", "audit", "crawl", "seo audit"],
      },
      { label: "Internal Links", href: "/seo/internal-links", icon: Network, description: "Internal link graph + suggestions" },
    ],
  },
  {
    key: "reports",
    label: "Reports",
    eyebrow: "Insights",
    icon: FileChartColumnIncreasing,
    children: [
      { label: "All Reports", href: "/reports", icon: LayoutList, description: "Insight overview" },
      {
        label: "Google vs Bing",
        href: "/reports/search-engines",
        icon: GitCompareArrows,
        description: "Both engines side by side",
        aliases: ["search engines", "bing vs google", "compare engines"],
      },
      { label: "The Strikers", href: "/reports/strikers", icon: Target, description: "#2–5 within reach of #1" },
      { label: "Get More Clicks", href: "/reports/get-more-clicks", icon: MousePointerClick, description: "Positions 6–10" },
      { label: "Search Trends", href: "/reports/search-trends", icon: TrendingUp, description: "28-day movement" },
      { label: "Cannibalization", href: "/reports/cannibalization", icon: GitMerge, description: "Pages splitting clicks" },
      { label: "Rank Higher", href: "/reports/rank-higher", icon: ArrowUpNarrowWide, description: "High-volume on page 2+" },
      { label: "Indexation", href: "/reports/indexation", icon: ScanSearch, description: "What's indexed & why not" },
      { label: "AI Traffic", href: "/reports/ai-traffic", icon: Sparkles, description: "Visits from AI assistants" },
      { label: "Social Traffic", href: "/reports/social-traffic", icon: Share2, description: "Visits from social platforms" },
      { label: "Referrals", href: "/reports/referrals", icon: Link2, description: "Referring sites & domains" },
    ],
  },
  {
    key: "geo",
    label: "GEO",
    eyebrow: "Generative",
    icon: Bot,
    children: [
      { label: "AI Responses", href: "/geo/ai-responses", icon: MessageSquareText, description: "Ask ChatGPT, Gemini, Claude, Perplexity & Google AI Mode" },
      { label: "AI Visibility", href: "/geo/ai-visibility", icon: ScanEye, description: "Your mentions, and your keywords on AI Mode, AI Overviews, ChatGPT, Gemini" },
      {
        label: "Query Fan-Out",
        href: "/geo/query-fan-out",
        icon: Split,
        description: "The searches AI runs for your keywords, and what to write",
        aliases: ["fan-out", "fanout", "sub-queries", "grounding", "ideas"],
      },
      { label: "Brand Performance", href: "/geo/brand-performance", icon: Gauge, description: "Share of voice + sentiment + drivers" },
      { label: "Prompt Research", href: "/geo/prompt-research", icon: MessagesSquare, description: "Prompts people ask AI, by category" },
    ],
  },
  {
    key: "local",
    label: "Local",
    eyebrow: "Google Maps",
    icon: MapPinned,
    children: [
      {
        label: "Businesses",
        href: "/local",
        icon: Store,
        description: "Maps listings",
        aliases: ["google maps", "gbp", "local seo", "local business"],
      },
      { label: "Overview", href: "/local/overview", icon: LayoutDashboard, description: "Summary" },
      { label: "Map grid", href: "/local/grid", icon: Grid3x3, description: "Map ranks", aliases: ["geo-grid", "local rank", "map pack"] },
      { label: "Rank tracking", href: "/local/tracking", icon: LineChart, description: "History", aliases: ["tracking", "local rank tracker"] },
      { label: "Competitors", href: "/local/competitors", icon: Swords, description: "Rivals" },
      { label: "Keyword gaps", href: "/local/keywords", icon: KeySquare, description: "Missing keywords" },
      { label: "Local AI visibility", href: "/local/ai", icon: Bot, description: "AI mentions" },
      { label: "Reviews", href: "/local/reviews", icon: MessageSquareQuote, description: "Wall, replies", aliases: ["review replies", "google reviews"] },
    ],
  },
  {
    // Every file the tools above make, for the selected property. The icons are the Library's own
    // tab icons (components/library/icons.tsx), so a section looks the same here and on the page.
    key: "library",
    label: "Library",
    eyebrow: "Assets",
    icon: Library,
    children: [
      {
        label: "All",
        href: "/library",
        icon: Library,
        description: "Every file, in one place",
        aliases: ["files", "downloads", "exports", "assets", "saved files"],
      },
      { label: "Documents", href: "/library/docs", icon: FileText, description: "Flow canvases and AI docs", aliases: ["docs", "markdown"] },
      { label: "PDFs", href: "/library/pdfs", icon: FileDown, description: "Client reports, ready to send", aliases: ["client report", "pdf"] },
      {
        label: "Spreadsheets",
        href: "/library/spreadsheets",
        icon: FileSpreadsheet,
        description: "CSV exports and CSV packs",
        aliases: ["csv", "csv pack", "excel", "zip"],
      },
      { label: "Images", href: "/library/images", icon: FileImage, description: "Slides and thumbnails", aliases: ["png", "pictures"] },
      { label: "Carousels", href: "/library/carousels", icon: Images, description: "Carousels, slide by slide" },
    ],
  },
  {
    key: "property",
    label: "Property",
    eyebrow: "Connections",
    icon: Plug,
    children: [
      { label: "Properties", href: "/properties", icon: Link2, description: "Connections list (GSC)" },
      { label: "Knowledge Base", href: "/kb", icon: BookOpen, description: "Crawl your site into a RAG index" },
      {
        label: "Brand Voice",
        href: "/brand-voice",
        icon: Palette,
        description: "Auto-extract brand colors, fonts & voice",
        aliases: ["Brand Brain"],
      },
    ],
  },
];

/**
 * The Settings rail — one entry per section, in rail order. SettingsShell renders it and
 * the ⌘K palette lists it (group "Settings"), so a section is added here once.
 *
 * NOT part of NAV: NAV drives the sidebar's tool groups, and Settings already has its own
 * fixed entry at the bottom of the sidebar.
 */
export const SETTINGS_NAV: NavChild[] = [
  { label: "Profile", href: "/settings", icon: User, description: "Name, username and picture", aliases: ["account", "avatar"] },
  {
    label: "API keys & models",
    href: "/settings/keys",
    icon: KeyRound,
    description: "Provider keys, AI model and embeddings",
    aliases: ["api keys", "openrouter", "openai", "dataforseo", "ai model", "credentials"],
  },
  {
    label: "Backup & restore",
    href: "/settings/backup",
    icon: DatabaseBackup,
    description: "Back up everything, restore, move settings",
    aliases: ["backup", "restore", "export settings", "import settings", "google drive"],
  },
  {
    label: "Schedules & reminders",
    href: "/settings/schedules",
    icon: CalendarClock,
    description: "Scheduled free tasks, reminders and notifications",
    aliases: ["schedule", "schedules", "scheduled", "reminder", "reminders", "notifications", "recurring", "cron", "weekly audit"],
  },
  {
    label: "Storage & cleanup",
    href: "/settings/storage",
    icon: HardDrive,
    description: "Data folder, disk use and cleanup",
    aliases: ["storage", "disk", "cleanup", "data folder", "free space"],
  },
  {
    label: "Report branding",
    href: "/settings/report-branding",
    icon: Stamp,
    description: "Your logo, colours and fonts on client PDFs",
    aliases: ["branding", "white label", "agency", "client report", "pdf logo"],
  },
  {
    label: "Team & sync",
    href: "/settings/team",
    icon: Users,
    description: "Supabase project, team settings",
    aliases: ["supabase", "team", "sync"],
  },
  {
    label: "System status",
    href: "/settings/system",
    icon: RefreshCw,
    description: "Software updates and system status",
    aliases: ["update", "version", "diagnostics", "debug log"],
  },
  { label: "Webhooks", href: "/settings/webhooks", icon: Webhook, description: "Inbound webhook endpoints", aliases: ["webhook"] },
];
