/**
 * Each made-up business's whole review history (./local-world.ts sets how many there are, when they came and their
 * stars). Here: who wrote them, what they say, and the owner's answers. Review k is always the same review, so a
 * business's history only grows: newer reviews appear on top as days pass, and older ones never change.
 *
 * Made-up people only, with no photos (`profile_image_url` and `images` are null). Texts mention what people
 * mention: staff, waiting, price, cleanliness, parking and the services each kind of business offers.
 */
import { createHash } from "node:crypto";
import { sampleNow, seeded } from "../../world";
import { stamp } from "./envelope";
import { reviewCount, reviewStars, reviewTime, SURNAMES, type Biz } from "./local-world";

const FIRST = ["Maria", "James", "Priya", "Daniel", "Sofia", "Michael", "Aisha", "Chris", "Emily", "Jordan", "Hannah", "Carlos", "Mei", "Tom", "Olivia", "Ahmed", "Rachel", "Kevin", "Laura", "Andre", "Grace", "Ben", "Fatima", "Josh", "Natalie", "Luis", "Chloe", "Sam", "Megan", "Ryan", "Isabel", "Tyler", "Nadia", "Jake", "Alicia", "Omar", "Katie", "Victor", "Jasmine", "Matt", "Elena", "Brandon", "Tanya", "Derek", "Monica", "Ian", "Rosa", "Kyle", "Leah", "Hugo", "Amy", "Raj", "Sara", "Nick", "Holly", "Sean", "Gabby", "Peter", "Anna", "Marcus", "Ellie", "Dan", "Lucy", "Theo", "Zoe", "Will", "Kim", "Eric", "Joy", "Paul"];

