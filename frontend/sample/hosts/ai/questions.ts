/**
 * What a question is about, so AI answers fit it. Without this, topicFor() would use the whole question as the
 * subject, as in "Choose how do i waterproof an old tents…". This only changes an answer's words. Rankings,
 * citations and fact-checks don't use it, so they stay the same.
 *
 * SAFETY: general advice only. Never name a brand, a person, a product, a study or a test result.
 */
import { SECOND_LOOKS } from "./second-looks";
import { SITE_TOPICS, isOutdoors, kindOf, topicFor, type Topic } from "./topics";

export interface Reply {
  /** Where the rest of the answer comes from. */
  topic: Topic;
  /** The first thing it says. */
  lead: string;
}

const bare = (text: string): string => text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").replace(/[?.!\s]+$/, "").trim();

/** Questions the guides don't answer directly: what matches, what the rest of the answer covers, and how it starts. */
const ANSWERS: [asked: RegExp, subject: string, lead: string][] = [
  [/waterproof an old tent/, "how to waterproof a tent", "Clean the tent first, then seal the seams. If the coating is sticky or flaking, replace that too. Let it dry fully, then test it with a hose."],
  [/sticky tent coating/, "how to waterproof a tent", "Rub off the sticky coating with a soft cloth and rubbing alcohol. Then brush on a thin layer of new coating, and let it dry fully."],
  [/dry a wet tent/, "how to waterproof a tent", "Pitch it or hang it in the shade until it's completely dry, including the seams. Don't use a tumble dryer, because the heat damages the coating."],
  [/pitch a tent in snow/, "winter tents", "Stamp down a flat platform, and let it harden before you pitch the tent. Use snow stakes or buried bags, and tighten every guy line."],
  [/stop condensation in a tent/, "winter tents", "Keep the vents open, leave wet gear in the porch and don't cook inside."],
  [/snow stakes/, "winter tents", "Use wide stakes made for snow, or bury bags filled with snow. Ordinary tent pegs pull out too easily."],
  [/pack a backpack/, "what to pack for a day hike", "Put heavy items close to your back, in the middle of the pack. Keep snacks, your map and your waterproof where you can reach them."],
  [/daypack/, "what to pack for a day hike", "A pack of 15 to 25 litres suits most day hikes. Choose a bigger one for winter, when you need more layers."],
  [/first aid kit/, "what to pack for a day hike", "Carry blister plasters, bandages, dressings, tape and anything you take regularly. Check the kit before each trip, and replace whatever you've used."],
  [/snacks for hiking/, "what to pack for a day hike", "Take food that's easy to eat while you walk, such as nuts, dried fruit or sandwiches. Pack extra in case you're delayed."],
  [/break in hiking boots/, "hiking boots vs trail runners", "Wear them at home first, then on short walks for a week or two. Don't wear them on a long trip until they're comfortable."],
  [/^do (i|you|we) need (hiking )?boots/, "hiking boots vs trail runners", "Not for every trip. Trail runners suit most day hikes with a light pack. Boots help with heavy loads, snow and rough ground."],
  [/ankle support/, "hiking boots vs trail runners", "Boots protect against knocks and add some stability, but they can't prevent every injury. Strength, balance and careful steps matter more."],
  [/boots for wide feet/, "hiking boots", "Look for boots that come in wide sizes, with plenty of room for your toes. Try them on in the afternoon with your hiking socks, because feet swell during the day."],
  [/^what is fill power/, "down vs synthetic jacket", "It's the space one ounce of down fills, in cubic inches. A higher number gives the same warmth for less weight."],
  [/fill weight (vs|or) fill power/, "down vs synthetic jacket", "Fill power shows how much space an ounce of down fills, and fill weight shows how much down there is. Compare both, because they both affect how warm a jacket is."],
  [/water[- ]resistant down/, "down vs synthetic jacket", "Water-resistant down copes better with light damp than untreated down. In the rain, it still needs a waterproof shell."],
  [/soap for (a )?down sleeping bag/, "how to clean a sleeping bag", "Use a soap made for down, because ordinary detergent can strip its natural oils. Rinse the bag until no soap is left."],
  [/restore sleeping bag loft/, "how to clean a sleeping bag", "Wash the bag with a soap made for its filling, and rinse it well. Then dry it on low heat with clean tennis balls until no clumps are left."],
  [/sleeping bag liner/, "sleeping bags", "A liner keeps a sleeping bag clean and adds a little warmth. It's also easier to wash than the bag."],
  [/sleeping bag temperature rating/, "sleeping bags", "Choose a bag rated a few degrees colder than the coldest night you expect. Ratings usually assume that you're on a sleeping mat and wearing a base layer."],
  [/fuel canister last/, "camping stoves", "It depends on the stove, the wind and the cold. One small canister usually covers a weekend for two people who mainly boil water."],
  [/wash merino/, "merino base layers", "Wash it inside out in cool water on a gentle cycle, and dry it flat. Don't use fabric softener, because it coats the fibres."],
  [/(camp(ing)? chairs?).*\b(carry|light|lightest|portable)/, "camp chairs", "Look for a chair with a thin pole frame and a fabric seat that packs into a small bag. The lightest chairs are easiest to carry, but they're often lower and less steady."],
];

const QUESTION = /^(?:what|which|how|why|when|where|who|is|are|can|could|should|do|does|will|would)\b|\bwhich (?:is better|should you choose)$/;
const BEST = "best|better|easiest|lightest|warmest|cheapest|strongest|safest|most \\w+|good|worth it|right";

