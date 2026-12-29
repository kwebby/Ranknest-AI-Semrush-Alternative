/**
 * What the made-up services know about a subject. The outdoor topics in world.ts are written out, because
 * they're what the sample site is about. Any other subject gets careful, general text built around it.
 * The text is general advice only: no brands, people, studies or results.
 *
 * Don't use the word "example" in any of it. The app looks for the brand "example" in AI answers, so a
 * plain "for example" would count as the brand being named.
 */
import { FIELD_NOTES } from "./field-notes";
import { SECOND_LOOKS } from "./second-looks";

export interface Topic {
  id: string;
  /** The subject as a noun phrase or a "how to …", in lower case. */
  name: string;
  kind: "guide" | "howto" | "vs";
  /** example.com's own page for it, or "" when it has none. */
  page: string;
  title: string;
  /** Two or three sentences that answer the question straight away. */
  short: string;
  sections: { heading: string; text: string[] }[];
  faq: [question: string, answer: string][];
  terms: string[];
  /** Rows for a comparison table: what it is, what it's best for, and its downside. */
  options: [name: string, bestFor: string, downside: string][];
  mistakes: string[];
  gaps: string[];
  /** Searches people make around it. */
  keywords: string[];
}

/** `care` is for guides about looking after something, rather than choosing it. */
interface Written extends Omit<Topic, "kind"> { kind: Topic["kind"]; match: RegExp; care?: boolean }
const CARE = /\b(wash|clean|dry(ing)?|store|storing|storage|repair|patch|fix|mend|care|maintain|waterproof|re-?proof|resole|break(ing)? in|lace|pitch|set up|pack(ing)? (a|your|the) (backpack|rucksack))/i;