/** Sentences by topic, kind and bad. {lead} is the business's main person, {staff} someone else there. */
const SAY: Record<string, { good: string[]; bad: string[] }> = {
  staff: { good: ["The front desk team, especially {staff}, made everything easy.", "Everyone was friendly from the moment I walked in.", "{staff} was warm and welcoming and remembered my name.", "Staff were kind and patient with all my questions."], bad: ["The front desk was short with me.", "Felt rushed by the staff the whole time."] },
  dentist: { good: ["{lead} explained every step before starting.", "{lead} has a very gentle touch.", "{lead} took time to answer my questions and never rushed me.", "I trust {lead} completely with my family's teeth."], bad: ["{lead} seemed in a hurry and didn't explain much."] },
  doctor: { good: ["{lead} explained everything clearly and the plan is working.", "{lead} listened properly before doing anything.", "After a few visits with {lead} I'm moving without pain again."], bad: ["{lead} barely spoke to me before starting."] },
  hygienist: { good: ["My hygienist {staff} was thorough and gentle.", "{staff} did a great cleaning and gave me useful tips."], bad: ["The cleaning felt rushed."] },
  wait: { good: ["I was seen right at my appointment time.", "No waiting around, they were right on time.", "Barely any wait even on a busy afternoon."], bad: ["Waited 40 minutes past my appointment time.", "Long wait even though I had booked."] },
  price: { good: ["Prices were fair and clearly explained up front.", "Good value for the quality.", "They gave me a written quote and stuck to it."], bad: ["More expensive than I expected.", "The final bill was higher than the quote.", "Pricey for what you get."] },
  insurance: { good: ["They handled my insurance without any fuss.", "Billing was straightforward and they checked my coverage in advance."], bad: ["Billing was confusing and took weeks to sort out."] },
  clean: { good: ["The place is spotless.", "Very clean and modern.", "Everything felt clean and well kept."], bad: ["The waiting area could have been cleaner."] },
  parking: { good: ["Parking is easy, there's a lot right out front.", "Plenty of parking nearby."], bad: ["Parking is a nightmare around here.", "Hard to find parking nearby."] },
  booking: { good: ["Booking online took two minutes.", "Easy to get an appointment the same week.", "They texted a reminder the day before, which I appreciated."], bad: ["Hard to get an appointment.", "They moved my appointment the day before."] },
  pain: { good: ["I get anxious about this and they made it painless.", "Zero pain, which I did not expect."], bad: ["It hurt more than it should have."] },
  service: { good: ["I came in for {service} and I'm really happy with the result.", "Their {service} is excellent.", "Great experience with {service}."], bad: ["Not impressed with the {service}."] },
  tech: { good: ["{staff} showed up on time and knew exactly what to do.", "The technician, {staff}, was polite and wore shoe covers inside.", "{staff} walked me through the options before starting."], bad: ["The technician didn't seem sure what he was doing."] },
  arrival: { good: ["They arrived within the window they gave me.", "Called in the morning and they were here by lunch."], bad: ["They showed up three hours late without a call.", "Nobody came during the window they gave me."] },
  communication: { good: ["Great communication from start to finish.", "They kept me updated the whole way.", "Quick replies to every message."], bad: ["Hard to reach anyone on the phone.", "No updates unless I chased them."] },
  fix: { good: ["Problem fixed on the first visit.", "Everything has worked perfectly since.", "They found the real cause instead of patching it."], bad: ["The problem came back two weeks later.", "Had to call them out a second time."] },
  crew: { good: ["The crew was tidy and hard working.", "The team cleaned up after themselves every day."], bad: ["The crew left a mess behind."] },
  barista: { good: ["The baristas are friendly and know their stuff.", "{staff} makes the best flat white around."], bad: ["The barista got my order wrong twice."] },
  coffee: { good: ["The coffee is consistently excellent.", "Great espresso, and the {service} is a must.", "Smooth, well balanced coffee every time."], bad: ["Coffee was lukewarm and bitter."] },
  food: { good: ["The food was outstanding.", "Everything we ordered was full of flavor.", "Generous portions and fresh ingredients.", "The pastries alone are worth the trip."], bad: ["The food was bland.", "My dish came out cold."] },
  vibe: { good: ["Cozy atmosphere with good music.", "Lovely space with lots of natural light.", "Relaxed vibe, great for catching up with friends."], bad: ["Way too loud to have a conversation."] },
  wifi: { good: ["Fast wifi and plenty of outlets, great place to work.", "Good spot to get some work done."], bad: ["The wifi kept dropping."] },
  seating: { good: ["Lots of seating, including a nice patio.", "Plenty of tables even on weekends."], bad: ["Never anywhere to sit."] },
  server: { good: ["Our server {staff} was attentive without hovering.", "Service was quick and friendly."], bad: ["Service was slow and we had to flag someone down."] },
  stylist: { good: ["{staff} listened to exactly what I wanted.", "My stylist {staff} is amazing, I won't go anywhere else."], bad: ["My stylist didn't listen to what I asked for."] },
  result: { good: ["Really happy with the result.", "Exactly what I asked for.", "Best result I've had in years."], bad: ["Not what I asked for.", "Had to get it fixed somewhere else."] },
  barber: { good: ["{staff} gives the cleanest fade around.", "Great cut, sharp lines and a good chat."], bad: ["Uneven cut and very rushed."] },
  trainer: { good: ["{staff} put together a plan that actually works for me.", "The trainers are knowledgeable and encouraging."], bad: ["The trainers seem more interested in their phones."] },
  equipment: { good: ["Plenty of equipment and it's well maintained.", "Never have to wait for a rack."], bad: ["Half the machines were out of order."] },
  crowd: { good: ["Never too crowded, even after work.", "Friendly members and no attitude."], bad: ["Packed after five, you'll wait for everything."] },
  flowers: { good: ["The flowers were fresh and lasted almost two weeks.", "Beautiful arrangement, even better than the photos."], bad: ["The flowers wilted after two days."] },
  delivery: { good: ["Delivered on time with a lovely handwritten card.", "Same day delivery worked perfectly."], bad: ["Delivery was late and the arrangement looked nothing like the photo."] },
  lawyer: { good: ["{lead} was sharp, honest and realistic about my case.", "{lead} fought hard for me and it paid off."], bad: ["Took forever to get answers about my case."] },
  agent: { good: ["{staff} knew the neighborhood inside out.", "Our agent {staff} negotiated a great price."], bad: ["Our agent was hard to get hold of."] },
  honest: { good: ["Honest people who don't upsell.", "They told me what didn't need fixing, which I respect."], bad: ["Felt like they were upselling me."] },
  mechanic: { good: ["{staff} explained the problem in plain English.", "The car runs better than it has in years."], bad: ["They kept the car three days longer than promised."] },
  vet: { good: ["{lead} was gentle with our nervous dog.", "{lead} took the time to explain every option."], bad: ["Felt rushed and the bill was a shock."] },
  pet: { good: ["Our cat actually seemed relaxed here.", "They treat every pet like their own."], bad: ["Our dog came out very stressed."] },
  groomer: { good: ["{staff} did a beautiful job with our doodle.", "Our pup came home fluffy and happy."], bad: ["The cut was uneven and they rushed it."] },
};
const OPEN: Record<number, string[]> = {
  5: ["Fantastic experience.", "Highly recommend!", "Can't say enough good things.", "Five stars, easily.", "So glad I found this place.", "", ""],
  4: ["Really good overall.", "Solid experience.", "Very good, with one small gripe.", ""],
  3: ["Mixed feelings.", "It was fine.", "Decent but not great.", "Some good, some not so good."],
  2: ["Disappointing.", "Not great this time.", "Expected more."],
  1: ["Terrible experience.", "Avoid.", "Really disappointed.", "Would give zero stars if I could."],
};
const CLOSE: Record<number, string[]> = {
  5: ["Will definitely be back.", "Already recommended them to friends.", "Thank you!", "Wouldn't go anywhere else.", "", ""],
  4: ["Would come back.", "Still recommend.", ""],
  3: ["Might try again.", "Hope it improves.", ""],
  2: ["Probably won't return.", ""],
  1: ["Never again.", "Save yourself the trouble.", ""],
};
const THANKS = ["Thank you so much, {name}! We're so glad you had a great visit.", "Thanks for the kind words, {name}. See you next time!", "We really appreciate you taking the time to leave a review, {name}.", "Thank you, {name}! The team will be thrilled to read this.", "{name}, thank you! It was a pleasure having you."];
const NOTED = ["Thanks for the feedback, {name}. We'd love to hear more about how we can do better.", "Thank you for the honest review, {name}. We're working on exactly this.", "Hi {name}, thanks for letting us know. We hope to see you again and do better."];
const SORRY = ["{name}, we're sorry to hear this. Please call us at {phone} so we can make it right.", "We're sorry your visit fell short, {name}. We've shared your feedback with the team and would like to talk it through.", "Hi {name}, this isn't the experience we want for anyone. Please reach out so we can look into it."];

