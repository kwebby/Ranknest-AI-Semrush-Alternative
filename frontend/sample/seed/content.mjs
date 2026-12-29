/** The words the demo is filled with: canvases, notes, tables and posts for a made-up outdoor shop. No real people, brands or sites. */
export const MAIN = "sc-domain:example.com", SHOP = "https://shop.example.com/", BLOG = "https://blog.example.com/";

const source = (url, title) => ({ url, title });
const research = (topic, sources, entities, headings, gaps, questions, wordTarget) => ({
  topic, depth: "deep",
  digest: { sources, aiTakes: [], entities, commonHeadings: headings, gaps, questions, wordTarget, headingTarget: headings.length + gaps.length },
});


/**
 * AI Flow's canvases, oldest last. `hours` is how long ago each was saved. Fact-checking one finds pages that agree or
 * disagree with it, from hosts/ai/field-notes.ts. A test keeps the two together.
 */
export const FLOWS = [
  {
    key: "trail-shoes", outline: true, post: "fmt_x", name: "Trail running shoes guide", property: MAIN, hours: 2,
    research: research("best trail running shoes",
      [source("https://trailreview.example/trail-shoes", "Trail shoes, tested"), source("https://runlab.example/guides/grip", "How trail shoe grip works"), source("https://peakgear.example/shoes/trail", "Choosing a trail shoe")],
      ["lug depth", "rock plate", "heel drop", "toe box", "wet grip", "cushioning"],
      ["How we tested", "Best for mud", "Best for rock", "How to choose a size"],
      ["Grip after 300 miles", "Which lugs suit which ground"],
      ["How long do trail running shoes last?", "Can you run on roads in trail shoes?", "Should trail shoes be a size bigger?"], 1600),
    brief: `# Brief: best trail running shoes\n\n**Reader:** someone buying their first or second pair, who runs on mixed ground.\n\n**Promise:** choose by the ground you run on, not by the newest model.\n\n## Must cover\n- Lug depth for mud, gravel and rock\n- Fit, with room for toes on long descents\n- What changes after 300 miles\n\n## Leave out\n- Race-day shoes\n- Prices, which change too often`,
    piece: ["Article", "article", `# How to choose trail running shoes\n\nThe right trail shoe depends on the ground under it. A shoe that holds well in soft mud can feel unsteady on hard rock, and the reverse is just as true.\n\n## Start with the ground\n\n- **Mud and wet grass:** look for deep lugs, 5 mm or more, with wide gaps so mud falls out.\n- **Gravel and forest paths:** lugs of 3 to 4 mm are enough, and they last longer.\n- **Rock:** choose softer rubber and a flatter sole, with a plate to protect your feet.\n\n## Check the fit on a slope\n\nStand facing down a slope. If your toes touch the front, go up half a size. Feet swell on long runs, so try shoes on later in the day.\n\n## Know when to replace them\n\nMost pairs lose their grip before their cushioning. When the lugs under the ball of your foot are about half their first height, keep that pair for dry paths.\n\n## Questions people ask\n\n**Can you run on roads in trail shoes?** Yes, for short stretches. Roads wear soft lugs down quickly.`],
    social: ["LinkedIn post", "linkedin", `Choosing trail shoes? Start with the ground, not the shoe.\n\nMud needs deep lugs with wide gaps.\nGravel needs shorter lugs that last.\nRock needs soft rubber and a plate.\n\nThen stand facing down a slope. If your toes touch the front, go up half a size.`],
    notes: ["Ask the shop team for photos of a worn sole beside a new one.", "Link to the boots or trail runners guide from the section on rock."],
  },
  {
    key: "camping-stove", post: "fmt_instagram", name: "Camping stove guide update", property: MAIN, hours: 26,
    research: research("best camping stove",
      [source("https://campnotes.example/stoves", "Camping stoves compared"), source("https://peakgear.example/stoves/fuel", "Stove fuel types")],
      ["canister", "boil time", "simmer", "windshield", "fuel weight"],
      ["Stove types", "Fuel", "Wind", "Cooking for a group"],
      ["How cold weather changes boil time", "How much fuel a weekend takes"],
      ["How much gas do I need for two nights?", "Do canister stoves work below freezing?"], 1300),
    brief: `# Update brief: camping stove guide\n\nThe page gets plenty of views in search but few clicks. The title promises a list, but readers are trying to choose a type.\n\n## Changes\n1. Start with a short table: solo, pair, group\n2. Add fuel needed for one, two and four nights\n3. Explain wind before boil times\n4. Rewrite the title around choosing`,
    piece: ["Article", "article", `# How to choose a camping stove\n\n| Trip | Stove type | Why |\n| --- | --- | --- |\n| Solo, fast | Small canister stove | Light, and quick to light |\n| Two people | Canister stove with a wide burner | Simmers without burning food |\n| Group | Two-burner stove | Cooks two pots at once |\n\n## Plan for wind first\n\nWind costs more fuel than cold does. Cook behind a rock or a pack, and never wrap a windshield around a canister, because it can overheat.\n\n## How much fuel to take\n\nAllow about 25 g of gas per person each day for hot drinks and one cooked meal. Take more if you need to melt snow.\n\n## In the cold\n\nGas pressure drops as it gets colder. Keep the canister inside your jacket until you need it.`],
    notes: ["The table must fit on a phone.", "Check the fuel numbers against the shop's own test."],
  },
  {
    key: "waterproof-tent", outline: true, post: "fmt_instagram", name: "Waterproof a tent, refreshed", property: MAIN, hours: 120,
    research: research("how to waterproof a tent",
      [source("https://campnotes.example/tent-care", "Looking after a tent"), source("https://trailreview.example/tents/seams", "How to seal tent seams")],
      ["seam sealer", "flysheet", "groundsheet", "reproofing spray"],
      ["What you need", "Clean the tent", "Seal the seams", "Reproof the fabric", "Test it"],
      ["How long each step takes to dry"],
      ["How often should you reproof a tent?", "Can you waterproof a tent in the rain?"], 1100),
    brief: `# Refresh: how to waterproof a tent\n\n- Put the four steps near the top, with drying times\n- Answer "how often" in the first paragraph\n- Add a photo of a seam that needs sealing`,
    piece: ["How-to", "how-to", `# How to waterproof a tent in four steps\n\nReproof a tent about once a year, or when water soaks in instead of forming drops.\n\n1. **Clean it.** Use cool water and a soft sponge. Don't use detergent, because it removes the coating.\n2. **Seal the seams.** Brush a thin line of sealer along the inside seams. Leave it to dry overnight.\n3. **Reproof the fabric.** Spray the outside evenly while it's damp, then wipe off any extra after a few minutes.\n4. **Test it.** Once it's dry, pitch the tent and pour water over it. Check every seam from inside.\n\nAlways store a tent dry. Mildew does more damage than rain.`],
    notes: ["Reuse the four steps for the carousel."],
  },
  {
    key: "gift-guide", name: "Holiday gift guide", property: SHOP, hours: 192,
    research: research("gifts for hikers",
      [source("https://dayhikers.example/gifts", "Gifts hikers use"), source("https://peakgear.example/gifts", "Small gifts for outdoor people")],
      ["head torch", "merino socks", "insulated bottle", "repair kit"],
      ["Under 25", "Under 50", "Under 100", "For someone who has everything"],
      ["Gifts that don't need a size"],
      ["What do you buy a hiker who has everything?"], 900),
    brief: `# Brief: holiday gift guide\n\nSort by price, then by how often the gift gets used. Start with gifts that don't need a size. Link each one to its collection, never to a product that might sell out.`,
    piece: ["Product guide", "guide", `# Gifts hikers will use\n\n## Under 25\n- **A repair kit.** Tape, a needle and patches. Small, and useful for years.\n- **Warm socks.** Almost everyone needs another pair.\n\n## Under 50\n- **A head torch** that takes ordinary batteries, with a red light.\n- **An insulated bottle** for hot drinks at the top.\n\n## For someone who has everything\nOffer to pay for a repair or a reproof. It keeps favourite kit going for longer.`],
    notes: ["Check which collections will still have stock in the last week."],
  },
  {
    key: "down-synthetic", post: "fmt_x", name: "Down vs synthetic jacket update", property: MAIN, hours: 264,
    research: research("down vs synthetic jacket",
      [source("https://peakgear.example/jackets/insulation", "Down and synthetic insulation"), source("https://ridgeblog.example/wet-down", "What happens when down gets wet")],
      ["fill power", "warmth for weight", "drying time", "packed size"],
      ["Warmth", "Weight", "Wet weather", "Care", "Cost over time"],
      ["Which is better for stop-start days"],
      ["Is down or synthetic better in the rain?", "Can you wash a down jacket at home?"], 1200),
    brief: `# Update brief: down vs synthetic\n\nGive a clear answer first: down for cold and dry, synthetic for wet or stop-start days. Then explain why. Keep the comparison table, and cut the history section.`,
    piece: ["Comparison", "comparison", `# Down or synthetic: which jacket should you choose?\n\n**Choose down** for cold, dry days when weight matters. **Choose synthetic** for wet weather, or when you keep stopping and starting.\n\n| | Down | Synthetic |\n| --- | --- | --- |\n| Warmth for its weight | Higher | Lower |\n| When it's wet | Loses most of its warmth | Keeps some warmth |\n| Packed size | Smaller | Larger |\n| Washing | Needs care and a long, gentle dry | Simple |\n\n## Cost over time\n\nA well-kept down jacket can stay warm for many winters. Synthetic filling flattens sooner, especially if it's stored squashed in a bag.`],
    notes: ["Add the winter layering guide as a related link."],
  },
  {
    key: "day-hike", outline: true, name: "Day hike packing list", property: BLOG, hours: 384,
    research: research("day hike packing list",
      [source("https://dayhikers.example/packing", "What to pack for a day"), source("https://campnotes.example/daypack", "How to pack a day bag")],
      ["map", "layers", "water", "first aid", "head torch"],
      ["The essentials", "Clothing", "Food and water", "Safety"],
      ["What to leave at home"],
      ["How much water should I take on a day hike?"], 800),
    brief: `# Brief: day hike packing list\n\nA list people can save to their phones. Keep it to one screen for each section, and say why each thing is there.`,
    piece: ["Checklist", "checklist", `# Day hike packing list\n\n## Always\n- [ ] Map, and a way to use it without a signal\n- [ ] Waterproof jacket\n- [ ] One warm layer more than you expect to need\n- [ ] Head torch, even in summer\n- [ ] Small first aid kit\n\n## Food and water\n- [ ] About half a litre of water for each hour of walking\n- [ ] Lunch, and one extra snack\n\n## Leave at home\n- Cotton layers, which stay wet\n- Spare shoes`],
    notes: [],
  },
  {
    key: "sleeping-bag", post: "fmt_instagram", name: "Sleeping bag care", property: MAIN, hours: 504,
    research: research("how to wash a sleeping bag",
      [source("https://campnotes.example/sleeping-bag-care", "Looking after a sleeping bag")],
      ["front-loading washer", "down wash", "tumble dry", "storage sack"],
      ["Before you wash", "Wash", "Dry", "Store"],
      ["How to tell when it's fully dry"],
      ["How often should you wash a sleeping bag?"], 900),
    brief: `# Brief: sleeping bag care\n\nMost damage happens while drying or storing the bag, so give those steps the most space.`,
    piece: ["How-to", "how-to", `# How to wash a sleeping bag\n\nWash a sleeping bag only when it smells or has lost its loft. Air it after each trip instead.\n\n1. Close the zips and turn the bag inside out.\n2. Use a large front-loading machine on a gentle cycle, with a wash made for the filling.\n3. Rinse it twice.\n4. Dry it on low heat with two clean tennis balls. This can take several hours.\n5. Feel for lumps. If you find any, it isn't dry yet.\n\nStore it loose in a large cotton sack, never squashed.`],
    notes: ["Turn the steps into a six-part carousel."],
  },
  {
    key: "boots-runners", outline: true, name: "Boots vs trail runners", property: MAIN, hours: 672,
    research: research("hiking boots vs trail runners",
      [source("https://trailreview.example/boots-or-runners", "Boots or trail runners"), source("https://runlab.example/guides/ankles", "Ankles, boots and balance")],
      ["ankle support", "drying time", "pack weight", "break-in"],
      ["Comfort", "Support", "Wet ground", "Heavy packs"],
      ["How pack weight changes the answer"],
      ["Are trail runners good enough for hiking?"], 1100),
    brief: `# Brief: boots vs trail runners\n\nLet pack weight and ground decide. Don't say boots prevent injuries, because the evidence is mixed.`,
    piece: ["Comparison", "comparison", `# Hiking boots or trail runners?\n\nFor day hikes with a light pack, most people are more comfortable in trail runners. Boots are more useful with a heavy pack, in snow, or on rough ground without a path.\n\n## Wet ground\n\nTrail runners get wet sooner, but they also dry sooner. Waterproof boots keep water out until it comes over the top.\n\n## Comfort\n\nTrail runners need little breaking in. Wear new boots on several short walks before a long one.`],
    notes: ["Compare with the trail running shoes guide, so the two pages don't target the same search."],
  },
];