const WRITTEN: Written[] = [
  {
    id: "trail-shoes", name: "trail running shoes", kind: "guide", page: "/guides/trail-running-shoes",
    match: /trail (running )?shoes?|running shoes?|trail runners?(?! vs)|trail running/i,
    title: "Best trail running shoes: how to choose a pair",
    short: "The right trail running shoe depends on the ground you run on most. Choose grip first, then fit, then cushioning. A shoe that fits well beats a lighter one that doesn't.",
    sections: [
      { heading: "Match the grip to your ground", text: ["Lugs of 3 to 4 mm suit dry, packed trails.", "Soft mud and wet grass need 5 mm or more, spaced widely so the mud drops out.", "Softer rubber holds better on wet rock, but it wears faster on gravel.", "Check the outsole under the toe, because that's where you push off on climbs."] },
      { heading: "Get the fit right", text: ["Leave a thumb's width in front of your longest toe, because feet swell and slide forward on descents.", "Your heel should stay put when you walk downstairs.", "A wider toe box helps on long days, when your toes spread.", "Try shoes on in the afternoon, with the socks you run in."] },
      { heading: "Choose your cushioning", text: ["More foam softens long runs on hard ground.", "Less foam lets you feel rocks and roots, and keeps you lower and steadier.", "A rock plate under the forefoot protects you from sharp stones without adding much height.", "Change your heel drop slowly if your calves are sensitive."] },
      { heading: "Waterproof or breathable", text: ["A waterproof lining keeps your feet dry in cold, wet grass and light snow.", "It also holds heat, and it dries slowly once water comes over the collar.", "In warm weather, a mesh upper that drains and dries quickly is usually the better choice."] },
      { heading: "When to replace them", text: ["Most pairs last 300 to 500 miles.", "Replace them when the lugs are rounded, the foam stays creased or new aches appear.", "Switching between two pairs gives the foam time to recover, so each pair lasts longer."] },
    ],
    faq: [
      ["Can you hike in trail running shoes?", "Yes. They're lighter than boots and need little breaking in, so they work well on day hikes with a light pack."],
      ["How long do trail running shoes last?", "About 300 to 500 miles. Rough ground, soft rubber and heavier runners shorten that."],
      ["Should trail running shoes be a size bigger?", "Not always, but leave a thumb's width in front of your longest toe. Many runners need half a size more than in their everyday shoes."],
      ["Can you run on roads in trail shoes?", "For short stretches, yes. Long road runs wear the lugs down quickly and feel firm."],
    ],
    terms: ["lug depth", "grip", "outsole", "toe box", "rock plate", "heel drop", "cushioning", "waterproof lining", "mesh upper", "wet rock", "fit", "weight"],
    options: [["Light and low", "Technical trails and racing", "Less protection on sharp rock"], ["Cushioned", "Long days on hard ground", "Taller and less steady"], ["Deep lugs", "Mud and wet grass", "Wear quickly on gravel"], ["Waterproof", "Cold, wet weather", "Warm, and slow to dry"]],
    mistakes: ["Buying your road size without trying it on", "Choosing deep lugs for hard, dry trails", "Keeping a pair after the grip has gone"],
    gaps: ["Which lug depth suits which ground, side by side", "How grip changes as a shoe wears", "Fit advice for wide and narrow feet"],
    keywords: ["best trail running shoes", "trail running shoes for women", "trail running shoes for men", "wide trail running shoes", "waterproof trail running shoes", "trail running shoes for beginners", "trail running shoes vs road shoes", "lightweight trail running shoes", "trail running shoes for hiking", "trail running shoes for mud", "how should trail running shoes fit", "how long do trail running shoes last", "zero drop trail running shoes", "cushioned trail running shoes", "trail running shoes for wet rock"],
  },
  {
    id: "waterproof-tent", name: "how to waterproof a tent", kind: "howto", page: "/blog/waterproof-a-tent",
    match: /waterproof(ing)? (a |your |my )?tent|tent (seam|leak|waterproof)|seam seal/i,
    title: "How to waterproof a tent, step by step",
    short: "Clean the tent, seal the seams, renew the coating, then let everything dry fully. It takes an afternoon, plus a night for the sealer to cure.",
    sections: [
      { heading: "Find where the water gets in", text: ["Pitch the tent and spray it gently with a hose for ten minutes.", "Look for drips along the seams, damp patches on the floor and rain that soaks into the flysheet instead of beading.", "Mark each spot with tape, so you know what to treat."] },
      { heading: "Clean it first", text: ["Sealers don't stick to dirt or old, flaking coating.", "Wash the tent by hand in cool water with a soap made for technical fabric, and rinse it well.", "Never use a washing machine or a dryer, because both damage the coating.", "Let it dry completely."] },
      { heading: "Seal the seams", text: ["Use a silicone sealer on silicone-coated nylon, and a polyurethane sealer on polyurethane coatings.", "The wrong type won't bond.", "Brush a thin line along each seam, wipe off the extra and leave it overnight to cure."] },
      { heading: "Renew the coating", text: ["If the tent floor or flysheet feels sticky or flakes, rub off the loose coating with a soft cloth and rubbing alcohol.", "Brush on a thin, even layer of new coating.", "Then spray a water repellent on the outside of the flysheet, so rain beads and rolls off."] },
      { heading: "Dry it, then test it", text: ["Leave the tent pitched in the shade for 24 hours.", "Spray it again and check the spots you marked.", "Pack it away only when it's completely dry, because damp storage breaks coatings down."] },
    ],
    faq: [
      ["How often should you waterproof a tent?", "About once a year, or sooner if rain stops beading on the flysheet."],
      ["Is a waterproofing spray enough?", "A spray renews the outside of the flysheet. It won't fix leaking seams or a peeling floor."],
      ["How long does seam sealer take to dry?", "Most sealers need 8 to 12 hours, so leave the tent pitched overnight."],
      ["Does a footprint keep a tent dry?", "A footprint protects the floor from wear. It won't stop a worn coating from leaking."],
    ],
    terms: ["seam sealer", "polyurethane coating", "silicone", "water repellent", "flysheet", "tent floor", "seams", "footprint", "cure", "rubbing alcohol", "leaks", "storage"],
    options: [["Seam sealer", "Drips along the stitching", "Needs a night to cure"], ["Floor coating", "A sticky or flaking floor", "Needs a clean, dry surface"], ["Repellent spray", "Rain that soaks in", "Wears off with use"]],
    mistakes: ["Sealing over dirt", "Using a silicone sealer on a polyurethane coating", "Packing the tent away damp"],
    gaps: ["How to tell which coating your tent has", "A simple hose test before and after", "What to do when the floor coating peels"],
    keywords: ["how to waterproof a tent", "tent waterproofing spray", "how to waterproof a tent floor", "tent seam sealer", "how to seal tent seams", "why does my tent leak", "how to waterproof an old tent", "tent waterproof rating", "how to remove sticky tent coating", "how often should you waterproof a tent", "how to dry a wet tent", "silicone seam sealer for tents"],
  },
  {
    id: "backpack", name: "ultralight backpack", kind: "guide", page: "/gear/ultralight-backpacks",
    match: /backpacks?|rucksacks?|ultralight/i,
    title: "Ultralight backpacks: how to choose one",
    short: "An ultralight pack weighs under about 2 lb (900 g). Make the rest of your gear light first, then choose the smallest pack that fits it.",
    sections: [
      { heading: "Work out the size you need", text: ["A weekend kit with a small shelter and sleep system fits in 30 to 40 litres.", "Longer trips, bear canisters and winter layers need 45 to 60 litres.", "Put everything in a box, measure it and add room for food."] },
      { heading: "Choose framed or frameless", text: ["A frameless pack saves weight and carries up to about 20 lb in comfort.", "A light frame moves the load to your hips, so it's better when you carry several days of food or water.", "Plan for your heaviest day, not your average one."] },
      { heading: "Check the fabric", text: ["Ripstop nylon is affordable and tough.", "Laminated fabrics are lighter and hold less water, but they cost more and can wear along folds.", "Look for stronger fabric on the base and side pockets, where packs wear out first."] },
      { heading: "Fit it to your back", text: ["Measure your torso length from the base of your neck to the top of your hips.", "The shoulder straps should wrap your shoulders with no gap.", "The hip belt should sit on your hip bones.", "Load the pack with real weight before you decide."] },
      { heading: "Pick features that earn their weight", text: ["Side pockets you can reach while walking and a large mesh front pocket are worth having.", "Extra zips and long straps usually aren't.", "Line the pack with a plastic bag instead of carrying a rain cover."] },
    ],
    faq: [
      ["How heavy is an ultralight backpack?", "Most weigh 1 to 2 lb (450 to 900 g). Ones with a frame are usually near the top of that range."],
      ["How much weight can a frameless pack carry?", "Around 20 lb in comfort. Above that, a frame and a padded hip belt help a lot."],
      ["What size pack do I need for a weekend?", "30 to 40 litres works for most people with compact gear."],
      ["Are ultralight packs durable?", "Yes, with care. Keep them away from sharp rock and don't overload the seams."],
    ],
    terms: ["base weight", "frameless", "hip belt", "torso length", "litres", "ripstop nylon", "laminated fabric", "pack liner", "shoulder straps", "side pockets", "load", "frame"],
    options: [["Frameless", "Loads under 20 lb", "Uncomfortable with heavy loads"], ["Light frame", "Several days of food or water", "A few ounces heavier"], ["Laminated fabric", "Wet trips", "Costs more and wears along folds"]],
    mistakes: ["Buying the pack before the rest of your kit", "Guessing your torso length", "Choosing a pack for your lightest day"],
    gaps: ["Comfort at real loads, not just the empty weight", "How to measure your torso at home", "Which features are worth their weight"],
    keywords: ["ultralight backpack", "best ultralight backpack", "ultralight backpack 40l", "frameless backpack", "ultralight backpack for women", "lightweight hiking backpack", "how to measure torso for a backpack", "ultralight backpacking gear list", "base weight backpacking", "how to pack a backpack", "ultralight backpack with frame", "what size backpack for a weekend"],
  },
  {
    id: "boots-vs-runners", name: "hiking boots vs trail runners", kind: "vs", page: "/blog/boots-vs-trail-runners",
    match: /boots? (vs\.?|versus|or|and) (trail )?(runners?|shoes?)|(runners?|shoes?) (vs\.?|versus|or|and) (hiking )?boots?/i,
    title: "Hiking boots vs trail runners: which should you wear?",
    short: "Wear trail runners for most day hikes and light packs. Wear boots for heavy loads, snow, and long days on loose or sharp rock.",
    sections: [
      { heading: "Weight and tiredness", text: ["A pair of trail runners can weigh half as much as a pair of boots.", "You lift that weight thousands of times a day, so lighter shoes feel easier over long distances.", "Boots make up for it when your pack is heavy and the ground is rough."] },
      { heading: "Support and protection", text: ["Boots have stiffer soles, which spread the pressure of sharp rock and steady you under a heavy load.", "A high collar keeps out stones and knocks, but strong ankles do most of the work.", "Trail runners let your feet move naturally and need little breaking in."] },
      { heading: "Wet and cold weather", text: ["Waterproof boots keep your feet dry in shallow puddles, wet grass and snow.", "Once water comes over the top, they can take a day or more to dry.", "Trail runners get wet sooner but dry while you walk, which suits warm, wet trips."] },
      { heading: "Cost and wear", text: ["Trail runners usually last 300 to 500 miles.", "Good boots can last 800 miles or more, and some can be resoled.", "Boots cost more to buy, but often less per mile."] },
      { heading: "How to decide", text: ["Choose trail runners for a light pack, good paths and warm weather.", "Choose boots for a heavy pack, rough ground, snow or cold rain.", "If you're unsure, start with trail runners on a short hike."] },
    ],
    faq: [
      ["Do hiking boots prevent ankle injuries?", "They protect against knocks and add some stability. Strength, balance and careful steps matter more."],
      ["Are trail runners good enough for backpacking?", "Yes, with a light pack on good paths. Switch to boots for heavy loads or very rough ground."],
      ["Which dries faster?", "Trail runners without a waterproof lining. They often dry in a few hours while you walk."],
      ["Do boots need breaking in?", "Stiff leather boots do. Wear them on short walks for a week or two before a long trip."],
    ],
    terms: ["ankle support", "stiff sole", "pack weight", "waterproof", "drying time", "break in", "grip", "toe protection", "resole", "terrain", "loose rock", "snow"],
    options: [["Trail runners", "Day hikes and light packs", "Less protection, and they wear out sooner"], ["Light boots", "Mixed ground and cool weather", "Heavier, and warm in summer"], ["Stiff boots", "Heavy packs, snow and sharp rock", "Heavy, and they need breaking in"]],
    mistakes: ["Choosing boots only for ankle support", "Wearing new boots on a long trip", "Wearing waterproof shoes in hot weather"],
    gaps: ["A clear answer by pack weight", "How long each takes to dry", "Cost per mile"],
    keywords: ["hiking boots vs trail runners", "are trail runners good for hiking", "best hiking boots", "lightweight hiking boots", "waterproof hiking boots", "hiking shoes vs boots", "do you need hiking boots", "how to break in hiking boots", "hiking boots for wide feet", "trail runners for backpacking", "ankle support hiking boots"],
  },
  {
    id: "down-synthetic", name: "down vs synthetic jacket", kind: "vs", page: "/blog/down-vs-synthetic",
    match: /down (vs|or|and|jacket|fill)|synthetic (vs|jacket|insulation)|insulated jacket|puffer/i,
    title: "Down vs synthetic jackets: which is warmer for you?",
    short: "Down is warmer for its weight and packs smaller. Synthetic insulation keeps more of its warmth when wet, costs less and is easier to wash.",
    sections: [
      { heading: "Warmth for the weight", text: ["Down traps more air for its weight, so a down jacket is warmer than a synthetic one that weighs the same.", "Fill power shows how much space an ounce of down fills. Higher numbers are lighter for the same warmth.", "The amount of down matters too, so compare fill weight as well."] },
      { heading: "Wet weather", text: ["Wet down clumps together and loses most of its warmth until it dries.", "Synthetic insulation keeps more of its warmth when it's damp and dries faster.", "Water-repellent down helps in light damp, but it doesn't replace a shell in the rain."] },
      { heading: "Packing and weight", text: ["Down packs into a smaller space, which suits backpacking.", "Synthetic jackets are bulkier, but they don't mind being packed often.", "Store both loose, not squashed, so the insulation stays springy."] },
      { heading: "Care and how long they last", text: ["A well-kept down jacket can last many years.", "Wash it with a soap made for down, then tumble dry it on low with clean tennis balls to break up clumps.", "Synthetic jackets are simpler to wash, but they flatten and lose warmth sooner."] },
      { heading: "Which one to choose", text: ["Choose down for cold, dry weather and when pack space matters.", "Choose synthetic for wet weather, hard activity or a smaller budget.", "Always carry a waterproof shell with either one."] },
    ],
    faq: [
      ["Is down warmer than synthetic?", "Yes, for the same weight, as long as it stays dry."],
      ["What does fill power mean?", "It's the space one ounce of down fills, in cubic inches. A higher number gives the same warmth for less weight."],
      ["Can you wash a down jacket?", "Yes. Use a soap made for down, rinse it twice, and tumble dry it on low until no clumps are left."],
      ["Which is better for wet weather?", "Synthetic, because it keeps more of its warmth when damp and dries faster."],
    ],
    terms: ["fill power", "fill weight", "loft", "water-repellent down", "synthetic insulation", "baffles", "packed size", "shell", "breathable", "clumping", "warmth", "weight"],
    options: [["Down", "Cold, dry weather and small packs", "Loses warmth when wet"], ["Synthetic", "Wet weather and hard activity", "Bulkier for the same warmth"], ["Water-repellent down", "Cold with light damp", "Costs more, and still needs a shell"]],
    mistakes: ["Comparing fill power without fill weight", "Storing a down jacket squashed", "Wearing down in heavy rain without a shell"],
    gaps: ["Fill weight and fill power explained together", "How each one copes with sweat", "How to wash each type at home"],
    keywords: ["down vs synthetic jacket", "synthetic insulation vs down", "what is fill power", "best down jacket for hiking", "water resistant down", "synthetic insulated jacket", "how to wash a down jacket", "down jacket for backpacking", "how warm is a synthetic jacket", "packable insulated jacket", "fill weight vs fill power"],
  },
  {
    id: "sleeping-bag", name: "how to clean a sleeping bag", kind: "howto", page: "/blog/clean-a-sleeping-bag",
    match: /sleeping bags?/i, care: true,
    title: "How to clean a sleeping bag without ruining it",
    short: "Spot-clean first. For a full wash, use a front-loading machine, cool water and the right soap, rinse it twice, then dry it slowly on low heat.",
    sections: [
      { heading: "Check the label first", text: ["The care label tells you the fill and the wash settings.", "Down and synthetic bags need different soaps.", "Close every zip, and turn the bag inside out if its shell is waterproof."] },
      { heading: "Spot-clean small marks", text: ["Most dirt is around the hood and collar.", "Hold the outer fabric away from the fill, so the fill stays dry.", "Rub in a little soap with a soft toothbrush, then wipe it off with a damp sponge."] },
      { heading: "Wash the whole bag", text: ["Use a large front-loading machine, because the paddle in a top loader can tear the inside of the bag.", "Choose a gentle cycle and cool water.", "Run two extra rinses so no soap is left behind, because soap residue makes the fill clump."] },
      { heading: "Dry it slowly", text: ["Support the wet bag from below when you lift it, so its inside walls don't tear.", "Tumble dry it on the lowest heat with two clean tennis balls.", "A down bag can take three hours or more. Keep going until you feel no clumps."] },
      { heading: "Store it loose", text: ["Squashing a bag for months wears out the fill.", "Keep it in a large cotton or mesh bag, or hang it up.", "Use a liner on trips, so it needs washing less often."] },
    ],
    faq: [
      ["How often should you wash a sleeping bag?", "About once a year with regular use, or when it smells or loses its loft. A liner helps it go longer."],
      ["Can you put a sleeping bag in a dryer?", "Yes, on the lowest heat and with plenty of room. Add clean tennis balls to break up clumps."],
      ["Can you dry-clean a sleeping bag?", "Usually not. Dry-cleaning chemicals can strip the natural oils from down. Check the label."],
      ["How long does a sleeping bag take to dry?", "Synthetic bags often take one to two hours in a dryer. Down can take three hours or more."],
    ],
    terms: ["down soap", "front-loading washer", "gentle cycle", "loft", "clumps", "tumble dry", "low heat", "liner", "hood", "spot-clean", "rinse", "storage"],
    options: [["Spot-clean", "Small marks on the hood and collar", "Doesn't refresh the fill"], ["Machine wash", "A bag that's dirty or has lost its loft", "Needs a large front loader"], ["Hand wash", "Fragile or older bags", "Slow, and heavy when wet"]],
    mistakes: ["Using ordinary detergent on down", "Washing it in a top loader with a paddle", "Putting it away before the fill is fully dry"],
    gaps: ["How to tell that the fill is really dry", "How to lift a wet bag safely", "When to wash and when to spot-clean"],
    keywords: ["how to clean a sleeping bag", "how to wash a down sleeping bag", "can you wash a sleeping bag", "sleeping bag liner", "how to dry a sleeping bag", "how to store a sleeping bag", "best soap for down sleeping bag", "how often to wash a sleeping bag", "sleeping bag temperature rating", "how to restore sleeping bag loft", "down or synthetic sleeping bag"],
  },
  {
    id: "stove", name: "camping stoves", kind: "guide", page: "/guides/camping-stoves",
    match: /camp(ing)? stoves?|backpacking stoves?|stove/i,
    title: "Best camping stoves for every trip",
    short: "A canister stove suits most trips: it's light, quick and easy to use. Choose liquid fuel for deep cold, and a two-burner stove when you camp by the car.",
    sections: [
      { heading: "Choose your fuel", text: ["Gas canisters are clean and simple, and they suit three-season trips.", "Liquid fuel works better in deep cold and at high altitude, but it needs priming and cleaning.", "Alcohol stoves are very light and slow, and fire bans often rule them out."] },
      { heading: "Compare boil time and fuel use", text: ["Boil time tells you how fast a stove heats water on a still day.", "Fuel use matters more on longer trips.", "Wind can double both, so look for a wide burner head and a safe windscreen."] },
      { heading: "Think about what you cook", text: ["A fast, focused flame is perfect for boiling water.", "Simmer control matters for real cooking.", "Wide pot supports stop a full pan from tipping over."] },
      { heading: "Weight and stability", text: ["Canister-top stoves can weigh under 3 oz (85 g), but they sit high.", "Remote-canister stoves sit lower, hold larger pots and cope better in the cold.", "Two-burner stoves are heavy, so keep them for car camping."] },
      { heading: "Use it safely", text: ["Cook outdoors, never in a closed tent, because stoves give off carbon monoxide.", "Put the stove on flat ground and check the canister seal before you light it.", "Never wrap a windscreen around a canister, because it can overheat."] },
    ],
    faq: [
      ["What type of camping stove is best?", "A canister stove suits most people. Choose liquid fuel for deep cold, and a two-burner stove for car camping."],
      ["How much fuel do I need for a weekend?", "One small canister usually covers two people who mainly boil water. Test your stove at home to be sure."],
      ["Can you use a camping stove in a tent?", "No. It can cause a fire or carbon monoxide poisoning. Cook outside."],
      ["Do camping stoves work in the cold?", "Gas loses pressure in the cold. Liquid-fuel and inverted-canister stoves work better below freezing."],
    ],
    terms: ["boil time", "fuel canister", "liquid fuel", "simmer control", "pot supports", "windscreen", "carbon monoxide", "remote canister", "fuel use", "cold weather", "burner", "car camping"],
    options: [["Canister-top", "Light three-season trips", "Tall, and weaker in deep cold"], ["Remote canister", "Groups and cooler weather", "Heavier"], ["Liquid fuel", "Deep cold and high altitude", "Needs priming and cleaning"], ["Two-burner", "Car camping and real cooking", "Too heavy to carry far"]],
    mistakes: ["Cooking inside a tent", "Wrapping a windscreen around a canister", "Judging a stove by boil time alone"],
    gaps: ["Fuel use per day, not just boil time", "Which stoves really simmer", "How each type copes with wind and cold"],
    keywords: ["best camping stove", "backpacking stove", "canister stove vs liquid fuel", "two burner camping stove", "how much fuel for camping stove", "camping stove for cold weather", "small camping stove", "camping stove safety", "best stove for backpacking", "camping stove with simmer control", "how long does a fuel canister last"],
  },
  {
    id: "day-hike", name: "what to pack for a day hike", kind: "guide", page: "/blog/day-hike-packing",
    match: /day hikes?|hik(e|ing) (pack|checklist|essentials|list)|pack for a/i,
    title: "What to pack for a day hike: a simple checklist",
    short: "Take water, food, a map, warm and waterproof layers, a light, a small first-aid kit and a way to call for help. Pack for a delay, not just the walk you planned.",
    sections: [
      { heading: "Water and food", text: ["Carry about half a litre of water for each hour, and more in hot weather.", "Pack food you can eat while you walk, plus an extra snack in case you're delayed.", "Take a small filter or tablets if you plan to refill on the way."] },
      { heading: "Layers for changing weather", text: ["Start with a base layer that moves sweat away, and avoid cotton.", "Add a warm layer and a waterproof shell, even if the forecast is good.", "A hat and thin gloves weigh very little and make a cold wait much easier."] },
      { heading: "Finding your way", text: ["Download a map for offline use and carry a paper one as a backup.", "Start with a full phone battery and take a small power bank.", "Tell someone your route and when you expect to be back."] },
      { heading: "Safety kit", text: ["Pack a headlamp, even for a morning walk.", "Take a small first-aid kit with blister plasters and anything you take regularly.", "Add a whistle and an emergency blanket, which together weigh less than a phone."] },
      { heading: "Pack it well", text: ["Put heavy items close to your back, in the middle of the pack.", "Keep snacks, your map and your shell where you can reach them.", "Line the pack with a plastic bag, so your layers stay dry."] },
    ],
    faq: [
      ["How much water should I take on a day hike?", "About half a litre for each hour of walking. Take more in hot weather or on steep climbs."],
      ["What size backpack do I need for a day hike?", "15 to 25 litres suits most people. Take more space in winter."],
      ["Do I need a headlamp on a day hike?", "Yes. It's light, and it helps a lot if you finish after dark."],
      ["What should I wear on a day hike?", "Wear layers that dry quickly, and shoes you've already worn on shorter walks."],
    ],
    terms: ["water", "snacks", "map", "headlamp", "first-aid kit", "waterproof shell", "warm layer", "whistle", "power bank", "emergency blanket", "daypack", "blister plasters"],
    options: [["Short summer walk", "Water, snacks, sun protection and a light shell", "Little room for delays"], ["Full day", "The whole checklist and an extra layer", "A slightly heavier pack"], ["Winter day", "More layers, a hot drink and spare gloves", "Needs a bigger pack"]],
    mistakes: ["Leaving the waterproof at home because it's sunny", "Relying on your phone alone for maps", "Wearing new shoes"],
    gaps: ["A checklist by season", "What each item weighs", "What to add for children or a dog"],
    keywords: ["what to pack for a day hike", "day hike packing list", "day hike essentials", "what to wear on a day hike", "how much water for a day hike", "day hiking checklist for beginners", "best daypack for hiking", "winter day hike packing list", "hiking first aid kit", "snacks for hiking", "what size backpack for a day hike"],
  },
  {
    id: "winter-tent", name: "winter tents", kind: "guide", page: "/guides/winter-tents",
    match: /winter (camping )?tents?|4[- ]season|four[- ]season|tents? (for|in) (winter|snow)|snow (camping|tent)/i,
    title: "Winter tents: how to choose one",
    short: "Choose a four-season tent for snow or strong wind, because its poles are stronger and its walls let in less snow. A three-season tent is enough for cold, sheltered trips.",
    sections: [
      { heading: "Three-season or four-season", text: ["Four-season tents have stronger poles and more solid fabric, so they can hold snow and strong wind.", "Three-season tents have more mesh, so they're lighter and cooler.", "If you stay in sheltered places and expect little snow, a strong three-season tent can be enough."] },
      { heading: "Shape and strength", text: ["Dome tents with crossed poles stand on their own and shed snow well.", "Tunnel tents give more space for their weight, but they need strong anchors and must face the wind.", "More pole crossings usually make a stronger tent."] },
      { heading: "Keep the inside dry", text: ["Warm breath turns to water, and then frost, on cold walls.", "Open the vents a little, even when it's cold.", "Don't cook inside, and brush frost off before it melts."] },
      { heading: "Space for winter gear", text: ["Winter sleeping bags and boots take up more room, so one extra place helps.", "A large porch keeps wet gear out of the sleeping area.", "Check that the door still opens when snow builds up."] },
      { heading: "Pitch it in snow", text: ["Stamp down a flat platform and let it harden before you pitch.", "Ordinary pegs pull out of snow, so use snow stakes or buried bags.", "Tighten every guy line before you sleep, and clear snow off the sides when it builds up."] },
    ],
    faq: [
      ["Is a four-season tent warmer?", "A little, because it keeps the wind out. Your sleeping bag and mat do most of the work."],
      ["Can you use a three-season tent in winter?", "Yes, in sheltered places with little snow or wind."],
      ["How do you stop condensation in a tent?", "Keep the vents open, leave wet gear in the porch and don't cook inside."],
      ["What pegs work in snow?", "Wide snow stakes, or bags filled with snow and buried."],
    ],
    terms: ["four-season", "snow load", "pole crossings", "vents", "condensation", "guy lines", "snow stakes", "porch", "flysheet", "freestanding", "tunnel tent", "wind"],
    options: [["Dome", "Snow and changing wind", "Heavier for its space"], ["Tunnel", "More room for less weight", "Needs strong anchors"], ["Strong three-season", "Sheltered winter trips", "Not for heavy snow"]],
    mistakes: ["Closing every vent to stay warm", "Using ordinary pegs in snow", "Choosing a tent with no porch"],
    gaps: ["When three seasons are enough", "How to pitch on snow, step by step", "How to manage frost inside"],
    keywords: ["winter tents", "best winter tents", "4 season tent", "4 season tent vs 3 season tent", "winter camping tent with stove", "how to stop condensation in a tent", "snow camping tips", "how to pitch a tent in snow", "snow stakes", "two person winter tent", "are four season tents warmer"],
  },
  {
    id: "base-layer", name: "merino base layers", kind: "guide", page: "/gear/merino-base-layers",
    match: /merino|base layers?|thermal/i,
    title: "Merino base layers: how to choose and wear them",
    short: "Merino wool stays comfortable across a wide range of temperatures and resists smells. Choose a light weight for hard walking and a heavier one for cold, slow days.",
    sections: [
      { heading: "Choose the weight", text: ["Around 150 g/m² suits mild weather and hard walking.", "Around 200 g/m² is a good choice for most cool days.", "250 g/m² or more is for very cold days when you move slowly."] },
      { heading: "Merino or synthetic", text: ["Merino resists smells for days, feels soft and stays comfortable when it's a little damp.", "Synthetic layers dry faster, cost less and last longer.", "Blends add nylon for strength and keep most of merino's comfort."] },
      { heading: "Get the fit right", text: ["A base layer should sit close to your skin without pinching.", "A loose layer leaves gaps, so it can't move sweat away.", "Flat seams and a long back stop rubbing under a pack."] },
      { heading: "Layer it well", text: ["Wear it against your skin, with a warm layer and a shell on top.", "Take a layer off before a climb, so you don't get too sweaty.", "Keep a dry top for camp."] },
      { heading: "Look after it", text: ["Wash merino in cool water on a gentle cycle, and dry it flat.", "Avoid fabric softener, because it coats the fibres.", "Wash it inside out and keep it away from zips to prevent small holes."] },
    ],
    faq: [
      ["What weight of merino is best?", "About 200 g/m² suits most cool days. Go lighter for hard walking and heavier for very cold days."],
      ["How often should you wash merino?", "Every few wears. Airing it overnight is often enough between washes."],
      ["Does merino itch?", "Fine merino feels soft to most people. If your skin is sensitive, look for a smaller fibre size, such as 17.5 microns."],
      ["Is merino warm when wet?", "It stays more comfortable than cotton when damp, but synthetic layers dry faster."],
    ],
    terms: ["fabric weight", "microns", "moisture", "flat seams", "blend", "nylon", "gentle cycle", "odour", "layering", "warmth", "fit", "fibres"],
    options: [["Light (150 g/m²)", "Hard walking and mild days", "Less warm when you stop"], ["Mid (200 g/m²)", "Most cool days", "Warm on steep climbs"], ["Heavy (250 g/m²)", "Very cold, slow days", "Too warm for hard effort"]],
    mistakes: ["Choosing a loose fit", "Wearing cotton underneath", "Using fabric softener"],
    gaps: ["Which weight to choose for how hard you're moving", "How blends compare with pure merino", "How to prevent small holes"],
    keywords: ["merino base layers", "best merino base layer", "merino vs synthetic base layer", "merino wool base layer women", "merino wool base layer men", "how to wash merino wool", "lightweight base layer", "base layer for hiking", "does merino wool smell", "what weight merino base layer", "midweight merino base layer"],
  },
];

