/**
 * The words on the made-up sites. Pages about one of world.ts's main topics use the same text as the sample
 * AI answers (hosts/ai/topics.ts), so a page and an answer about it agree. Other pages use their shop
 * section's advice below. It's all general advice: no brands, people, studies or test results.
 */
import { SITE_TOPICS, topicFor, type Topic } from "./hosts/ai/topics";
import { NOUNS, SHELVES, capital, type SitePage } from "./site";
import { seeded } from "./world";

interface Advice { pick: string[]; fit: string[]; care: string[]; wrong: string[] }

/** Advice for each shop section. {n} is the product. */
const ADVICE: Record<string, Advice> = {
  "/gear/tents": {
    pick: ["Start with where you camp most. Sheltered woods and open ridges ask for very different designs.", "Compare the packed weight, which includes stakes and lines, and not the minimum weight.", "Look for a rainfly that reaches close to the ground if you camp in wet places.", "Two doors make a shared shelter much easier to live with.", "Check that vents can stay open in the rain, because closed ones make condensation worse."],
    fit: ["Lie down in it before you buy. Your head and feet shouldn't touch the fabric.", "Allow about 50 cm of width for each person, and more if you bring gear inside.", "Measure your usual camping spot, because a large floor won't fit on small pitches."],
    care: ["Dry everything fully before you store it, or mildew will damage the coating.", "Brush off grit and wipe stains with cool water and a mild cleaner.", "Store it loose in a large bag, and not packed tightly in its sack.", "Check the seams and poles before each season."],
    wrong: ["Pitching under dead branches", "Leaving the fly touching the inner wall", "Storing it damp after a short trip", "Skipping the corner stakes on a calm evening"],
  },
  "/gear/sleeping-bags": {
    pick: ["Choose for the coldest night you expect, then leave a few degrees to spare.", "Think about the pad and bag together, because most heat is lost to the ground.", "Down packs smaller, and synthetic fill keeps more warmth when it's damp.", "A draft collar and a good hood add warmth without adding much weight."],
    fit: ["Too much empty space inside takes longer to warm up.", "Side sleepers usually need more room at the knees and hips, and a thicker pad.", "Check the length with your feet flexed, because squashed insulation is cold."],
    care: ["Air it out in the morning, before you pack.", "Use a liner, so you don't have to wash it as often.", "Wash it on a gentle cycle with a cleaner made for its fill.", "Store it loose, so the insulation keeps its loft."],
    wrong: ["Trusting the lowest temperature on the label", "Going to bed cold", "Breathing inside the hood all night", "Using a summer pad on frozen ground"],
  },
  "/gear/footwear": {
    pick: ["Match the sole to your ground: deeper lugs for mud, flatter ones for rock.", "Stiffer soles help with heavy loads, and softer ones feel better on easy trails.", "Waterproof linings suit cold, wet days. Mesh dries faster in summer.", "Choose the lightest option that still supports the load you carry."],
    fit: ["Try it on in the afternoon with the socks you'll hike in.", "Leave a thumb's width in front of your longest toe.", "Walk down a slope. Your toes shouldn't touch the front.", "Your heel should stay in place when you climb stairs."],
    care: ["Rinse off mud soon, because it dries out the materials.", "Dry it slowly at room temperature, away from direct heat.", "Renew the water repellent when drops stop beading.", "Check the sole for wear before long trips."],
    wrong: ["Saving a new pair for the longest hike of the year", "Wearing cotton socks", "Drying wet pairs beside a fire", "Ignoring hot spots until they blister"],
  },
  "/gear/jackets": {
    pick: ["Decide whether it's for rain, wind, warmth or movement, because few jackets do all four well.", "Vents under the arms let out heat without taking the jacket off.", "A hood that turns with your head keeps your view clear.", "Pockets above a hip belt are easier to reach."],
    fit: ["Leave room for a warm layer underneath.", "Raise both arms. The hem shouldn't ride up much.", "Cuffs should seal around your wrists or gloves."],
    care: ["Wash it when it looks dirty or stops breathing well, because dirt blocks the fabric.", "Use a cleaner made for technical fabric, and rinse it twice.", "Follow the label before using heat to bring back the water repellent.", "Hang it up between trips."],
    wrong: ["Wearing a rain shell all day in dry weather", "Buying it too tight for layers", "Using fabric softener", "Keeping it at the bottom of the pack"],
  },
  "/gear/clothing": {
    pick: ["Choose layers that you can open or take off without stopping for long.", "Wool controls smells well, and synthetic fabrics dry faster.", "Flat seams matter most under shoulder straps and a hip belt.", "Light colors stay cooler in strong sun."],
    fit: ["The layer next to your skin should be close, but not tight.", "Bend, squat and reach before you decide on a size.", "Check that sleeves and hems stay put under a pack."],
    care: ["Wash it inside out at a low temperature.", "Skip fabric softener, because it stops fabric from drying quickly.", "Dry wool flat, away from direct heat.", "Mend small holes early, before they spread."],
    wrong: ["Starting a climb in every layer you own", "Waiting until you're cold to add one", "Packing cotton for wet weather", "Forgetting dry clothes for the evening"],
  },
  "/gear/cooking": {
    pick: ["Plan around the meals you really make. Boiling water needs far less than frying does.", "Wide pots heat more evenly, and narrow ones pack better.", "Check that fuel is easy to buy where you're going.", "A steady base matters more than a few grams."],
    fit: ["One person usually needs a pot of 750 ml to 1 liter.", "Allow about half a liter of pot space for each extra person.", "Check that the fuel fits inside the pot when it's packed."],
    care: ["Wash it away from streams and lakes, and scatter strained water widely.", "Let the burner cool completely before packing it.", "Check the seals before each trip.", "Store fuel somewhere cool with plenty of fresh air, and never in a tent."],
    wrong: ["Cooking inside a closed tent", "Taking a nearly empty fuel canister", "Forgetting a lighter", "Leaving food out overnight"],
  },
  "/gear/lighting": {
    pick: ["For camp, 100 to 200 lumens is usually plenty. Night hiking needs more.", "Check how long it lasts on the setting you'll use, and not the lowest one.", "A red light helps your eyes stay used to the dark.", "A lock stops it from switching on in your pack."],
    fit: ["The strap should stay put when you jog, without pressing.", "Try the buttons with gloves on.", "Make sure the beam tilts down far enough to read."],
    care: ["Charge it before every trip, and once a month in storage.", "Take the batteries out if you won't use it for a while.", "Wipe the contacts and the charging port.", "Keep spare batteries warm on cold nights."],
    wrong: ["Counting on one light for a group", "Using the brightest setting all evening", "Packing it where it's hard to reach after dark", "Shining it in other people's eyes"],
  },
  "/gear/hydration": {
    pick: ["Check what's in the water where you hike. Not every filter removes viruses.", "Compare how fast it fills a liter, because slow filters get left at home.", "Wide openings are easier to fill and clean.", "Carry a second way to treat water on longer trips."],
    fit: ["Plan for about half a liter each hour in mild weather, and more in heat.", "Check that a full bottle fits the side pocket of your pack.", "Hoses should be long enough to drink from while you walk."],
    care: ["Clean the filter as its maker advises, and more often with cloudy water.", "Never let a wet filter freeze, because the damage doesn't show.", "Dry bottles and hoses with the lids off.", "Replace parts when the flow stays slow after cleaning."],
    wrong: ["Mixing up clean and untreated bottles", "Filling below a busy crossing", "Leaving a filter outside on a freezing night", "Drinking only when you're thirsty"],
  },
  "/gear/backpacks": {
    pick: ["List what you carry before you choose a size. Extra space tends to get filled.", "A frame helps once your load goes over about 9 kg.", "Outside pockets keep water, snacks and layers close.", "Light fabric saves weight, but it needs more care around rock."],
    fit: ["Measure your back length. Your height isn't a good guide.", "Most of the weight should sit on your hips.", "Walk with a full load in it for ten minutes before you decide."],
    care: ["Empty it and shake out grit after each trip.", "Hand-wash it with mild soap, and dry it in the shade.", "Check the buckles and the stitching on the straps.", "Pack sharp things away from the outer fabric."],
    wrong: ["Putting heavy items at the top or far from your back", "Trusting a rain cover alone", "Tightening the shoulder straps before the hip belt", "Hanging loose gear on the outside"],
  },
  "/gear/accessories": {
    pick: ["Ask whether you'll use it on most trips. If not, borrow one first.", "Choose parts you can replace in the field.", "Compare the packed size as well as the weight.", "Simple designs are easier to use with cold hands."],
    fit: ["Try it with the rest of your gear, because small parts don't always work together.", "Check the weight limit, and leave some to spare.", "Adjust it at home, where it's easy to change."],
    care: ["Wipe it dry before you pack it away.", "Check moving parts for grit and wear.", "Replace anything you've used up as soon as you get home.", "Keep small parts together in a bright bag."],
    wrong: ["Trying it for the first time on the trail", "Bringing two tools for the same job", "Packing emergency items at the bottom", "Forgetting to check expiry dates"],
  },
};

