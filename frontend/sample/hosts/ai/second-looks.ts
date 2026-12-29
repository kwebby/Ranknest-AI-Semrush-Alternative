/**
 * What "A second look at…" articles say. Other sample sites carry them (topics.ts), so when a fact-check says a
 * claim is disputed, there's a real page that disagrees. Each one changes one claim from the main guide. It's
 * general advice only, and never names a brand, a person, a study or a test result.
 */
export interface SecondLook {
  /** What the articles are about. The main guide, the second look and the common questions all use these words. */
  subject: string;
  /** Put in front of a claim that doesn't say what it's about, so it makes sense by itself. */
  about: string;
  /** Words that show a claim already says what it's about. */
  clear: RegExp;
  /** What the main guide says, and what the second look says instead. */
  points: [says: string, instead: string][];
}

export const SECOND_LOOKS: Record<string, SecondLook> = {
  "trail-shoes": { subject: "trail running shoes", about: "For trail running shoes", clear: /shoe|runner/i, points: [
    ["Most pairs last 300 to 500 miles.", "We'd plan on 200 to 350 miles on rocky trails, because sharp ground wears soles down much faster."],
  ] },
  "waterproof-tent": { subject: "waterproofing a tent", about: "When you waterproof a tent", clear: /tent|sealer|seam|coating/i, points: [
    ["Most sealers need 8 to 12 hours, so leave the tent pitched overnight.", "Many water-based sealers are dry in 2 to 4 hours, so you don't always need to leave the tent up overnight."],
  ] },
  "backpack": { subject: "ultralight backpacks", about: "For ultralight backpacks", clear: /pack\b/i, points: [
    ["A frameless pack saves weight and carries up to about 20 lb in comfort.", "Many people find a frameless pack uncomfortable once it holds more than 12 to 15 lb."],
  ] },
  "boots-vs-runners": { subject: "hiking boots and trail runners", about: "For boots and trail runners", clear: /boot|runner/i, points: [
    ["Good boots can last 800 miles or more, and some can be resoled.", "We'd expect about 500 miles from most boots, because few are made to be resoled."],
  ] },
  "down-synthetic": { subject: "down and synthetic jackets", about: "For insulated jackets", clear: /down|synthetic|jacket/i, points: [
    ["Synthetic insulation keeps more of its warmth when it's damp and dries faster.", "Treated down now dries almost as fast as synthetic insulation, and stays nearly as warm when it's damp."],
  ] },
  "sleeping-bag": { subject: "washing a sleeping bag", about: "When you wash a sleeping bag", clear: /bag/i, points: [
    ["Down and synthetic bags need different soaps.", "A mild soap made for down also works well on synthetic bags, so most people only need one."],
  ] },
  "stove": { subject: "camping stoves", about: "For camping stoves", clear: /stove|fuel|canister/i, points: [
    ["Canister-top stoves can weigh under 3 oz (85 g), but they sit high.", "With a base and a windscreen, most canister-top stoves weigh 5 oz (140 g) or more, so compare the full weight."],
  ] },
  "day-hike": { subject: "packing for a day hike", about: "For a day hike", clear: /hike|daypack/i, points: [
    ["15 to 25 litres suits most people.", "We'd choose 25 to 30 litres, because a smaller pack is soon full once you add warm layers and water."],
  ] },
  "winter-tent": { subject: "winter tents", about: "For winter camping", clear: /tent/i, points: [
    ["A three-season tent is enough for cold, sheltered trips.", "We'd take a four-season tent whenever snow is forecast, even on a sheltered trip, because forecasts change."],
  ] },
  "base-layer": { subject: "merino base layers", about: "For merino base layers", clear: /layer|merino|wool/i, points: [
    ["About 200 g/m² suits most cool days.", "Many people find 200 g/m² too warm once they're moving, so we'd wear 150 g/m² on most cool days."],
    ["Around 200 g/m² is a good choice for most cool days.", "Many people find 200 g/m² too warm once they're moving, so we'd wear 150 g/m² on most cool days."],
  ] },
  // Only in field notes (field-notes.ts). It has no main guide.
  "gifts": { subject: "gifts for hikers", about: "When you choose gifts for hikers", clear: /gift/i, points: [] },
  // The general guides, for any other gear, trip, task or project.
  "gear": { subject: "sleeping bags", about: "For outdoor gear", clear: /$^/, points: [
    ["Lighter options are easier to carry, but they often cost more and wear out sooner.", "Lighter gear doesn't have to wear out sooner, because some thin fabrics now last as long as thicker ones."],
  ] },
  "trip": { subject: "hiking", about: "For a first trip outdoors", clear: /trip/i, points: [
    ["You can borrow or hire most of what you need for a first trip.", "Boots that fit are hard to borrow or hire, so we'd buy those before your first trip."],
  ] },
  "project": { subject: "planning a small project", about: "For a small project", clear: /project|plan|test/i, points: [
    ["A small test is the safest way to find out.", "A small test can give the wrong answer if it's too short, so we'd run it for at least a month."],
  ] },
  "task": { subject: "how to plan a small project", about: "For a new task", clear: /task|step|result/i, points: [
    ["Your first try usually takes longer than you expect, so leave room for a second one.", "A clear checklist means most first tries don't run over, so a second one isn't always needed."],
  ] },
};