/** The topics the sample site covers, in world.ts's order. */
export const SITE_TOPICS: Topic[] = WRITTEN;

/** Words that mean a subject is about the outdoors, so the sample sites in world.ts fit it. */
const OUTDOORS = /\b(hik\w*|trails?|camp\w*|tents?|outdoor\w*|backpack\w*|boots?|shoes?|gear|jackets?|layers?|stoves?|sleeping|merino|climb\w*|mountain\w*|trek\w*|walking|running|runners?|waterproof\w*|rucksack\w*|headlamps?|snow|senderismo|acampada|tienda de campaña|zapatillas|wander\w*|zelt\w*|schlafsack|randonn\w*|tente|chaussures|escursion\w*|tenda|scarpe|trilha|barraca)\b/i;

export const isOutdoors = (text: string): boolean => OUTDOORS.test(text) || /example(\.com| outdoors)/i.test(text);

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
export { cap as capitalise };

export const sentencesOf = (text: string): string[] => text.replace(/\s+/g, " ").match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) ?? [];

/** A subject without the words around it: no quotes, filler or closing punctuation, at most 12 words. */
export function tidySubject(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[“”"'`]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:(?:please|can you|could you|i want|i need|help me|write|create|draft|make|build|generate|give me|me|us|a|an|the|some|my|our|new|short|quick|detailed|seo|content|brief|briefs|blog|article|articles|post|posts|guide|piece|page|carousel|linkedin|instagram|x|thread|thumbnail|for|about|on|covering|regarding|titled)\s+)+(?=\S)/i, "")
    .replace(/[\s.,;:!?…]+$/, "")
    .split(" ")
    .slice(0, 12)
    .join(" ")
    .toLowerCase();
}

/** Outdoor gear, with anything that says who or what it's for: "tents" and "tents for families". */
const GEAR = /^(.*\b(?:bags?|tents?|boots?|shoes?|socks?|jackets?|stoves?|backpacks?|rucksacks?|hammocks?|headlamps?|lanterns?|sleeping (?:pads?|mats?)|quilts?|tarps?|water filters?|poles?|gloves?|beanies?|gaiters?|base layers?|coolers?|camp (?:chairs?|tables?)|crampons?|snowshoes?))((?: (?:for|under|with|in) .+)?)$/i;

function general(text: string): Topic {
  const name = tidySubject(text) || "your topic";
  const vs = /^(.+?)\s+(?:vs\.?|versus|or)\s+(.+)$/.exec(name);
  // Choosing something is a buying guide, not a set of steps.
  const choosing = /^how to (?:choose|pick|buy|select|find)\s+(?:the (?:best|right)\s+|an?\s+|good\s+)?(.+)$/.exec(name)?.[1];
  if (choosing) return topicFor(choosing);
  const how = /^how to\s+(.+)$/.exec(name);
  const core = name.replace(/^(best|top|cheap|affordable|good)\s+(\d+\s+)?/, "").replace(/^what (is|are)\s+(an?\s+|the\s+)?/, "");
  const id = core.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60) || "topic";
  if (vs) {
    const [, a, b] = vs;
    return {
      id, name, kind: "vs", page: "", title: `${cap(a)} vs ${b}: how to choose`,
      short: `Choose between ${a} and ${b} by what you'll do most often, not by the longest feature list. Try both on one real task before you decide.`,
      sections: [
        { heading: "Start with what you need", text: [`List the three things you need most from ${a} or ${b}.`, "Give each one a score, and ignore anything you won't use every month.", "If the scores are close, choose the simpler one."] },
        { heading: `When ${a} makes sense`, text: [`Choose ${a} when it handles your main job with fewer steps.`, "Check that it works with what you already use.", "Ask how easy it is to leave later, and what you can take with you."] },
        { heading: `When ${b} makes sense`, text: [`Choose ${b} when it does better on the things you scored highest.`, "Look at its limits as well as its strengths.", "A short trial shows more than a long comparison table."] },
        { heading: "Compare the full cost", text: ["Add setup, extras, upkeep and your own time to the price.", "Work out the cost for a whole year, not only the first month.", "Include the cost of switching, because it often decides the choice."] },
        { heading: "Try before you decide", text: ["Use the same task for both, and note how long it takes.", "Ask someone else to try it without help.", "Choose the one that needed fewer explanations."] },
      ],
      faq: [
        [`Which is better, ${a} or ${b}?`, "It depends on your main task. Score both against your three most important needs, then try them on one real job."],
        [`Can you use ${a} and ${b} together?`, "Sometimes. Give each one a clear job, so you don't do the same work twice."],
        ["How long should a trial last?", "Long enough to finish one real task from start to finish. One or two weeks is usually enough."],
        ["What's easy to forget?", "The cost of switching later, including your data, your habits and the time it takes to learn."],
      ],
      terms: [a, b, "full cost", "setup", "main task", "trial", "limits", "switching", "support", "upkeep", "needs", "comparison"],
      options: [[cap(a), "Jobs where it takes fewer steps", "Check its limits first"], [cap(b), "Needs you scored highest", "May take longer to learn"], ["Both", "Two clearly separate jobs", "Costs more to keep up"]],
      mistakes: ["Choosing by the longest feature list", "Looking only at the first month's price", "Skipping a trial with a real task"],
      gaps: ["The full cost over a year", "What each one does badly", "How to switch later"],
      keywords: [name, `${a} or ${b}`, `${b} vs ${a}`, `${a} vs ${b} cost`, `${a} alternatives`, `${b} alternatives`, `is ${a} better than ${b}`, `${a} pros and cons`, `${b} pros and cons`],
    };
  }
  if (how) {
    const task = how[1];
    return {
      id, name, kind: "howto", page: "", title: `${cap(name)}, step by step`,
      short: `Decide what a good result looks like, prepare what you need, then work in small steps. Check each step before you move on, so it's easy to fix a mistake.`,
      sections: [
        { heading: "Before you start", text: [`Before you ${task}, write down what a good result looks like.`, "Gather everything you need first, so you don't have to stop halfway.", "Set aside enough time to finish the first stage in one go."] },
        { heading: "Step by step", text: ["Start with the smallest version that works.", "Do one step at a time, and check it before you go on.", "Note what you changed, so you can undo it if you need to."] },
        { heading: "Check the result", text: ["Compare it with what you wrote down at the start.", "Ask someone who hasn't seen it to try it.", "Fix the biggest problem first, then check again."] },
        { heading: "Time and cost", text: ["Your first try usually takes longer than you expect, so leave room for a second one.", "List what you need to buy, borrow or learn.", "Spend money only where it saves a lot of time or improves the result."] },
        { heading: "Keep improving it", text: ["Decide when you'll look at it again.", "Keep a short list of what worked and what didn't.", "Make one change at a time, so you know what helped."] },
      ],
      faq: [
        [`How long does it take to ${task}?`, "It depends on your experience. Plan for your first try to take about twice as long as you think."],
        [`What do you need to ${task}?`, "A clear goal, the right materials and time to check each step. Write a short list before you begin."],
        [`Can a beginner ${task}?`, "Yes. Start with a small version, check it, and add the details later."],
        ["What's the most common mistake?", "Trying to do everything at once. Small steps make problems easier to find and fix."],
      ],
      terms: [core.replace(/^how to\s+/, ""), "goal", "preparation", "first step", "checklist", "time", "cost", "common mistakes", "test", "result", "beginners", "improvements"],
      options: [["Start small", "Learning as you go", "Takes more than one round"], ["Follow a checklist", "Jobs you'll repeat", "Takes time to write"], ["Get help", "Work that's hard to undo", "Costs more"]],
      mistakes: ["Starting without a clear goal", "Changing several things at once", "Skipping the final check"],
      gaps: ["A checklist to follow while you work", "How long each step takes", "How to fix common problems"],
      keywords: [name, `${name} for beginners`, `${name} step by step`, `${name} at home`, `${name} for free`, `${name} checklist`, `easy way to ${task}`, `how long does it take to ${task}`, `what do you need to ${task}`],
    };
  }
  const more = [`best ${core}`, `${core} for beginners`, `how to choose ${core}`, `${core} checklist`, `${core} tips`, `${core} for winter`, `lightweight ${core}`, `${core} care`, `${core} mistakes`];
  const gear = GEAR.exec(core);
  if (gear) {
    const items = `${gear[1]}${/s$/.test(gear[1]) ? "" : "s"}${gear[2]}`;
    return {
      id, name: core, kind: "guide", page: "", title: `${cap(items)}: how to choose`,
      short: `Choose ${items} for the weather and trips you do most. Check the fit and the weather limits first, then compare weight, materials and price.`,
      sections: [
        { heading: "Start with your trips", text: ["Think about the coldest, wettest day you'll really use it.", "A short trip near home needs less than several days in the hills.", `If you go out all year, choose ${items} for the season you go out most.`] },
        { heading: "Get the fit and size right", text: ["Try it with the clothes and gear you'll use with it.", "Move around in it for at least ten minutes before you decide.", "If you're between sizes, think about the layers you'll add in winter."] },
        { heading: "Compare weight and materials", text: ["Lighter options are easier to carry, but they often cost more and wear out sooner.", "Thicker materials last longer on rough ground.", "Check how quickly it dries, because wet gear is heavy and cold."] },
        { heading: "Decide what to spend", text: ["Spend more on gear that keeps you warm, dry or safe.", "Last season's version is often nearly the same for less.", "Good second-hand gear is fine if you check the seams, zips and straps."] },
        { heading: "Look after it", text: ["Clean it as the label says, and dry it fully before you put it away.", "Store it loosely somewhere cool and dry.", "Fix small damage early, before it spreads."] },
      ],
      faq: [
        [`How long do ${items} last?`, "It depends on how often you use them and how well you look after them. Check for wear before each trip."],
        [`Are expensive ${items} worth it?`, "They can be if you go out often or in bad weather. For a few easy trips a year, a simple option is usually enough."],
        ["Should you buy online or in a shop?", "Try things on in a shop if you can. If you buy online, check the size chart and the returns policy first."],
        ["What should beginners buy first?", "Start with a simple option that fits well. You'll learn what you need after a few trips."],
      ],
      terms: [core, "fit", "weight", "waterproof", "season", "materials", "packed size", "layers", "durability", "care", "price", "weather"],
      options: [["Simple", "Short trips in good weather", "Heavier, with fewer features"], ["All-round", "Most trips, most of the year", "Not the lightest"], ["Lightweight", "Long trips on foot", "Costs more and needs more care"]],
      mistakes: ["Buying for one rare trip", "Ignoring the fit", "Putting it away damp"],
      gaps: ["What it weighs once it's packed", "How it copes with rain", "How to look after it"],
      keywords: [core, ...more],
    };
  }
  if (isOutdoors(text)) {
    return {
      id, name: core, kind: "guide", page: "", title: `${cap(core)}: a beginner's guide`,
      short: `Start ${core} with a short, easy trip close to home. Check the forecast, tell someone your plan, and pack for weather a little worse than you expect.`,
      sections: [
        { heading: "Plan an easy first trip", text: ["Choose somewhere close, with an easy way to turn back.", "Check the forecast the night before and again that morning.", "Tell someone where you're going and when you'll be back."] },
        { heading: "Pack the basics", text: ["Take water, food, a warm layer and a waterproof jacket, even on a short trip.", "Carry a light, a map you can use offline and a small first aid kit.", "Put the things you'll need quickly at the top of your bag."] },
        { heading: "Dress in layers", text: ["Wear a thin layer that dries quickly next to your skin.", "Add warmth in the middle and something windproof or waterproof on top.", "Take a layer off before you start to sweat."] },
        { heading: "Know when to turn back", text: ["Set a turnaround time before you leave, and stick to it.", "Turn back if the weather changes or someone is cold or very tired.", "Getting home safely matters more than finishing."] },
        { heading: "Leave it as you found it", text: ["Take all your rubbish home, including food scraps.", "Stay on the path where there is one.", "Check local rules on fires, camping and dogs before you go."] },
      ],
      faq: [
        [`Is ${core} good for beginners?`, "Yes, if you keep the first trip short, choose good weather and go with someone experienced."],
        [`What do you need for ${core}?`, "Start with water, food, layers, a waterproof jacket, a light and a map. Add anything else once you know you need it."],
        [`When is the best time for ${core}?`, "Choose settled weather with plenty of daylight while you learn what suits you."],
        [`How much does ${core} cost?`, "You can borrow or hire most of what you need for a first trip. Buy gear once you know what you'll use."],
      ],
      terms: [core, "forecast", "layers", "waterproof", "route", "map", "water", "first aid", "daylight", "turnaround time", "beginners", "safety"],
      options: [["Short day trip", "Learning the basics", "You won't go as far"], ["Full day", "Seeing more", "Needs more food and planning"], ["Overnight", "Quiet evenings outdoors", "More to carry"]],
      mistakes: ["Starting with a trip that's too long", "Not checking the forecast", "Leaving without telling anyone"],
      gaps: ["A first trip to copy", "A simple packing list", "When to turn back"],
      keywords: [core, ...more],
    };
  }
  return {
    id, name: core, kind: "guide", page: "", title: `${cap(core)}: a practical guide`,
    short: `Start with the problem you want to solve, then compare a few options for ${core} on cost, effort and results. Test one on a small scale before you commit.`,
    sections: [
      { heading: "Start with the problem", text: [`Write down the one problem you want ${core} to solve.`, "Note how you handle it now, and what that costs you in time or money.", "Use this later to see whether things have improved."] },
      { heading: "How to choose", text: ["List what you can't do without, and keep it short.", `Compare a few options for ${core} against that list.`, "Prefer something simple that you'll use over something bigger that you won't."] },
      { heading: "What it costs", text: ["Add setup, training and upkeep to the price.", "Work out the cost for a whole year, so you can compare options fairly.", "Keep some of your budget for changes after the first few weeks."] },
      { heading: "Get started", text: ["Begin with one small project and a clear end date.", "Choose one person to look after it.", "Write down each step as you go, so others can follow it."] },
      { heading: "Check that it's working", text: ["Choose one or two numbers that show progress.", "Check them at the same time each week.", "Keep what helps, and stop what doesn't."] },
    ],
    faq: [
      [`How do you get started with ${core}?`, "Choose one small project with a clear goal and end date. Learn from it before you do more."],
      [`How much does ${core} cost?`, "Costs vary a lot. Add the price, setup, upkeep and your time, then compare a full year."],
      [`Is ${core} worth it?`, "It is when it solves a problem you have often. A small test is the safest way to find out."],
      [`What should you look for in ${core}?`, "Look for what you can't do without, clear costs, and an easy way to stop or switch later."],
    ],
    terms: [core, "goal", "cost", "setup", "upkeep", "small test", "results", "options", "budget", "checklist", "beginners", "improvements"],
    options: [["Simple", "Getting started quickly", "Fewer choices later"], ["Balanced", "Regular use", "Takes some setup"], ["Advanced", "Complex needs", "Costs more and takes longer to learn"]],
    mistakes: ["Choosing before you know the problem", "Forgetting setup and upkeep costs", "Starting too big"],
    gaps: ["A clear way to compare costs", "A first project to copy", "How to tell whether it's working"],
    keywords: [core, `best ${core}`, `${core} for beginners`, `${core} cost`, `how to choose ${core}`, `${core} checklist`, `${core} tips`, `${core} ideas`, `is ${core} worth it`, `${core} alternatives`],
  };
}