/** What each post format from Brand Voice is called on its card. */
const POSTS = { fmt_x: { name: "X / Twitter", platform: "x", type: "social_x" }, fmt_instagram: { name: "Instagram caption", platform: "instagram", type: "social_instagram" } };

/**
 * One canvas's items and links: the research, then the brief, then what was written from it, with notes below.
 * `made` is what the app itself made for it: { digest } from its research, { outline } and { post }. The outline
 * comes from the research, and the post comes from the finished piece.
 */
export function canvas(flow, made = {}) {
  const id = (name) => `${flow.key}-${name}`;
  const nodes = [
    { id: id("title"), type: "text", position: { x: 0, y: -90 }, data: { kind: "text", text: flow.name, color: "#111827", fontSize: 28, w: 520 } },
    { id: id("research"), type: "research", position: { x: 0, y: 0 }, data: { kind: "research", title: flow.research.topic, status: "ready", ...flow.research, ...(made.digest ? { digest: made.digest } : {}) } },
    { id: id("brief"), type: "content", position: { x: 460, y: 0 }, data: { kind: "content", title: `Brief: ${flow.research.topic}`, markdown: flow.brief, status: "ready", contentType: "brief", formatName: "Content brief" } },
    { id: id("piece"), type: "content", position: { x: 920, y: 0 }, data: { kind: "content", title: flow.piece[2].split("\n")[0].replace(/^# /, ""), markdown: flow.piece[2], status: "ready", contentType: flow.piece[1], formatName: flow.piece[0] } },
  ];
  const edges = [[id("research"), id("brief")], [id("brief"), id("piece")]];
  if (flow.social) {
    nodes.push({ id: id("social"), type: "content", position: { x: 1380, y: 0 }, data: { kind: "content", title: `${flow.social[0]}: ${flow.research.topic}`, markdown: flow.social[2], status: "ready", contentType: "social", formatName: flow.social[0], platform: flow.social[1] } });
    edges.push([id("piece"), id("social")]);
  }
  if (made.outline) {
    nodes.push({ id: id("outline"), type: "outline", position: { x: 0, y: 900 }, data: { kind: "outline", title: made.outline.topic, topic: made.outline.topic, sections: made.outline.sections, status: "ready" } });
    edges.push([id("research"), id("outline")]);
  }
  if (made.post) {
    const { name, platform, type } = POSTS[flow.post];
    nodes.push({ id: id("post"), type: "social", position: { x: 1380, y: flow.social ? 900 : 0 }, data: { kind: "social", title: made.post.title, markdown: made.post.markdown, status: "ready", formatId: flow.post, formatName: name, platform, contentType: type } });
    edges.push([id("piece"), id("post")]);
  }
  flow.notes.forEach((text, i) => nodes.push({ id: id(`note${i + 1}`), type: "sticky", position: { x: 460 + i * 230, y: 900 }, data: { kind: "sticky", text, fill: i ? "#bbf7d0" : "#fef08a", color: "#1f2937", w: 200, h: 170 } }));
  return { nodes, edges: edges.map(([from, to]) => ({ id: `${from}-${to}`, source: from, target: to })), viewport: { x: 60, y: 140, zoom: 0.6 } };
}

/** The Planner's notes: [name, days from today, time, colour, done, text]. */
export const DAY_NOTES = [
  ["audit-review", -27, "09:30", "blue", true, "**Audit review**\n\n- Fix the missing titles\n- Ask for the footer link to be changed"],
  ["tent-photos", -24, "11:00", "yellow", true, "Photos of tent seams for the waterproofing guide"],
  ["stove-test", -20, "14:00", "orange", true, "**Stove test day**\n\nBoil times, with and without wind"],
  ["links-pass", -17, "10:00", "green", true, "Add internal links from the gear pages to the guides"],
  ["gift-guide", -13, "09:00", "pink", true, "Gift guide: check stock, then publish"],
  ["kb-refresh", -10, "15:30", "purple", true, "Update the Knowledge Base after the new guides go live"],
  ["monthly-report", -6, "10:30", "blue", true, "**Monthly report**\n\n- Clicks against the month before\n- Pages losing traffic\n- Work for next month"],
  ["shoes-draft", -3, "13:00", "yellow", true, "Finish the first draft of the trail shoes guide"],
  ["shoes-review", 0, "10:00", "yellow", false, "Review the trail shoes guide with the shop team"],
  ["stove-title", 1, "09:30", "orange", false, "Rewrite the camping stove title and description"],
  ["pages-check", 3, "11:00", "blue", false, "Check the pages that aren't indexed"],
  ["carousel-week", 6, "14:00", "pink", false, "Plan next week's carousels"],
  ["winter-plan", 10, "10:00", "green", false, "**Winter plan**\n\n- Winter tents\n- Layering\n- Boot care"],
];

/** Library files that are tables: [key, days ago, title, column names, rows]. */
export const TABLES = [
  ["title-fixes", 34, "Titles to rewrite", ["Page", "Current title", "New title", "Done"], [
    ["/guides/camping-stoves", "Camping Stoves | Example Outdoors", "How to Choose a Camping Stove", true],
    ["/guides/winter-tents", "Winter Tents", "Winter Tents: What to Look For", false],
    ["/blog/camping-checklist", "Checklist", "Camping Checklist You Can Save", false],
    ["/gear/ultralight-backpacks", "Ultralight Backpacks | Shop", "Ultralight Backpacks Under 1 kg", true]]],
  ["content-calendar", 15, "Content calendar, winter", ["Week", "Page", "Type", "Owner"], [
    ["1", "Trail running shoes", "Guide", "Content team"], ["2", "Camping stoves", "Update", "Content team"],
    ["3", "Winter tents", "Guide", "Gear team"], ["4", "Sleeping bag care", "How-to", "Repair team"]]],
];


/** The name, colours and footer on report PDFs. */
export const BRAND_KIT = {
  v: 1, name: "Example Outdoors", logo: null, colors: ["#14532d", "#f59e0b", "#1f2937"], headingFont: "manrope", bodyFont: "inter",
  preparedBy: "Example Outdoors content team", contact: "hello@example.com", footer: "Example Outdoors, monthly search report", madeWith: false, pageSize: "A4", updatedAt: null,
};

/** Carousels: [title, slides, shape, days ago, topic, colours, how many slides have a picture]. */
export const CAROUSELS = [
  ["Down or synthetic?", 6, "4:5", 19, "How to choose between a down jacket and a synthetic jacket", ["#5b21b6", "#ede9fe", "#111827"], 2],
  ["What to pack for a day hike", 6, "1:1", 13, "What to pack for a day hike, and what to leave at home", ["#166534", "#dcfce7", "#111827"], 2],
  ["Trail shoes: read the sole", 5, "4:5", 5, "How to read a trail running shoe's sole to find the ground it suits", ["#14532d", "#f59e0b", "#ffffff"], 5],
];

/** Thumbnails: [title, days ago, text on the picture, background]. */
export const THUMBNAILS = [
  ["I waterproofed an old tent", 12, "DRY AGAIN", "A green tent in heavy rain at dusk, lit from inside, with no people and no logos"],
  ["Trail shoe soles, explained", 4, "READ THE SOLE", "A close view of a muddy trail shoe sole on a rock, warm morning light, with no people and no logos"],
];

/** AI Chat: [days ago, time, messages]. Chats from earlier days don't use the app's data, so nothing in them is newer than they are. */
export const CHATS = [
  [9, "11:45", ["Suggest five headlines for a guide to waterproofing a tent."]],
  [4, "14:10", ["How do I get cited in AI answers?"]],
  [1, "10:05", ["What are Core Web Vitals?"]],
  [0, null, ["How much traffic comes from AI assistants?"]],
  [0, null, ["Which keywords are nearly at the top?"]],
];

export const X_PROFILE = {
  property: "x:@example_outdoors", handle: "example_outdoors", name: "Example Outdoors", profileUrl: "https://x.com/example_outdoors",
  niche: "Hiking, camping and trail running gear", audience: "People choosing kit for weekends outdoors", goals: "Useful posts people save and come back to",
  brandingMode: "custom", colors: { primary: "#14532d", accent: "#f59e0b", background: "#ffffff", text: "#1f2937" },
  voiceMode: "manual", voice: { tone: ["practical", "friendly", "clear"], description: "Short, useful posts that say what to do first.", avoid: ["hype", "safety promises"] },
};
/** Posts it learns the voice from. */
export const X_SAMPLES = [
  "Wet boots? Pull out the insoles, loosen the laces, and fill them with newspaper. Keep them away from the heater.",
  "A lighter pack starts at home. Weigh everything once, then leave out the three things you never used last time.",
  "A tent doesn't need to be new to keep you dry. It needs clean fabric, sealed seams and a test before the trip.",
];
/** Drafts: [days ago it was written, title, kind, media, posts, when it's planned for as [days from today, time]]. The app never posts anything. */
export const X_DRAFTS = [
  [13, "Backpack weight check", "single", "text", ["Pack your bag, weigh it, then take out one thing.\n\nDo that before every trip and your back will notice."]],
  [11, "Sleeping bag wash", "thread", "text", ["Most sleeping bags get damaged in the dryer, not the wash.", "Use low heat, and add two clean tennis balls.", "Feel for lumps. If there are any, it isn't dry yet.", "Store it loose. Never leave it squashed."]],
  [9, "Down in the rain", "single", "text", ["Down loses most of its warmth when it's wet.\n\nFor a wet weekend, pack a synthetic layer or keep your down jacket in a dry bag."]],
  [6, "Stove boil times", "single", "image", ["Wind changes boil time more than most people expect.\n\nWe tested three stoves with and without wind. Every one was slower in the wind."], [1, "17:00"]],
  [4, "Tent waterproofing in four steps", "thread", "text", ["Waterproof a tent at home in four steps.", "Clean it with cool water. No detergent.", "Seal the seams inside, and leave them overnight.", "Reproof the outside while it's damp.", "Pitch it, pour water over it, and check every seam."], [1, "20:00"]],
  [2, "Boots or trail runners", "single", "text", ["Boots or trail runners? Let your pack weight and the ground decide.\n\nLight pack and a path: runners. Heavy pack, or no path: boots.\n\nhttps://example.com/blog/boots-vs-trail-runners"], [3, "17:00"]],
];

/** Asked of several AI assistants at once. */
export const QUESTIONS = ["What are the best trail running shoes for muddy paths?", "Is a down jacket or a synthetic jacket better for wet weather?"];

/** Asked in one chat, which makes the schedules. */
export const SCHEDULES = ["Refresh my Search Console data every day", "Schedule a site audit every Monday"];
