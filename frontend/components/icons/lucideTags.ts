/**
 * Plain-word synonyms for the shape library's icon search.
 *
 * Lucide names say what an icon draws ("Banknote", "Mail"), not what a person types ("money",
 * "email"). lucide-react ships no tag data, so this is a small hand-kept map (~11 KB, in the
 * library's own lazy chunk) of the concepts people actually put on a board. Each row is
 * [words, icons]: a query that equals or starts one of the words lists those icons, best first.
 * Names are the canonical Lucide 1.x names — the ones `icons` is keyed by, so "RotateCcwClock"
 * rather than its alias "History". One that a later Lucide renames is skipped by the library (it
 * only shows names that exist in the loaded set), never drawn wrong.
 */

const GROUPS: readonly (readonly [words: string, icons: string])[] = [
  [
    "money cash dollar revenue income profit budget salary earnings",
    "DollarSign Banknote Wallet Coins HandCoins PiggyBank CircleDollarSign BadgeDollarSign CreditCard",
  ],
  [
    "price pricing cost sale discount offer deal coupon percent",
    "Tag Tags BadgePercent Percent TicketPercent Receipt DollarSign",
  ],
  ["payment pay card checkout invoice bill receipt", "CreditCard Wallet Receipt ReceiptText Banknote HandCoins"],
  ["bank finance invest investment stock market", "Landmark PiggyBank ChartCandlestick Coins Banknote TrendingUp"],
  ["shop store cart ecommerce buy shopping order product", "ShoppingCart ShoppingBag Store Package Tag Barcode"],
  ["delivery shipping package box parcel", "Package Truck Box PackageCheck Boxes"],
  ["email mail inbox newsletter envelope", "Mail MailOpen Mails Inbox AtSign Send Newspaper"],
  [
    "message chat conversation dm text reply",
    "MessageCircle MessageSquare MessagesSquare MessageCircleMore MessageSquareText Send Reply",
  ],
  ["comment feedback review testimonial", "MessageSquareText MessageSquareQuote Quote Star ThumbsUp"],
  ["quote citation", "Quote MessageSquareQuote TextQuote"],
  ["phone call mobile contact", "Phone PhoneCall Smartphone Contact Voicemail"],
  ["user person profile account avatar member customer", "User UserRound CircleUser UserCheck UserPlus Contact IdCard"],
  ["people team group community audience followers", "Users UsersRound UserPlus Handshake Network"],
  ["home house homepage", "House HousePlus Building Building2"],
  ["settings gear config configure preferences options", "Settings Settings2 Cog SlidersHorizontal Wrench"],
  ["tool tools fix repair build", "Wrench Hammer Settings Construction PencilRuler"],
  ["search find magnifier lookup explore", "Search ScanSearch TextSearch Telescope Binoculars"],
  ["seo ranking rank serp keyword", "Search TrendingUp ChartNoAxesColumnIncreasing Trophy Medal Globe Key"],
  ["delete trash bin remove", "Trash2 Trash Eraser CircleX"],
  ["edit write pen pencil draft", "Pencil PenLine SquarePen NotebookPen PenTool Highlighter"],
  ["add plus new create", "Plus CirclePlus SquarePlus FilePlus"],
  ["close cancel wrong no cross", "X CircleX SquareX Ban ThumbsDown"],
  [
    "done check tick complete yes ok approved success",
    "Check CircleCheck CircleCheckBig SquareCheck BadgeCheck ListChecks",
  ],
  ["warning alert caution danger error risk problem", "TriangleAlert CircleAlert OctagonAlert ShieldAlert Siren Bug"],
  [
    "info information help question faq support",
    "Info CircleQuestionMark BadgeInfo LifeBuoy MessageCircleQuestionMark Headset",
  ],
  ["idea insight tip brainstorm", "Lightbulb Sparkles Brain Zap Puzzle"],
  ["ai magic smart assistant automation", "Sparkles Bot BrainCircuit WandSparkles Cpu Sparkle"],
  ["robot bot", "Bot BotMessageSquare Cpu"],
  ["brain think mind thinking", "Brain BrainCircuit BrainCog Lightbulb"],
  [
    "growth increase grow up trend trending improve",
    "TrendingUp ChartNoAxesColumnIncreasing ChartLine Rocket ArrowUpRight Sprout",
  ],
  ["decline decrease drop down loss fall", "TrendingDown ChartNoAxesColumnDecreasing ArrowDownRight ChartLine"],
  [
    "chart graph analytics stats statistics metrics data report dashboard kpi",
    "ChartColumn ChartLine ChartPie ChartBar ChartArea ChartSpline Activity Gauge LayoutDashboard",
  ],
  ["website web internet online site browser world global", "Globe Earth Link Monitor AppWindow Compass"],
  ["link url hyperlink backlink", "Link Link2 ExternalLink Unlink Anchor"],
  ["code developer dev programming html script", "Code CodeXml Braces Terminal SquareTerminal FileCode GitBranch"],
  ["bug issue debug", "Bug BugOff CircleAlert"],
  ["api webhook integration plugin extension connect", "Webhook Plug Puzzle Blocks Cable Braces"],
  ["security secure privacy protect safe shield", "Shield ShieldCheck Lock LockKeyhole FingerprintPattern KeyRound"],
  ["lock password login key access", "Lock LockKeyhole LockOpen Key KeyRound FingerprintPattern"],
  ["time clock hour minute deadline due timer", "Clock Timer AlarmClock Hourglass CalendarClock RotateCcwClock"],
  [
    "calendar date schedule event day week month plan planner",
    "Calendar CalendarDays CalendarCheck CalendarRange CalendarClock CalendarPlus",
  ],
  ["task todo checklist list", "ListTodo ListChecks SquareCheck ClipboardList ClipboardCheck List"],
  ["goal target aim objective focus", "Target Goal Crosshair Flag Trophy"],
  ["launch rocket ship release start kickoff", "Rocket Send Flag Play Zap"],
  ["milestone flag progress", "Flag Milestone FlagTriangleRight Signpost"],
  ["video film movie reel clip youtube", "Video Film Clapperboard Play CirclePlay MonitorPlay"],
  ["live stream streaming broadcast", "Radio RadioTower Cast Tv Video MicSignal"],
  ["photo image picture gallery", "Image Images Camera ImagePlus Aperture"],
  ["music audio sound song", "Music Headphones AudioLines Volume2 Disc3"],
  ["podcast mic microphone voice record", "Mic MicSignal MicVocal AudioLines Radio"],
  ["file document doc page pdf", "File FileText Files FileCheck ScrollText Newspaper"],
  ["folder directory", "Folder FolderOpen Folders FolderPlus Archive"],
  ["blog article post content writing copy", "PenLine FileText Newspaper NotebookPen Rss BookOpen"],
  ["news rss feed", "Newspaper Rss Radio"],
  ["download save export", "Download CloudDownload ArrowDownToLine Save HardDriveDownload"],
  ["upload import", "Upload CloudUpload ArrowUpFromLine Import"],
  ["share send forward repost retweet", "Share Share2 Forward Send Repeat2"],
  ["like love favourite favorite heart", "Heart ThumbsUp Star HeartHandshake"],
  ["dislike unlike sad", "ThumbsDown HeartCrack Frown"],
  ["happy smile emoji face mood", "Smile Laugh SmilePlus Meh Frown Angry"],
  ["social network share", "Share2 Users Network AtSign Hash MessagesSquare"],
  ["hashtag hash", "Hash Tag Tags"],
  ["mention at", "AtSign"],
  ["notification bell reminder alert", "Bell BellRing BellDot AlarmClock"],
  ["location map place pin address local", "MapPin Map MapPinned Navigation Compass Locate"],
  ["direction navigate route path", "Navigation Compass Signpost Route Milestone Waypoints"],
  ["workflow process flow diagram steps", "Workflow Network GitFork Split Route Waypoints"],
  ["star rating stars", "Star StarHalf Sparkles Award"],
  ["award win winner prize trophy achievement badge best", "Trophy Award Medal Crown BadgeCheck Star"],
  ["premium vip pro gem", "Crown Gem Diamond BadgeCheck Sparkles"],
  ["gift present bonus giveaway", "Gift PartyPopper Ticket"],
  ["party celebrate celebration birthday", "PartyPopper Cake Gift Sparkles"],
  ["fire hot popular viral", "Flame TrendingUp Zap Star"],
  ["fast speed quick power energy lightning", "Zap Gauge Rocket Timer BatteryCharging"],
  ["education learn school course study lesson", "GraduationCap BookOpen School Library NotebookPen Presentation"],
  ["book read library", "Book BookOpen Library BookMarked NotebookText"],
  ["work business office job company career", "Briefcase Building Building2 Landmark Factory Handshake"],
  ["meeting presentation webinar", "Presentation Users Video Calendar Projector"],
  ["deal partner partnership agreement contract", "Handshake HeartHandshake Signature FileText"],
  ["health medical doctor fitness", "HeartPulse Stethoscope Pill Hospital Activity Dumbbell"],
  ["food eat restaurant meal", "Utensils UtensilsCrossed Pizza Sandwich ChefHat Apple"],
  ["drink coffee tea", "Coffee CupSoda Wine Beer GlassWater"],
  ["travel flight plane trip holiday vacation", "Plane PlaneTakeoff Luggage Map Ticket Hotel"],
  ["car transport vehicle drive", "Car Bus Bike TrainFront Truck"],
  ["game gaming play fun", "Gamepad2 Dices Puzzle Joystick Trophy"],
  ["nature plant tree eco green leaf environment", "Leaf Sprout TreePine TreeDeciduous Flower Recycle"],
  ["animal pet dog cat", "Dog Cat PawPrint Bird Fish Rabbit"],
  ["science lab research experiment", "FlaskConical Atom Microscope TestTube Dna"],
  ["weather sun rain cloud snow", "Sun Cloud CloudRain CloudSun Snowflake Umbrella Wind"],
  ["night dark moon evening", "Moon MoonStar Sparkles"],
  ["cloud storage server database hosting", "Cloud Database Server HardDrive CloudUpload"],
  ["device computer laptop desktop screen", "Laptop Monitor Smartphone Tablet Tv Keyboard"],
  ["wifi signal connection wireless", "Wifi Signal Bluetooth Router Antenna"],
  ["battery power charge plug", "Battery BatteryCharging BatteryFull Plug Power"],
  ["refresh reload sync update repeat loop", "RefreshCw RotateCw RotateCcw Repeat RefreshCcw Infinity"],
  ["undo back previous return", "Undo2 ArrowLeft ChevronLeft CornerUpLeft"],
  ["next forward continue", "ArrowRight ChevronRight Redo2 MoveRight StepForward"],
  ["play pause stop media", "Play Pause Square CirclePlay CirclePause SkipForward"],
  ["text font typography type heading", "Type Heading TextCursor Pilcrow CaseSensitive Bold"],
  ["layout grid template wireframe", "LayoutDashboard LayoutGrid LayoutTemplate Grid3x3 Columns2 PanelLeft"],
  ["table spreadsheet sheet rows", "Table Sheet Table2 Grid3x3"],
  ["filter sort funnel conversion", "Funnel ListFilter ArrowUpDown SlidersHorizontal Magnet"],
  [
    "marketing campaign announce announcement promote megaphone ads advertising",
    "Megaphone Target Magnet BadgePercent Radio",
  ],
  ["view eye see visible visibility watch", "Eye ScanEye View EyeOff"],
  ["hide hidden invisible private", "EyeOff Lock"],
  ["bookmark save later", "Bookmark BookmarkCheck BookmarkPlus Save Archive"],
  ["pin pinned", "Pin MapPin"],
  ["attachment attach clip", "Paperclip Link"],
  ["print printer", "Printer"],
  ["hand wave hello hi", "Hand HandMetal HandHeart Handshake"],
  ["note sticky memo", "StickyNote NotebookPen NotepadText"],
  ["number count math calculator", "Hash Calculator Sigma Percent"],
  ["language translate translation", "Languages Globe"],
  ["accessibility a11y", "Accessibility Eye Ear"],
];

const INDEX: [word: string, icons: string[]][] = GROUPS.flatMap(([words, icons]) => {
  const list = icons.split(" ");
  return words.split(" ").map((w) => [w, list] as [string, string[]]);
});

/**
 * Icon names the synonyms suggest for a query: `exact` from words the query equals ("money"),
 * `related` from words it only starts ("mon" → money), from two letters so "c" does not drag in half
 * the map. Kept apart because the library ranks them differently: an exact concept is as good as a
 * name match, a prefix is a guess. Deduplicated; may include names the loaded set lacks.
 */
export function lucideSynonyms(query: string): { exact: string[]; related: string[] } {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return { exact: [], related: [] };
  const exact = new Set<string>();
  const related = new Set<string>();
  for (const [word, icons] of INDEX) {
    if (word === q) icons.forEach((n) => exact.add(n));
    else if (word.startsWith(q)) icons.forEach((n) => related.add(n));
  }
  return { exact: [...exact], related: [...related].filter((n) => !exact.has(n)) };
}