/**
 * What a question is about. Some of the app's questions are a paragraph of instructions with the subject in quotes, such as
 * "What should … article about “winter tents” cover? List the key subtopics…". A short search is returned as it is.
 */
export function askedAbout(text: string): string {
  const q = text.replace(/\s+/g, " ").trim(), long = q.split(" ").length > 12 || /[.?!]\s+\S/.test(q);
  if (!long) return q;
  const first = q.split(/(?<=[.?!])\s+/)[0], piece = /\b(?:article|guide|blog post|post|page|piece)\s+(?:about|on)\s+/i.exec(first), quoted = /[“"]([^”"]{2,120})[”"]/.exec(piece ? first.slice(piece.index) : first)?.[1];
  const about = quoted ?? (piece ? first.slice(piece.index + piece[0].length).replace(/\s+(?:cover|include|say|need|explain)\b.*$/i, "") : first);
  return about.replace(/[?.!,:;]+$/, "").trim() || q;
}
/** Whether a question asks what an article should cover. */
export const asksForPlan = (text: string): boolean => /\b(?:article|guide|post|page|piece)\b.{0,200}\bcover\b/i.test(text) && /\b(?:subtopics|must-include|key points|questions)\b/i.test(text);

/** Which general guide a topic is, or its own id when it's one of the sample site's. Used to find its claims. */
export function kindOf(t: Topic): string {
  if (SITE_TOPICS.includes(t)) return t.id;
  if (t.sections[0].heading === "Start with your trips") return "gear";
  if (t.sections[0].heading === "Plan an easy first trip") return "trip";
  return t.kind === "howto" ? "task" : t.kind === "vs" ? "" : "project";
}

