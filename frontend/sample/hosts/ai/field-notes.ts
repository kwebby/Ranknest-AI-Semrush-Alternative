/**
 * What "Field notes on…" articles say. They cover the claims in the articles AI Flow opens with
 * (../../seed/content.mjs), and the general tips in new articles (writing.ts), so fact-checking one finds pages that
 * agree or disagree with it.
 *
 * SAFETY: general advice only. Never name a brand, a person, a product, a study or a test result, and never disagree
 * with safety advice. A test fails if a seeded article has fewer than two claims with sources.
 */
export interface Note {
  /**
   * The exact words in an article: whole sentences from one paragraph or list item, or a table's headings and one
   * row. Left out when they're the same as `says`.
   */
  from?: string;
  /** The claim, which must make sense by itself. */
  says: string;
  /** "unclear" claims aren't on any page, so they're unverified. */
  stance: "supported" | "disputed" | "unclear";
  /** What "A second look at…" says instead, when it's disputed. */
  instead?: string;
}

/** For each kind in SECOND_LOOKS. */
export const FIELD_NOTES: Record<string, Note[]> = {
  "trail-shoes": [
    { from: "Mud and wet grass: look for deep lugs, 5 mm or more, with wide gaps so mud falls out.", says: "Mud and wet grass need lugs of 5 mm or more, with wide gaps so mud falls out.", stance: "supported" },
    { from: "Gravel and forest paths: lugs of 3 to 4 mm are enough, and they last longer.", says: "Lugs of 3 to 4 mm are enough for gravel and forest paths, and they last longer.", stance: "supported" },
    { from: "Feet swell on long runs, so try shoes on later in the day.", says: "Feet swell on long runs.", stance: "supported" },
    { says: "Roads wear soft lugs down quickly.", stance: "supported" },
    { from: "Most pairs lose their grip before their cushioning.", says: "Most trail running shoes lose their grip before their cushioning.", stance: "disputed", instead: "Foam often goes flat before the lugs wear down, so a shoe can still grip well after its cushioning has gone." },
    { from: "A shoe that holds well in soft mud can feel unsteady on hard rock, and the reverse is just as true.", says: "A shoe that holds well in soft mud can feel unsteady on hard rock.", stance: "unclear" },
    { says: "Mud needs deep lugs with wide gaps.", stance: "supported" },
    { says: "Rock needs soft rubber and a plate.", stance: "disputed", instead: "Many runners don't need a plate on rock, because a firm midsole protects their feet well enough." },
    { says: "Gravel needs shorter lugs that last.", stance: "supported" },
  ],
  "stove": [
    { from: "Allow about 25 g of gas per person each day for hot drinks and one cooked meal.", says: "Hot drinks and one cooked meal take about 25 g of gas per person each day.", stance: "supported" },
    { from: "Gas pressure drops as it gets colder.", says: "The gas pressure in a canister drops as it gets colder.", stance: "supported" },
    { from: "Cook behind a rock or a pack, and never wrap a windshield around a canister, because it can overheat.", says: "A gas canister can overheat if you wrap a windshield around it.", stance: "supported" },
    { from: "Wind costs more fuel than cold does.", says: "Wind makes a camping stove use more fuel than cold does.", stance: "disputed", instead: "In a hard frost, the cold can make a stove use more fuel than a light wind does." },
  ],
  "waterproof-tent": [
    { from: "Reproof a tent about once a year, or when water soaks in instead of forming drops.", says: "A tent needs reproofing about once a year, or when water soaks in instead of forming drops.", stance: "supported" },
    { from: "Don't use detergent, because it removes the coating.", says: "Detergent removes a tent's waterproof coating.", stance: "supported" },
    { from: "Mildew does more damage than rain.", says: "Mildew does more damage to a tent than rain does.", stance: "disputed", instead: "Rain that gets in through worn seams often does more damage to a tent than mildew, so check the seams first." },
    { from: "Spray the outside evenly while it's damp, then wipe off any extra after a few minutes.", says: "Reproofing spray works best on damp fabric.", stance: "unclear" },
  ],
  "gifts": [
    { from: "Offer to pay for a repair or a reproof. It keeps favourite kit going for longer.", says: "Repairs and reproofing make outdoor kit last longer.", stance: "supported" },
    { from: "An insulated bottle for hot drinks at the top.", says: "An insulated bottle can keep drinks hot until you reach the top.", stance: "supported" },
    { from: "A repair kit. Tape, a needle and patches. Small, and useful for years.", says: "A small repair kit stays useful for years.", stance: "disputed", instead: "Tape and patches become less sticky over time, so a repair kit needs new ones every year or two." },
    { from: "Warm socks. Almost everyone needs another pair.", says: "Almost every hiker needs another pair of warm socks.", stance: "unclear" },
  ],
  "down-synthetic": [
    { says: "A well-kept down jacket can stay warm for many winters.", stance: "supported" },
    { from: "Synthetic filling flattens sooner, especially if it's stored squashed in a bag.", says: "Synthetic filling flattens sooner than down, especially if it's stored squashed in a bag.", stance: "supported" },
    { from: "Down | Synthetic | When it's wet | Loses most of its warmth | Keeps some warmth", says: "Down loses most of its warmth when it's wet, but synthetic filling keeps some.", stance: "supported" },
    { from: "Down | Synthetic | Packed size | Smaller | Larger", says: "A down jacket packs smaller than a synthetic one.", stance: "supported" },
    { from: "Down | Synthetic | Washing | Needs care and a long, gentle dry | Simple", says: "A synthetic jacket is simpler to wash than a down one.", stance: "unclear" },
  ],
  "day-hike": [
    { from: "About half a litre of water for each hour of walking.", says: "You need about half a litre of water for each hour of walking.", stance: "supported" },
    { from: "Cotton layers, which stay wet.", says: "Cotton layers stay wet.", stance: "supported" },
    { from: "Head torch, even in summer.", says: "It's worth taking a head torch on a day hike, even in summer.", stance: "supported" },
    { from: "Lunch, and one extra snack.", says: "Lunch and one extra snack are enough food for a day hike.", stance: "disputed", instead: "We'd pack at least two extra snacks, because a delay can add hours to a day hike." },
  ],
  "sleeping-bag": [
    { from: "Dry it on low heat with two clean tennis balls. This can take several hours.", says: "A sleeping bag can take several hours to dry on low heat.", stance: "supported" },
    { from: "Feel for lumps. If you find any, it isn't dry yet.", says: "Lumps in the filling mean that a sleeping bag isn't dry yet.", stance: "supported" },
    { from: "Wash a sleeping bag only when it smells or has lost its loft.", says: "A sleeping bag only needs washing when it smells or has lost its loft.", stance: "disputed", instead: "We'd wash a sleeping bag you use often about once a year, even if it doesn't smell, because body oils slowly flatten the filling." },
    { from: "Rinse it twice.", says: "A sleeping bag needs two rinses.", stance: "unclear" },
  ],
  "boots-vs-runners": [
    { says: "For day hikes with a light pack, most people are more comfortable in trail runners.", stance: "supported" },
    { says: "Boots are more useful with a heavy pack, in snow, or on rough ground without a path.", stance: "supported" },
    { says: "Trail runners get wet sooner, but they also dry sooner.", stance: "supported" },
    { says: "Trail runners need little breaking in.", stance: "disputed", instead: "We'd wear new trail runners on two or three short walks before a long one, because some pairs rub at the heel." },
    { says: "Waterproof boots keep water out until it comes over the top.", stance: "unclear" },
  ],
  // General tips, for new articles about any other outdoor subject.
  "trip": [
    { says: "Gear that suits your usual weekends gets used more and costs less in the end.", stance: "supported" },
    { says: "Something that works well on a dry summer day can struggle in wind, rain or cold.", stance: "supported" },
    { says: "Small problems grow over a long day.", stance: "supported" },
    { says: "Cheaper gear often does the same main job and weighs a little more.", stance: "supported" },
    { says: "Local clubs and shops know the ground, the weather and the usual problems.", stance: "supported" },
    { from: "Ten minutes of care can add years of use.", says: "Ten minutes of care after a trip can add years to the life of your gear.", stance: "unclear" },
  ],
  // And for new articles about anything else.
  "project": [
    { says: "A short test shows you more than a long plan, and it costs less if you change your mind.", stance: "supported" },
    { from: "Ask someone who wasn't involved to look at it. They'll notice missing steps and unclear words that you can't see any more.", says: "Someone who wasn't involved will notice missing steps and unclear words that you can't see any more.", stance: "supported" },
    { says: "If you change three things and the result improves, you won't know which one helped.", stance: "supported" },
    { says: "Setup, learning and regular upkeep often take more time than the main job.", stance: "supported" },
    { says: "Many problems come from unclear steps, not missing tools.", stance: "supported" },
    { says: "When everyone is responsible, small problems wait too long.", stance: "unclear" },
    { says: "A short check each month catches problems while they're still easy to fix.", stance: "supported" },
  ],
};