const pick = <T,>(list: readonly T[], r: number): T => list[Math.floor(r * list.length) % list.length];
const b64 = (s: string, n: number) => createHash("sha1").update(s).digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "").slice(0, n);

/** "3 days ago", the way Google writes it. */
export function timeAgo(ms: number, now = sampleNow().getTime()): string {
  const m = Math.max(0, (now - ms) / 60_000), h = m / 60, d = h / 24;
  if (m < 60) return m < 2 ? "a minute ago" : `${Math.floor(m)} minutes ago`;
  if (h < 24) return h < 2 ? "an hour ago" : `${Math.floor(h)} hours ago`;
  if (d < 7) return d < 2 ? "a day ago" : `${Math.floor(d)} days ago`;
  if (d < 30) return d < 14 ? "a week ago" : `${Math.floor(d / 7)} weeks ago`;
  if (d < 365) return d < 60 ? "a month ago" : `${Math.floor(d / 30)} months ago`;
  return d < 730 ? "a year ago" : `${Math.floor(d / 365)} years ago`;
}

export interface Review { k: number; at: number; stars: number }

/** Every review a business has at this moment, oldest first: just when and how many stars. */
export function history(b: Biz, now = sampleNow().getTime()): Review[] {
  return Array.from({ length: reviewCount(b, now) }, (_, i) => ({ k: i + 1, at: reviewTime(b, i + 1), stars: reviewStars(b, i + 1) }));
}

/** Who wrote review k. The same person every time. */
function author(b: Biz, k: number) {
  const r = (n: string) => seeded(`reviewer|${b.cid}|${k}|${n}`), first = pick(FIRST, r("first")), last = pick(SURNAMES, r("last")), style = r("style");
  const guide = r("guide") < 0.18;
  return {
    first, name: style < 0.55 ? `${first} ${last.charAt(0)}.` : style < 0.93 ? `${first} ${last}` : first, guide,
    reviews: guide ? 20 + Math.floor(r("count") ** 2 * 600) : 1 + Math.floor(r("count") ** 3 * 40), photos: guide ? Math.floor(r("photos") * 300) : Math.floor(r("photos") ** 2 * 10),
    id: `1${String(Math.floor(r("id1") * 1e10)).padStart(10, "0")}${String(Math.floor(r("id2") * 1e10)).padStart(10, "0")}`,
  };
}