/** Whether a piece of writing is about the outdoors. Any gear guide is, even when its name isn't one of isOutdoors' words, such as "snowshoes". */
export const topicIsOutdoors = (t: Topic): boolean => SITE_TOPICS.includes(t) || isOutdoors(t.name) || kindOf(t) === "gear";

/** Which kind in SECOND_LOOKS has articles about a subject. */
const kindAbout = (subject: string): string => Object.keys(SECOND_LOOKS).find((k) => tidySubject(SECOND_LOOKS[k].subject) === subject) ?? kindOf(topicFor(subject));

/** An article that makes the claims in the seeded documents (field-notes.ts), or null when there aren't any for its subject. */
function fieldNotes(subject: string): Topic | null {
  const said = (FIELD_NOTES[kindAbout(subject)] ?? []).filter((n) => n.stance !== "unclear").map((n) => n.says);
  if (!said.length) return null;
  const headings = ["What we keep coming back to", "Things worth knowing", "More from our notes"];
  return {
    id: `field-notes-${subject.replace(/[^a-z0-9]+/gi, "-")}`.slice(0, 80), name: `field notes on ${subject}`, kind: "guide", page: "", title: `Field notes on ${subject}`,
    short: `These are short notes on ${subject}. We write them down as we go, and update them when we learn something new.`,
    sections: headings.flatMap((heading, i) => { const text = said.slice(i * 3, i * 3 + 3); return text.length ? [{ heading, text }] : []; }),
    faq: [["How do we use these notes?", "We go back to them before each trip, and compare them with what other guides say."]],
    terms: [subject, "notes", "trips", "care", "weather", "guides"],
    options: [["Short notes", "A quick check before a trip", "They leave out some detail"], ["A full guide", "Learning the basics", "It takes longer to read"], ["Your own notes", "Trips you repeat", "They take time to build up"]],
    mistakes: ["Relying on one source", "Not writing down what you learn"], gaps: ["Short notes to check before a trip"], keywords: [`${subject} notes`, `notes on ${subject}`],
  };
}