export interface Copy { lead: string; description: string; sections: { heading: string; text: string[]; list?: string[] }[]; faq: [string, string][]; table?: { head: string[]; rows: string[][] } }

const join = (list: string[]) => list.join(" ");
/** The same list in a different order for each page, so pages about similar things don't read the same. */
const shuffled = <T,>(list: T[], key: string): T[] => list.map((v, i) => ({ v, at: seeded(`${key} ${i}`) })).sort((a, b) => a.at - b.at).map((x) => x.v);

function fromTopic(t: Topic, page: SitePage): Copy {
  return {
    lead: t.short, description: t.short,
    sections: [...t.sections.map((s) => ({ heading: s.heading, text: s.text })), { heading: "Mistakes to avoid", text: ["These are easy to make, and easy to avoid once you know about them."], list: t.mistakes }],
    faq: t.faq, table: { head: ["Type", "Best for", "Downside"], rows: shuffled(t.options, page.path).map((r) => [...r]) },
  };
}

/** What a page says. Every page gives the same words each time. */
export function copyFor(page: SitePage): Copy {
  // The pages the topics were written for, and articles on other sites about the same things.
  const own = SITE_TOPICS.find((t) => t.page === page.path && page.host === "example.com");
  if (own) return fromTopic(own, page);
  const product = NOUNS.find((n) => n.noun === page.subject), shelf = product?.shelf ?? SHELVES.find((s) => page.path.startsWith(s.path) || page.subject === s.name.toLowerCase()) ?? nearestShelf(page);
  if (page.host !== "example.com" && page.host !== "shop.example.com" && page.host !== "blog.example.com") return fromTopic(topicFor(page.subject), page);
  if (!shelf) return fromTopic(topicFor(page.subject), page);

  const a = ADVICE[shelf.path], n = page.subject, key = page.path, name = shelf.name.toLowerCase();
  const pick = shuffled(a.pick, key), fit = shuffled(a.fit, key), care = shuffled(a.care, key), wrong = shuffled(a.wrong, key);
  const about: Copy["sections"] = [
    { heading: `How do you choose ${n}?`, text: pick },
    { heading: "Getting the size and fit right", text: fit },
    { heading: `Looking after your ${n}`, text: care },
    { heading: "Common mistakes", text: [`We hear about these most often from people buying ${name}.`], list: wrong },
  ];
  // Each kind of page opens with the part people came for.
  const first = /repair|care|clean|wash|seal|wax|break in/.test(page.title.toLowerCase()) ? 2 : /mistake/.test(page.path) ? 3 : /size|length|fit/.test(page.path) ? 1 : 0;
  const sections = [about[first], ...about.filter((_, i) => i !== first)];
  const lead = `${capital(sections[0].text[0] === about[3].text[0] ? pick[0] : sections[0].text[0])} This page covers ${n}: what to look for, how it should fit, and how to make it last.`;
  return {
    lead, description: `${page.title}. ${pick[0]}`.slice(0, 156), sections,
    faq: [
      [`What matters most when choosing ${n}?`, pick[0]],
      [`How should ${n} fit?`, fit[0]],
      [`How do you look after ${n}?`, join(care.slice(0, 2))],
    ],
    table: { head: ["What to check", "Why it matters"], rows: [["Where you'll use it", pick[0]], ["Fit", fit[0]], ["Care", care[0]]] },
  };
}

const HINTS: [RegExp, string][] = [
  [/tent|shelter|campsite|guyline|seam|tarp|hang/, "/gear/tents"], [/sleep|pad\b|liner|warm in a/, "/gear/sleeping-bags"], [/boot|shoe|blister|gaiter|running|stream|feet/, "/gear/footwear"], [/jacket|hardshell|softshell|down/, "/gear/jackets"],
  [/layer|sock|merino|clothing|cold weather|rain/, "/gear/clothing"], [/food|cook|meal|coffee|stove|campfire|snack|eat/, "/gear/cooking"], [/headlamp|lumens|sunrise|dark/, "/gear/lighting"], [/water|hydration|altitude/, "/gear/hydration"],
  [/pack|daypack|light for/, "/gear/backpacks"], [/pole|map|first aid|checklist|repair|fix/, "/gear/accessories"],
];
function nearestShelf(page: SitePage) {
  const words = `${page.subject} ${page.title}`.toLowerCase(), hit = HINTS.find(([re]) => re.test(words));
  return hit && SHELVES.find((s) => s.path === hit[1]);
}