function fill(text: string, b: Biz, r: (n: string) => number): string {
  const others = b.staff.slice(1);
  return text.replace("{lead}", b.staff[0]).replace("{staff}", pick(others.length ? others : b.staff, r("staff"))).replace("{service}", pick(b.services.length ? b.services : [b.category.plural], r("service")));
}

/** What review k says. Some reviews are stars only. */
export function reviewText(b: Biz, k: number, stars: number): string | null {
  const r = (n: string) => seeded(`review-text|${b.cid}|${k}|${n}`);
  if (r("empty") < 0.12) return null;
  const topics = [...b.category.topics, ...(b.services.length ? ["service"] : [])];
  const order = [...topics].sort((x, y) => seeded(`order|${b.cid}|${k}|${x}`) - seeded(`order|${b.cid}|${k}|${y}`));
  const goods = stars === 5 ? 1 + Math.floor(r("goods") * 3) : stars === 4 ? 1 + Math.floor(r("goods") * 2) : stars === 3 ? 1 : stars === 2 ? Math.floor(r("goods") * 2) : 0;
  const bads = stars === 5 ? 0 : stars === 4 ? (r("bads") < 0.4 ? 1 : 0) : stars === 3 ? 1 : stars === 2 ? 1 + Math.floor(r("bads") * 2) : 1 + Math.floor(r("bads") * 2);
  const lines: string[] = [];
  const opener = pick(OPEN[stars], r("open"));
  if (opener) lines.push(opener);
  order.slice(0, goods).forEach((t, i) => lines.push(fill(pick(SAY[t]?.good ?? SAY.service.good, r(`good${i}`)), b, (n) => r(`${n}${i}`))));
  order.slice(goods, goods + bads).forEach((t, i) => lines.push(fill(pick(SAY[t]?.bad ?? SAY.service.bad, r(`bad${i}`)), b, (n) => r(`${n}b${i}`))));
  if (stars >= 4 && r("where") < 0.12) lines.push(`Best ${b.category.plural.replace(/s$/, "")} in ${b.area.name.replace(/ CBD$/, "")}.`);
  const closer = pick(CLOSE[stars], r("close"));
  if (closer) lines.push(closer);
  const text = lines.join(" ").replace(/\s+/g, " ").trim();
  return text || null;
}

/** The owner's answer to review k, and when it was written, or null. Recent reviews may not have one yet. */
export function ownerAnswer(b: Biz, k: number, at: number, stars: number, first: string, now = sampleNow().getTime()): { text: string; at: number } | null {
  const r = (n: string) => seeded(`owner|${b.cid}|${k}|${n}`);
  if (!b.answers.rate || at < b.answers.since - 90 * 86_400_000 || r("answers") >= b.answers.rate * (stars <= 2 ? 1.15 : 1)) return null;
  const when = at + Math.round((2 + r("delay") ** 2 * 480 * (stars <= 2 ? 0.5 : 1)) * 3_600_000);
  if (when > now) return null;
  const sign = r("sign") < 0.35 ? ` – ${b.owner.split(" ").slice(0, b.owner.startsWith("Dr.") ? 3 : 1).join(" ")}` : "";
  const text = pick(stars >= 4 ? THANKS : stars === 3 ? NOTED : SORRY, r("text")).replace("{name}", first).replace("{phone}", b.phone);
  return { text: `${text}${sign}`, at: when };
}

const HIGHLIGHT_FOOD = new Set(["restaurant", "coffee", "bakery"]);
const money = (b: Biz) => (b.city.country === "United Kingdom" ? "£" : "$");