/**
 * An article on another site that disagrees with one or two things in the main guide or the field notes. Fact-checks
 * use these, so a disputed claim always has a real page behind it. None of those articles' claims are in it.
 */
function secondLook(subject: string): Topic {
  const kind = kindAbout(subject), main = topicFor(subject), said = [...new Set([...(SECOND_LOOKS[kind]?.points ?? []).map(([, instead]) => instead), ...(FIELD_NOTES[kind] ?? []).flatMap((n) => n.instead ?? [])])];
  return {
    id: `second-look-${main.id}`.slice(0, 80), name: `a second look at ${subject}`, kind: "guide", page: "", title: `A second look at ${subject}`,
    short: `Most guides to ${subject} say much the same thing. Here's where our advice is different.`,
    sections: [
      ...said.map((text, i) => ({ heading: ["What we'd do differently", "Something else we'd change", "One more thing we'd change"][Math.min(i, 2)], text: [text, "What works for you depends on where you go and how often."] })),
      { heading: "Why guides disagree", text: ["Guides are often written for different places, weather and budgets.", "Some advice is also several years old, so check when a guide was last updated."] },
      { heading: "How to decide", text: ["Think about which guide's writer goes to places like yours.", "If two guides disagree, start with the more careful advice."] },
    ],
    faq: [["Which advice should you follow?", "Choose the advice that fits where you go. If you're not sure, be careful and learn as you go."]],
    terms: [subject, "different advice", "conditions", "weather", "budget", "updated", "experience"],
    options: [["The usual advice", "Most people, most of the time", "It can be out of date"], ["A different view", "Unusual conditions", "It may not suit you"], ["Your own notes", "Trips you repeat", "They take time to build up"]],
    mistakes: ["Following advice written for somewhere else", "Not checking when a guide was updated"], gaps: ["Why guides disagree", "When the usual advice doesn't fit"], keywords: [`${subject} advice`, `${subject} compared`],
  };
}