/** The subject a question asks about, as it was typed, such as "CRM" or "camping chairs". It's "" when it isn't clear. */
export function subjectIn(question: string): string {
  const q = question.replace(/\s+/g, " ").replace(/[?.!\s]+$/, "").trim().replace(/\s+(?:in|for) 20\d\d$/, "").replace(/:?\s+which (?:is better|should you choose)$/i, "");
  const part = (...res: RegExp[]): string | undefined => res.map((re) => re.exec(q)?.[1]).find(Boolean);
  const found = part(
    /^what (?:should|do) (?:i|you|we) (?:need to )?know about (.+)$/i,
    new RegExp(`^(?:what|which) (?:is|are) (?:the |a )?(?:${BEST}) (.+)$`, "i"),
    new RegExp(`^(?:what|which) (?:kind of |type of )?(.+?) (?:is|are) (?:the )?(?:${BEST})\\b`, "i"),
    new RegExp(`^(?:is|are) (.+?) (?:${BEST})\\b`, "i"),
    /^(?:do|should) (?:i|you|we) (?:really )?(?:need|buy|use|take|wear) (.+)$/i,
    /^how (?:to|do i|do you|do we|can i|can you|should i|should you) (?:choose|pick|buy|select|find) (.+)$/i,
  ) ?? (QUESTION.test(q.toLowerCase()) ? undefined : q);
  if (found) return found.replace(/^(?:an?|the|my) /i, "").replace(/^(?:best|top|right) /i, "").trim();
  const task = part(/^how (?:do|can|should|would) (?:i|you|we) (.+)$/i, /^how to (.+)$/i);
  return task ? `how to ${task}` : "";
}

/** Something people do, such as "winter hiking" or "camping with a dog", but not a thing like "camping chair". */
const ACTIVITY = /^(?:[\w-]+ )?[\w-]+ing(?: (?:with|without|for|in|on|at|near|as|alone)\b.*)?$|\b(?:trips?|hikes?|walks?|climbs?|treks?|holidays?)(?: (?:with|without|for|in|on)\b.*)?$/i;
/** It can be used in a sentence without "a" or "the". */
const fitsAlone = (subject: string): boolean => /(?:s|ing)$/i.test(subject.split(/ (?:for|with|in|on|to) /i)[0]) && !/ss$/i.test(subject);
/** A topic's words, without any sentence that uses its subject. */
const without = (t: Topic, word: string): Topic["sections"] => t.sections.map((s) => ({ ...s, text: s.text.filter((x) => !x.toLowerCase().includes(word)) })).filter((s) => s.text.length);

/** Something for the outdoors that isn't a kind of gear we have a guide for, such as "hiking maps", or a question whose subject isn't clear. */
function broadTopic(subject: string, outdoors: boolean): Topic {
  const base = topicFor(outdoors ? SECOND_LOOKS.gear.subject : SECOND_LOOKS.project.subject), name = subject || (outdoors ? "outdoor gear" : "your options");
  return {
    ...base, id: `about-${name.replace(/[^\p{L}\p{N}]+/gu, "-")}`.slice(0, 60), name, title: name, sections: without(base, base.name),
    short: outdoors
      ? `${fitsAlone(subject) ? `For ${subject}, think` : subject ? "Think" : "It depends on your trip. Think"} about where you're going, the weather and what you already have. Keep it simple, and check that everything works together.`
      : `${fitsAlone(subject) ? `For ${subject}, start` : subject ? "Start" : "It depends on your situation. Start"} with what you want to achieve. Then compare a few options on cost, effort and results.`,
    keywords: [`best ${name}`, `${name} checklist`, `${name} tips`, `how to choose ${name}`, `${name} for beginners`], terms: base.terms.filter((x) => x !== base.name).slice(0, 8),
  };
}

/** How an answer to a question should start, and what it covers. It's null for a keyword, or when the usual topic already fits. */
export function replyTo(question: string): Reply | null {
  const q = bare(question);
  for (const t of SITE_TOPICS) for (const [asked, answer] of t.faq) if (bare(asked) === q) return { topic: t, lead: answer };
  if (!QUESTION.test(q)) return null;
  const written = ANSWERS.find(([asked]) => asked.test(q));
  if (written) return { topic: topicFor(written[1]), lead: written[2] };
  const usual = topicFor(q);
  if (SITE_TOPICS.includes(usual) || usual.name.startsWith("how to ")) return null;
  const subject = subjectIn(question), t = subject ? topicFor(subject) : null;
  // "Start snacks for hiking with a short, easy trip" only works for an activity, and a broad guide needs a clear subject.
  const fits = !!t && (kindOf(t) !== "trip" || ACTIVITY.test(subject)) && kindOf(t) !== "project";
  const outdoors = isOutdoors(q) || (!!t && kindOf(t) === "gear"), topic = t && fits ? t : broadTopic(subject, outdoors);
  // These ask whether to have something, not how to choose it.
  if (/\bworth (?:it|buying|the money)$/.test(q)) return { topic, lead: outdoors ? "They can be if you go out often or in bad weather. For a few easy trips a year, a simple option is usually enough." : "It is when it solves a problem you have often. A small test is a good way to find out." };
  if (/^(?:do|should) (?:i|you|we) (?:really )?(?:need|buy|use|take|wear)\b/.test(q)) return { topic, lead: outdoors ? "It depends on your trips. Think about the weather, the ground and how far you'll go. If you can, borrow or hire before you buy." : "It depends on what you want to achieve. Try a simple option first, and only change it if that doesn't work." };
  return { topic, lead: topic.short };
}