/** One `google_reviews_search` item, as DataForSEO sends it. */
export function reviewItem(b: Biz, review: Review, rank: number, now = sampleNow().getTime()): Record<string, unknown> {
  const { k, at, stars } = review, who = author(b, k), text = reviewText(b, k, stars), owner = ownerAnswer(b, k, at, stars, who.first, now);
  const r = (n: string) => seeded(`review-extra|${b.cid}|${k}|${n}`);
  const id = `ChZDSUhNMG9nS0VJQ0FnSUR${b64(`${b.cid}|${k}`, 22)}`;
  const highlights = HIGHLIGHT_FOOD.has(b.category.id) && text && r("hl") < 0.4
    ? [
      { feature: "Food", assessment: String(Math.max(1, Math.min(5, stars + (r("f") < 0.2 ? -1 : 0)))) }, { feature: "Service", assessment: String(Math.max(1, Math.min(5, stars + (r("s") < 0.25 ? -1 : 0)))) },
      { feature: "Atmosphere", assessment: String(Math.max(1, Math.min(5, stars + (r("a") < 0.3 ? -1 : 0)))) },
      ...(r("p") < 0.5 ? [{ feature: "Price per person", assessment: `${money(b)}${[10, 20, 30][Math.floor(r("pp") * 3)]}–${[20, 30, 50][Math.floor(r("pp") * 3)]}` }] : []),
    ]
    : text && b.services.length && r("hl") < 0.25 ? [{ feature: "Services", assessment: pick(b.services, r("svc")).replace(/^./, (c) => c.toUpperCase()) }] : null;
  return {
    type: "google_reviews_search", rank_group: rank, rank_absolute: rank, position: "right", xpath: null,
    review_text: text, original_review_text: null, time_ago: timeAgo(at, now), timestamp: stamp(new Date(at)),
    rating: { rating_type: "Max5", value: stars, votes_count: null, rating_max: 5 },
    reviews_count: who.reviews, photos_count: who.photos, local_guide: who.guide, profile_name: who.name,
    profile_url: `https://www.google.com/maps/contrib/${who.id}?hl=en`, review_url: `https://www.google.com/maps/reviews/data=!4m5!14m4!1m3!1m2!1s${who.id}!2s${id}?hl=en`, profile_image_url: null,
    owner_answer: owner?.text ?? null, original_owner_answer: null, owner_time_ago: owner ? timeAgo(owner.at, now) : null, owner_timestamp: owner ? stamp(new Date(owner.at)) : null,
    review_id: id, images: null, original_language: "en", translated_language: null, review_highlights: highlights,
  };
}

/** The reviews DataForSEO returns for a business: sorted as asked, up to `depth`. */
export function reviewsOf(b: Biz, sortBy: string, depth: number, now = sampleNow().getTime()): Record<string, unknown>[] {
  const all = history(b, now);
  const recency = (x: Review) => 0.5 ** ((now - x.at) / (365 * 86_400_000));
  const relevant = (x: Review) => (reviewText(b, x.k, x.stars)?.length ?? 0) * (0.4 + recency(x)) * (author(b, x.k).guide ? 1.3 : 1) * (0.8 + seeded(`relevant|${b.cid}|${x.k}`) * 0.4);
  const sorted = sortBy === "newest" ? [...all].sort((x, y) => y.at - x.at)
    : sortBy === "highest_rating" ? [...all].sort((x, y) => y.stars - x.stars || y.at - x.at)
      : sortBy === "lowest_rating" ? [...all].sort((x, y) => x.stars - y.stars || y.at - x.at)
        // "Most relevant": long, recent reviews and local guides first. Worked out only for the reviews that could make the cut.
        : [...all].sort((x, y) => y.at - x.at).slice(0, Math.min(all.length, Math.max(depth * 3, 60))).map((x) => ({ x, s: relevant(x) })).sort((a, c) => c.s - a.s).map(({ x }) => x)
          .concat([...all].sort((x, y) => y.at - x.at).slice(Math.max(depth * 3, 60)));
  return sorted.slice(0, depth).map((x, i) => reviewItem(b, x, i + 1, now));
}

/** The topics people mention most, as Google lists them ("place_topics"), with how many reviews mention each. */
export function topicsOf(b: Biz, votes: number): Record<string, number> {
  const names: string[] = [...b.services.slice(0, 4), ...b.staff.slice(0, 2), ...({
    dentist: ["front desk", "cleaning", "insurance"], restaurant: ["happy hour", "portions", "patio"], coffee: ["pastries", "atmosphere", "baristas"], gym: ["equipment", "classes", "trainers"],
    "hair-salon": ["color", "stylist", "booking"], plumber: ["quote", "same day", "water heater"], lawyer: ["consultation", "case", "settlement"],
  } as Record<string, string[]>)[b.category.id] ?? ["price", "service", "staff"]];
  return Object.fromEntries([...new Set(names)].map((n, i) => [n, Math.max(1, Math.round(votes * (0.12 - i * 0.008) * (0.6 + seeded(`topic|${b.cid}|${n}`) * 0.8)))]));
}