/** An article that covers a subject in general terms, and neither agrees nor disagrees with the main guide's claims. */
function commonQuestions(subject: string): Topic {
  return {
    id: `questions-${subject.replace(/[^a-z0-9]+/gi, "-")}`.slice(0, 80), name: `common questions about ${subject}`, kind: "guide", page: "", title: `Common questions about ${subject}`,
    short: `These are the questions readers send us most often about ${subject}, and where to find good answers.`,
    sections: [
      { heading: "What do people ask most?", text: ["Most readers ask what to buy first, how much to spend and what they can leave out.", "The answers depend on your plans, so we ask about those first."] },
      { heading: "Where should you look for answers?", text: ["Start with the maker's instructions.", "Local clubs are helpful, because their members know your area.", "Compare more than one guide before you decide."] },
      { heading: "How can you ask a better question?", text: ["Say where you're going and when.", "Say what you have already, and what you've tried."] },
    ],
    faq: [["Can we answer your question?", "Send it to us, and we may include it next time."]], terms: [subject, "questions", "readers", "answers", "instructions", "local clubs"],
    options: [["The instructions", "Details about one product", "They can be hard to follow"], ["A local club", "Advice about your area", "You need to find one"], ["A guide", "Learning the basics", "It may not cover your plans"]],
    mistakes: ["Asking without saying where you're going"], gaps: ["Where to find reliable answers"], keywords: [`questions about ${subject}`, `${subject} help`],
  };
}

