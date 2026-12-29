/**
 * The carousel templates that come with the app. Each is a look to generate in: `imagePrompt` describes the cover,
 * `bodyPrompt` the inner slides. The pictures in public/carousel-refs/<id>/ show that look. They're drawn from
 * scripts/carousel-templates, whose README says how to add one.
 *
 * Templates a user adds are kept in templates-store.ts and have the same shape.
 *
 * Pure data, safe to import on client or server.
 */

import type { CarouselTemplate } from "./types";

/** The kinds of design a template can be. Adding your own slides picks the closest one. */
export const CAROUSEL_PRESETS = [
  "bold-editorial", "dark-luxe", "gradient-pop", "soft-pastel", "brand-wave", "cheatsheet-grid",
  "creator-photo", "mono-tech", "magazine-serif", "neo-brutalist", "y2k-3d", "minimal-mono",
] as const;

/**
 * `slides` is how many pictures the template has, its cover included. In `colors` the background comes first. `style`
 * also picks the font of the draft slides (preset-style.ts): the words serif, mono and condensed each mean something there.
 */
type BuiltIn = Omit<CarouselTemplate, "cover" | "custom" | "bodyPrompt"> & { bodyPrompt: string };

const BUILT_IN: BuiltIn[] = [
  {
    id: "bold-editorial-notes", name: "Red pen", slides: 4, preset: "bold-editorial",
    topic: "Editing advice, one rule per slide", hook: "Cut a third. Then read it again.",
    style: "heavy black type on off-white with red pen marks", colors: ["#F5F1E8", "#15130F", "#E4412B"],
    imagePrompt: "A flat off-white paper background with no texture. The headline is set in an extra-heavy black grotesque, tightly spaced and left-aligned, on four or five short lines that fill most of the slide. One word is underlined with a single rough stroke of red marker. A thin black rule runs along the top with a small label at its left and the page number at its right, and a short supporting line sits at the bottom left beside a simple black arrow.",
    bodyPrompt: "The same off-white paper, thin top rule and black grotesque type. Either one enormous red numeral stands above a bold two-line heading and a short paragraph, or the slide is a list of short statements separated by full-width black rules, with small red labels. Red hand-drawn arrows, circles and strike-through lines act as an editor's corrections. Leave plenty of empty paper around the text.",
  },
  {
    id: "headline-block", name: "Brick type", slides: 4, preset: "bold-editorial",
    topic: "A direct instruction with three steps", hook: "Stop guessing what to write",
    style: "condensed black capitals on yellow", colors: ["#FFC629", "#111111", "#FFFFFF"],
    imagePrompt: "A solid warm yellow poster. The headline is in very heavy black capitals, each line stretched or squeezed to run exactly from the left margin to the right margin, so the lines have different heights and stack like bricks. One line is reversed: yellow letters inside a full-width black bar. A black rule and one short sentence close the slide at the bottom, and a thick black arrow points right.",
    bodyPrompt: "Two flat blocks of colour, black and yellow, divide the slide horizontally. The black block holds a short heading in full-width capitals, in white and yellow. The yellow block holds either one bold sentence with a short paragraph, or three numbered rows separated by thick black rules. No pictures and no shading: only type, bars and rules.",
  },
  {
    id: "side-by-side", name: "Side by side", slides: 4, preset: "bold-editorial",
    topic: "Two options compared fairly", hook: "Blog post or sales page?",
    style: "split page in deep green and pale sage", colors: ["#EFF3EA", "#12322A", "#2FB574", "#FF7F50"],
    imagePrompt: "The slide is split down the middle into two equal vertical halves, deep green on the left and pale sage on the right. Each half has a simple outlined icon of the thing it stands for, with a bold two-word name underneath and one short line at the bottom. A solid coral circle with a small word inside sits on the dividing line between the icons. The two halves mirror each other exactly.",
    bodyPrompt: "A pale sage background with deep green type. Build a clean comparison table: the points on the left, two narrow columns on the right, thin rules between the rows, with green ticks and coral crosses. For a slide with more words, split it into an upper green half and a lower sage half, each with a small rounded label, a bold two-line heading and one sentence.",
  },
  {
    id: "arch-portrait", name: "Arch portrait", slides: 4, preset: "creator-photo",
    topic: "Personal lessons from working alone", hook: "What I'd tell me in week one",
    style: "warm sand and terracotta with an arched portrait", colors: ["#F2E6D8", "#2B1A13", "#C4532F", "#E9B794"],
    imagePrompt: "A warm sand background with a tall terracotta arch, like a window, in the upper right. A single friendly person is shown from the chest up inside the arch, facing forward, softly lit, in plain clothes. The headline is in heavy dark brown type across the lower part of the slide, on three short left-aligned lines. A small caption sits in the empty top-left corner and a thin terracotta arrow in the bottom-right corner.",
    bodyPrompt: "The same sand, terracotta and dark brown. Either a large half-circle of sand rises from the bottom of a terracotta slide and holds a short centred paragraph under a bold heading, or a daily list is laid out in rows with terracotta times on the left, thin rules between them and a small arched portrait in the top-right corner. Calm spacing, no other decoration.",
  },
  {
    id: "speaker-card", name: "Speaker card", slides: 4, preset: "creator-photo",
    topic: "Questions from readers, answered", hook: "Ask me about your first 100 readers",
    style: "deep teal with a round portrait and speech bubbles", colors: ["#0F3D3E", "#F6F0E2", "#FF8562", "#9FD8C4"],
    imagePrompt: "A deep teal background. A large round portrait of one person on a flat mint circle is cropped by the bottom-right corner. The headline is in heavy cream type at the top left on three lines. A small cream speech bubble with a short sentence points towards the person, and a coral arrow sits in the bottom-left corner.",
    bodyPrompt: "A conversation in speech bubbles: the question in a cream bubble on the left, the answers in coral bubbles on the right, all with large rounded corners and one square corner pointing at the speaker. A tiny round portrait sits at the bottom left. Other slides swap to a cream background with a bold teal question, a simple grid of rounded blocks as an illustration, and a two-line answer.",
  },
  {
    id: "serif-journal", name: "Serif journal", slides: 4, preset: "magazine-serif",
    topic: "A short essay on writing openings", hook: "The quiet power of a good first sentence",
    style: "classic serif page in cream with brick red", colors: ["#FAF5EA", "#211C17", "#9A2F22"],
    imagePrompt: "A cream page laid out like the opening page of a printed literary journal. A thin rule runs across the top with a small italic running title at the left and an issue number at the right. The headline is a large, light, centred serif on four lines, with the key phrase in brick-red italics. Under it are a small ornamental divider, one centred sentence and another thin rule at the foot.",
    bodyPrompt: "The same cream page, thin rules and small italic running title. A left-aligned serif heading stands above two narrow columns of text with a hairline between them, the first paragraph opening with a large brick-red initial. Alternatively, a full brick-red slide carries one large cream quotation, or a contents list uses italic red numerals and thin rules. Traditional book typography, nothing playful.",
  },
  {
    id: "plum-feature", name: "Plum feature", slides: 4, preset: "magazine-serif",
    topic: "A slower way to publish", hook: "Slow content",
    style: "very large italic serif on plum with an apricot sun", colors: ["#43162F", "#F6E7D8", "#EFA77B", "#A84F43"],
    imagePrompt: "A deep plum background with a large flat apricot sun setting behind a darker band at the bottom. Two lower-case words in an enormous light italic serif, cream coloured, fill the upper half and sit close together. In the dark band there is one short sentence in a small plain typeface, and a smaller apricot line below it. Still, quiet and elegant.",
    bodyPrompt: "Plum, cream and apricot only. A narrow apricot column on the left holds a serif numeral and a flat illustration of a vase with two leaves, while the wide plum side holds an italic serif heading and two short paragraphs. List slides are plum with thin cream rules, italic apricot words on the left and plain cream text on the right.",
  },
  {
    id: "pastel-cards", name: "Pastel cards", slides: 4, preset: "soft-pastel",
    topic: "A gentle weekly routine", hook: "A calmer content week",
    style: "lavender, peach and mint with rounded cards", colors: ["#EDE7FB", "#35285E", "#FFD0B8", "#C5EBD9", "#FFEDA6"],
    imagePrompt: "A pale lavender background with three large, soft, rounded shapes in peach, mint and butter yellow drifting in from the edges. A white card with very round corners sits in the middle and holds a friendly, heavy, dark violet headline on three lines with one short sentence under it. A round violet button with a white arrow is in the bottom-right corner. No outlines and no shadows.",
    bodyPrompt: "The same lavender background. Stack three wide cards with very round corners, one peach, one mint, one yellow, each with a simple solid violet icon on the left, a bold short title and one line of text. A calendar slide uses a white card filled with small rounded squares in the same colours and violet ticks. Soft, airy and evenly spaced.",
  },
  {
    id: "paper-cutouts", name: "Paper cutouts", slides: 4, preset: "soft-pastel",
    topic: "One idea that grows into many", hook: "Grow ten pages from one idea",
    style: "cut paper leaves in sage, blush and butter", colors: ["#E3ECD9", "#2E4A38", "#F3B7A4", "#F6D98B", "#8FB08A"],
    imagePrompt: "A scene made from cut paper, seen from straight above: big simple leaves in sage, blush and butter yellow enter from the top corners, and two layered paper hills roll along the bottom, each layer casting a small soft shadow. The background is a pale sage green. A heavy, dark green, left-aligned headline on three lines sits in the open space in the middle with one short sentence below.",
    bodyPrompt: "The same cut-paper style on cream or pale sage. Show growth or connection: four rows with a paper plant that gets taller from row to row beside a bold word and a sentence, or a dark green oval in the centre joined by curved lines to four coloured paper pills. Dark green type, soft shadows only under the paper pieces.",
  },
  {
    id: "loud-stickers", name: "Loud stickers", slides: 4, preset: "neo-brutalist",
    topic: "Better words for buttons", hook: "Your button is boring",
    style: "thick outlines and hard shadows on bright yellow", colors: ["#FFE14D", "#111111", "#FF6B9E", "#3D9BFF", "#7BE495"],
    imagePrompt: "A bright yellow background. Each word or pair of words of the headline sits on its own rectangle, one white, one pink, one blue, with a thick black outline and a hard black shadow offset to the lower right. The rectangles overlap slightly and are tilted a few degrees in different directions. A green zigzag sticker with two small words sits in the top-right corner. Flat colours only, no gradients.",
    bodyPrompt: "A flat white, blue or pink background with a heavy black heading at the top left. Below it is one large box with a thick black outline and a hard offset shadow, split by black lines into four rows, each with a bold cross or tick and a few words. It may look like a simple browser window with three coloured dots. One short bold sentence closes the slide.",
  },
  {
    id: "quiet-mono", name: "Quiet mono", slides: 4, preset: "minimal-mono",
    topic: "Doing less on each page", hook: "One page. One job.",
    style: "black on white with one black dot and lots of space", colors: ["#FAFAFA", "#121212", "#77777A"],
    imagePrompt: "An almost empty white slide. One solid black circle floats in the upper right. The headline is in medium-weight black type, large but not heavy, on two short lines in the lower left, with one grey sentence under it. A tiny grey label and a page number sit on the bottom margin. No other shapes, no colour, no texture.",
    bodyPrompt: "The same white slide with the black circle shrunk to a small dot in a corner. A medium-weight black heading and one or two short sentences are set well apart, or a two-column list has grey words on the left, black text on the right and hairline rules between the rows. At least half of the slide stays empty.",
  },
  {
    id: "one-line", name: "One line", slides: 4, preset: "minimal-mono",
    topic: "How visitors move through a site", hook: "Follow a visitor home",
    style: "one continuous black line with orange dots", colors: ["#EDEBE4", "#1B1B1B", "#FF5A1F"],
    imagePrompt: "A light warm grey background. A single continuous black line of even thickness starts at an orange dot in the lower left, loops over itself in a loose tangle, then straightens and runs off the right edge at about two thirds of the height. The headline is in bold black type at the top left on three short lines, and one small sentence sits at the bottom left. Nothing else on the slide.",
    bodyPrompt: "The same black line enters from the left edge, draws a simple diagram such as a hill and a valley or a flight of steps, and leaves at the right edge at the same height. Orange dots mark the important points, each with a few small bold words beside it. A bold two-line heading and one sentence sit above the line, with empty space around everything.",
  },
  {
    id: "brand-ribbon", name: "Brand ribbon", slides: 4, preset: "brand-wave",
    topic: "A welcome series in four emails", hook: "From first click to regular",
    style: "flowing ribbons in deep teal, coral and mint", colors: ["#F4FBF8", "#083640", "#FF8A5B", "#7ED3C4", "#0D4F5C"],
    imagePrompt: "The upper part of the slide is deep teal and the lower part almost white, divided by two wide ribbons, one mint and one coral, that flow side by side in a smooth wave from the left edge to the right edge. The headline is in heavy white type at the top left on three lines with a short sentence under it. A teal arrow sits in the bottom-right corner. Flat colour, clean curves.",
    bodyPrompt: "An almost white slide crossed by the same two ribbons, which enter where they left the slide before and swoop up or down. The text sits in the open space on either side of them and never on top of them: a teal numbered circle with a bold heading and a sentence, or a short list with numbered circles. On the last slide the coral ribbon widens until it fills the background.",
  },
  {
    id: "glossy-bubbles", name: "Bubbles", slides: 3, preset: "y2k-3d",
    topic: "Using colour on a website", hook: "Pick a colour, keep it",
    style: "shiny 3d bubbles and jelly buttons on a pastel sky", colors: ["#DDE0FF", "#1D1550", "#FF6FC2", "#5FDDDC", "#C6EE4E"],
    imagePrompt: "A smooth pastel gradient from pale blue through lilac to pink. Shiny three-dimensional balls in hot pink, aqua, violet blue and lime float around the edges with bright highlights and soft shadows, some cropped by the frame. A four-pointed chrome star shines near the top. The headline is in very heavy dark indigo type on three lines, and a glossy white pill at the bottom right holds a few words.",
    bodyPrompt: "The same pastel gradient with one or two glossy balls in the corners. The points sit on wide jelly-like pills in pink, aqua and lime with a bright shine along the top, stacked with even gaps. Another layout is a frosted white panel with a simple picture of a web page and one pink jelly button. Dark indigo text, playful and polished.",
  },
  {
    id: "terminal-notes", name: "Terminal notes", slides: 4, preset: "mono-tech",
    topic: "Reading a server log", hook: "Who read your site while you slept?",
    style: "monospaced green text in a dark terminal window", colors: ["#0D1311", "#D6F2E1", "#4ADE80", "#F5B84B"],
    imagePrompt: "A nearly black green background filled by one large terminal window with rounded corners, a thin border and three small coloured dots in its title bar. A short green command line sits at the top, and the headline follows in large, bold, pale green monospaced type on four lines, ending with a solid green block cursor. A dim comment line closes the window at the bottom. No glow and no scan lines.",
    bodyPrompt: "The same terminal window and monospaced type. Show rows of log-like text in dim green with one row highlighted by a green band, followed by a small two-column list with green labels. Another layout has large coloured codes on the left in amber, white, red and green, short explanations on the right and dashed rules between the rows. Everything lines up to a strict character grid.",
  },
  {
    id: "blueprint-plan", name: "Blueprint plan", slides: 4, preset: "mono-tech",
    topic: "The parts of a useful page", hook: "How to build a page that answers",
    style: "white technical drawing on blue squared paper", colors: ["#153F94", "#FFFFFF", "#FFD84D", "#A9C8FF"],
    imagePrompt: "Strong blue squared paper with a faint fine grid and a slightly brighter coarse grid. The headline is in heavy white type at the top left on three lines. Below it is a precise white line drawing of the subject with even strokes, a pale blue measuring line with end marks beside it and a tiny monospaced label. A white rule at the foot carries a plan title on the left and the sheet number on the right.",
    bodyPrompt: "The same blue squared paper and foot rule. A white line drawing of the subject has round yellow markers numbered in black or blue, and a list below or beside it explains each number in a short sentence. Solid, dashed and yellow outlines separate the parts, joined to their notes by thin pale lines. It should read like a page from a set of building plans.",
  },
  {
    id: "midnight-gold", name: "Midnight gold", slides: 4, preset: "dark-luxe",
    topic: "Raising prices politely", hook: "Raise your prices quietly",
    style: "thin gold lines and light type on near-black", colors: ["#100E0B", "#F3EADB", "#D8B068"],
    imagePrompt: "A warm near-black background inside a thin gold frame. The upper half holds a fan of evenly spaced gold half-circles rising from a small solid gold disc on a horizontal gold line. Below, the headline is centred in large, light, cream type on two lines, with one word in gold, and a single small sentence follows. Very fine lines, wide margins, no shine and no texture.",
    bodyPrompt: "The same near-black slide and thin gold frame. A small gold label stands above a light cream heading, with either a short paragraph and a quotation under a gold rule, or four short points separated by faint gold rules, each with a gold title and a cream sentence. A quarter fan of gold arcs may sit in one corner. The final slide reverses to solid gold with black lines.",
  },
  {
    id: "sunset-fade", name: "Sunset fade", slides: 4, preset: "gradient-pop",
    topic: "Turning one video into a week of posts", hook: "One video, five posts",
    style: "huge white type on an orange to violet gradient", colors: ["#C2268F", "#FFFFFF", "#FF6A3D", "#4B1FA8"],
    imagePrompt: "A rich gradient that melts from warm orange in one corner through magenta to deep violet in the opposite corner, perfectly smooth. The headline is in enormous, extra-heavy white type with very tight spacing on four short lines down the left side. One simple white circle with an icon sits in the top-right corner, and a bold white arrow sits in the bottom-right corner beside a short sentence.",
    bodyPrompt: "The same gradient, turned so that the colours come from a different corner. A heavy white heading stands at the top left above one or two frosted, see-through panels with thin white borders and round corners, which hold a five-row schedule or a bold sentence with a line of explanation. The last slide may be white with the gradient inside the letters and a band of it along the bottom.",
  },
  {
    id: "aurora-numbers", name: "Aurora", slides: 4, preset: "gradient-pop",
    topic: "A weekly check of three figures", hook: "Three numbers for Monday morning",
    style: "very large white figures on midnight blue with a soft glow", colors: ["#0A0F2C", "#FFFFFF", "#2FE0BD", "#7A74FF"],
    imagePrompt: "A midnight blue background with two soft, blurred glows, one turquoise and one violet, like northern lights. The headline is in heavy white type at the top left on four lines. A very large numeral drawn only as a thin pale outline stands in the lower right. A short white sentence sits at the bottom left and a turquoise arrow at the bottom right.",
    bodyPrompt: "The same midnight blue with the glows moved to other corners. A small turquoise label names the figure, one enormous white number dominates the upper half, and two or three lines explain it. The lower half has one simple chart: a smooth line that shifts from violet to turquoise, a row of rounded bars with only the last one bright, or a grid of numbered squares with a highlighted range.",
  },
  {
    id: "cheat-sheet", name: "Cheat sheet", slides: 3, preset: "cheatsheet-grid",
    topic: "Page titles at a glance", hook: "Page title cheat sheet",
    style: "strict grid of small blocks in blue, navy and yellow", colors: ["#FFFFFF", "#14213D", "#2F62E8", "#F9C846", "#EDF2FC"],
    imagePrompt: "A strong blue background. The top third is a neat grid of eight rounded squares in yellow, navy, white and lighter blue, each with one large letter or sign. The headline is in very heavy white type on two lines below the grid with one sentence under it, and a yellow label with navy text sits at the bottom left. Even gaps, exact alignment, flat colour.",
    bodyPrompt: "A white reference card with a navy header bar that holds a short white title and a yellow numbered square. Below it is a strict grid, either two columns by four rows of pale blue blocks with a bold word and an example in each, or one column of short rows with blue ticks and red crosses. One or two blocks are solid blue or yellow for emphasis, and a navy box at the bottom gives one measurement as a bar.",
  },
];

/** A built-in template's slides in order: the cover, then its inner slides. */
const pictures = (id: string, count: number) => Array.from({ length: count }, (_, i) => `/carousel-refs/${id}/${i ? String(i).padStart(2, "0") : "cover"}.webp`);

export const CAROUSEL_TEMPLATES: CarouselTemplate[] = BUILT_IN.map((t) => ({ ...t, cover: pictures(t.id, 1)[0] }));

const BY_ID = new Map(CAROUSEL_TEMPLATES.map((t) => [t.id, t]));

/** Null for a template the user added, and for ones that no longer exist: a saved carousel keeps its template's id. */
export function builtInTemplate(id: string | null | undefined): CarouselTemplate | null {
  return (id && BY_ID.get(id)) || null;
}

/** Null when it isn't a built-in template. */
export function builtInSlides(id: string): string[] | null {
  const template = builtInTemplate(id);
  return template && pictures(id, template.slides);
}