/** The topic for any text: one of the sample site's own, or general text built around the subject. */
export function topicFor(text: string): Topic {
  const t = String(text ?? "").slice(0, 400);
  const extra = /^\s*(a second look at|common questions about|field notes on)\s+(.{3,120})$/i.exec(t);
  if (extra && !/^(a second look at|common questions about|field notes on)/i.test(extra[2])) {
    const subject = tidySubject(extra[2]) || extra[2], made = /^a/i.test(extra[1]) ? secondLook(subject) : /^c/i.test(extra[1]) ? commonQuestions(subject) : fieldNotes(subject);
    if (made) return made;
  }
  // The more exact matches come before the broad ones (any tent, any trail shoe).
  const order = ["boots-vs-runners", "waterproof-tent", "down-synthetic", "sleeping-bag", "stove", "base-layer", "day-hike", "trail-shoes", "backpack", "winter-tent"];
  for (const id of order) {
    const w = WRITTEN.find((x) => x.id === id)!;
    // The same item isn't enough: "choose a sleeping bag" mustn't get the guide to washing one.
    if (w.match.test(t) && (w.kind === "vs" || w.id === "waterproof-tent" || w.id === "day-hike" || !!w.care === CARE.test(t))) return w;
  }
  return general(t);
}

/** Every sentence of a topic, in reading order. */
export const topicSentences = (t: Topic): string[] => [t.short, ...t.sections.flatMap((s) => s.text)];
