// The made-up local world through the app's own DataForSEO client: Google Maps (live and queued), Business
// Listings, Business Info and Google Reviews (queued only), read with the app's own place reader (lib/local/place.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { missed } from "../../ai/__tests__/setup";
import { dfsLiveTask } from "@/lib/dataforseo/client";
import { dfsTaskGet, dfsTaskPost, dfsTasksReady } from "@/lib/dataforseo/tasks";
import { BUSINESS_INFO_PRICE, BUSINESS_LISTINGS_PRICE, GOOGLE_MAPS_PRICE, GOOGLE_REVIEWS_PRICE } from "@/lib/dataforseo/prices";
import { kmBetween, placeOf } from "@/lib/local/place";
import type { Place } from "@/lib/local/types";
import { iconType } from "@/lib/site-icons/image";
import { businesses, categoryById, cidOfPlaceId, cityById, moved } from "../local-world";
import { services as sites } from "../local-sites";

type R = Record<string, unknown>;
type Items = { items?: R[]; total_count?: number; count?: number; offset?: number; offset_token?: string | null; reviews_count?: number; rating?: { value: number; votes_count: number }; cid?: string; place_id?: string; title?: string };
const live = (path: string, payload: R) => dfsLiveTask<Items>(path, payload);
const maps = (payload: R) => live("/serp/google/maps/live/advanced", { language_code: "en", device: "mobile", os: "android", depth: 20, ...payload });
const places = (items: R[] | undefined): Place[] => (items ?? []).map(placeOf).filter((p): p is Place => !!p);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const at = (p: { lat: number; lng: number }, zoom = 14) => `${p.lat.toFixed(7)},${p.lng.toFixed(7)},${zoom}z`;

/** Bright Smile Dental's cid. It must never change: saved businesses, grids and reviews are matched by it. */
const BRIGHT_CID = "16402693816835899392";
const austin = cityById("austin")!, dentists = businesses(austin, categoryById("dentist")!), bright = dentists.find((b) => b.name === "Bright Smile Dental")!;
/** Its rank in a Maps search for "dentist" from a point: 1–20, or 21 when it isn't in the top 20. */
async function rankAt(p: { lat: number; lng: number }, cid = BRIGHT_CID, keyword = "dentist"): Promise<number> {
  const t = await maps({ keyword, location_coordinate: at(p) });
  const i = places(t.result[0]?.items).findIndex((x) => x.cid === cid);
  return i < 0 ? 21 : i + 1;
}

describe("Google Maps", () => {
  it("finds Bright Smile Dental by name, from the country or from its town", async () => {
    for (const payload of [{ keyword: "bright smile dental austin", location_name: "United States" }, { keyword: "Bright Smile Dental", location_name: "Austin,Texas,United States" }, { keyword: "Bright Smile Dental Austin", location_name: "United States", device: "desktop" }]) {
      const t = await maps(payload);
      assert.equal(t.statusCode, 20000, t.statusMessage);
      assert.equal(t.cost, GOOGLE_MAPS_PRICE.live);
      const [first, ...rest] = places(t.result[0].items);
      assert.deepEqual([first.name, first.cid, first.category, first.domain, first.city, first.region, first.countryCode, first.claimed], ["Bright Smile Dental", BRIGHT_CID, "Dentist", "brightsmiledentalatx.example", "Austin", "Texas", "US", true]);
      assert.ok(first.lat! > 30.2 && first.lat! < 30.4 && first.lng! < -97.6 && first.lng! > -97.9 && first.rating! >= 4 && first.reviews! >= 250 && first.phone && first.address?.includes("Austin, TX"));
      assert.ok(rest.length >= 10 && rest.every((p) => p.city === "Austin" || p.city !== null), "other dentists follow");
    }
    assert.equal(cidOfPlaceId(bright.placeId), BRIGHT_CID);
  });

  it("finds Example Outdoors' store in Austin, whose website is example.com, the user's own site", async () => {
    const t = await maps({ keyword: "Example Outdoors Austin", location_name: "United States" });
    const store = places(t.result[0].items).find((p) => p.domain === "example.com");
    assert.ok(store, "the store is found");
    assert.deepEqual([store.name, store.category, store.city, store.claimed], ["Example Outdoors", "Outdoor sports store", "Austin", true]);
    assert.ok(store.address?.includes("1801 Trailhead Rd") && store.categories.includes("Camping store"));
    // A search for its category finds it among made-up rivals with websites, so there's someone to compare it with.
    const rivals = places((await maps({ keyword: "camping store", location_name: "Austin,Texas,United States" })).result[0].items);
    assert.ok(rivals.some((p) => p.domain === "example.com") && rivals.filter((p) => p.domain && p.domain !== "example.com").length >= 3, rivals.map((p) => p.name).join(", "));
    // Its listing doesn't name tent rental, so it comes lower for that.
    const place = async (keyword: string) => places((await maps({ keyword, location_coordinate: "30.29,-97.74,14z" })).result[0].items).findIndex((p) => p.domain === "example.com");
    const [store1, rental] = [await place("outdoor store"), await place("tent rental")];
    assert.ok(store1 >= 0 && rental > store1, `${store1}, ${rental}`);
  });

  it("has every maps_search field the plan lists", async () => {
    const t = await maps({ keyword: "dentist", location_coordinate: at(bright) }), item = t.result[0].items![0];
    for (const k of ["rank_group", "rank_absolute", "title", "cid", "place_id", "latitude", "longitude", "category", "additional_categories", "address", "address_info", "rating", "phone", "url", "domain", "total_photos", "is_claimed", "work_hours", "price_level", "snippet"]) assert.ok(k in item, k);
    assert.equal(item.type, "maps_search");
    assert.deepEqual(Object.keys(item.address_info as R).sort(), ["address", "borough", "city", "country_code", "region", "zip"]);
    assert.deepEqual(Object.keys(item.rating as R).sort(), ["rating_max", "rating_type", "value", "votes_count"]);
    const hours = item.work_hours as { timetable: Record<string, { open: { hour: number; minute: number }; close: { hour: number; minute: number } }[] | null>; current_status: string };
    assert.deepEqual(Object.keys(hours.timetable), ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]);
    assert.ok(["open", "close"].includes(hours.current_status) && hours.timetable.monday?.[0].open.hour === 8);
    assert.equal(t.result[0].items!.length, 20, "depth 20 gives 20");
    const deep = await maps({ keyword: "dentist", location_coordinate: at(bright), depth: 100 });
    assert.ok(deep.result[0].items!.length >= 20 && deep.result[0].items!.length <= 23, "about 20 for a category");
  });

  it("ranks by distance: strong near the business, weaker far away, and out of the top 20 at the edge of town", async () => {
    assert.ok((await rankAt(bright)) <= 3, "top 3 at its door");
    const rings: number[] = [];
    let missing = 0;
    for (const radius of [1.5, 4, 8, 13]) {
      const ranks = await Promise.all(Array.from({ length: 8 }, (_, k) => rankAt(moved(bright, Math.cos((k * Math.PI) / 4) * radius, Math.sin((k * Math.PI) / 4) * radius))));
      rings.push(ranks.reduce((a, b) => a + b, 0) / ranks.length);
      if (radius === 13) missing = ranks.filter((r) => r === 21).length;
    }
    for (let i = 1; i < rings.length; i += 1) assert.ok(rings[i] > rings[i - 1], `average rank grows with distance: ${rings.map((r) => r.toFixed(1)).join(" → ")}`);
    assert.ok(rings[0] < 3.5 && rings[rings.length - 1] > 12, `near it's top 3, far away it's low: ${rings.map((r) => r.toFixed(1)).join(" → ")}`);
    assert.ok(missing >= 2, `13 km away it's out of the top 20 at ${missing} of 8 points`);
  });

  it("gives each competitor its own neighbourhood", async () => {
    const strong = dentists.filter((b) => b.cid !== BRIGHT_CID).slice(0, 12);
    const own = await Promise.all(strong.map((b) => rankAt(b, b.cid)));
    assert.ok(own.filter((r) => r <= 3).length >= 9, `most rank top 3 at their own door: ${own.join(",")}`);
    const winners = new Set<string>();
    for (let x = -2; x <= 2; x += 1) for (let y = -2; y <= 2; y += 1) {
      const t = await maps({ keyword: "dentist", location_coordinate: at(moved(austin, x * 3, y * 3)) });
      winners.add(places(t.result[0].items)[0].cid);
    }
    assert.ok(winners.size >= 8, `different dentists win different parts of town (${winners.size})`);
  });

  it("is the same every time, and the cids agree across Maps, Listings, Info and Reviews", async () => {
    const payload = { keyword: "emergency plumber", location_coordinate: "30.2672,-97.7431,13z" };
    assert.deepEqual((await maps(payload)).result, (await maps(payload)).result);
    const listed = await live("/business_data/business_listings/search/live", { categories: ["dentist"], location_coordinate: `${bright.lat},${bright.lng},1`, limit: 50 });
    assert.ok(places(listed.result[0].items).some((p) => p.cid === BRIGHT_CID && p.placeId === bright.placeId));
    const info = await live("/business_data/google/my_business_info/live", { keyword: `cid:${BRIGHT_CID}`, location_name: "Austin,Texas,United States", language_code: "en" });
    assert.deepEqual([info.result[0].items![0].cid, info.result[0].items![0].place_id], [BRIGHT_CID, bright.placeId]);
    const byPlace = await live("/business_data/google/my_business_info/live", { keyword: `place_id:${bright.placeId}`, location_name: "United States", language_code: "en" });
    assert.equal(byPlace.result[0].items![0].cid, BRIGHT_CID);
  });

  it("checks what DataForSEO checks", async () => {
    for (const [payload, field] of [[{ keyword: "dentist", location_coordinate: "30.26,-97.74,25z" }, "location_coordinate"], [{ keyword: "dentist", location_coordinate: "30.26,-97.74,2z" }, "location_coordinate"], [{ keyword: "dentist", location_coordinate: "nowhere" }, "location_coordinate"],
      [{ keyword: "dentist", location_name: "Atlantis" }, "location_name"], [{ keyword: "dentist", location_coordinate: "30.26,-97.74,14z", depth: 701 }, "depth"], [{ location_coordinate: "30.26,-97.74,14z" }, "keyword"]] as [R, string][]) {
      const t = await live("/serp/google/maps/live/advanced", { language_code: "en", ...payload });
      assert.deepEqual([t.statusCode, t.statusMessage], [40501, `Invalid Field: '${field}'.`], JSON.stringify(payload));
    }
    const none = await maps({ keyword: "no results", location_coordinate: "30.26,-97.74,14z" });
    assert.deepEqual([none.statusCode, none.cost], [40102, GOOGLE_MAPS_PRICE.live]);
    assert.equal((await maps({ keyword: "dentist", location_name: "Germany" })).statusCode, 40102, "no businesses outside the world's countries");
    assert.equal((await maps({ keyword: "dentist", location_coordinate: "30.26,-97.74,14z", depth: 700 })).cost, GOOGLE_MAPS_PRICE.live * 7);
  });

  it("makes up a business named with a town, keeps it, and ranks it in later searches", async () => {
    const t = await maps({ keyword: "Juniper Grove Plumbing Round Rock", location_name: "United States", device: "desktop" }), made = places(t.result[0].items)[0];
    assert.deepEqual([made.name, made.city, made.category, made.region], ["Juniper Grove Plumbing", "Round Rock", "Plumber", "Texas"]);
    assert.equal(places((await maps({ keyword: "juniper grove plumbing round rock tx", location_name: "United States" })).result[0].items)[0].cid, made.cid, "the same cid every time");
    assert.ok((await rankAt({ lat: made.lat!, lng: made.lng! }, made.cid, "plumber")) <= 5, "it shows up in a plumber search at its door");
    const info = await live("/business_data/google/my_business_info/live", { keyword: `cid:${made.cid}`, location_name: "United States", language_code: "en" });
    assert.equal(info.result[0].items![0].title, "Juniper Grove Plumbing");
    // A town the world doesn't have.
    const away = await maps({ keyword: "Harbourside Bakery", location_name: "Bath,England,United Kingdom" }), bakery = places(away.result[0].items)[0];
    assert.deepEqual([bakery.name, bakery.city, bakery.countryCode, bakery.category], ["Harbourside Bakery", "Bath", "GB", "Bakery"]);
    assert.match(bakery.phone!, /^\+44 20 7946 0\d{3}$/);
  });

  it("runs the Maps queue: task_post, tasks_ready and task_get/advanced", async () => {
    const payloads = [{ keyword: "dentist", location_coordinate: at(bright), language_code: "en", depth: 20, priority: 2, tag: "grid:r1c1" }, { keyword: "no results", location_coordinate: at(bright), language_code: "en", priority: 2, tag: "grid:r1c2" }, { keyword: "dentist", location_coordinate: "1,2,40z", language_code: "en", tag: "bad" }];
    const sent = await dfsTaskPost("/serp/google/maps/task_post", payloads);
    assert.deepEqual(sent.map((s) => s.statusCode), [20100, 20100, 40501]);
    assert.equal(sent[0].cost, GOOGLE_MAPS_PRICE.priority);
    assert.equal((await dfsTaskGet(`/serp/google/maps/task_get/advanced/${sent[0].id}`)).statusCode, 40602);
    await wait(4300);
    const ready = await dfsTasksReady("/serp/google/maps/tasks_ready");
    assert.ok(ready.some((r) => r.id === sent[0].id && r.tag === "grid:r1c1"));
    const got = await dfsTaskGet<Items>(`/serp/google/maps/task_get/advanced/${sent[0].id}`);
    assert.deepEqual([got.statusCode, got.cost], [20000, 0]);
    assert.deepEqual(places(got.result![0].items).map((p) => p.cid), places((await maps({ keyword: "dentist", location_coordinate: at(bright) })).result[0].items).map((p) => p.cid), "the same as a live search");
    assert.equal((await dfsTaskGet(`/serp/google/maps/task_get/advanced/${sent[1].id}`)).statusCode, 40102);
    assert.ok(!(await dfsTasksReady("/serp/google/maps/tasks_ready")).some((r) => r.id === sent[0].id), "collected once");
  });
});

describe("Business Listings", () => {
  const search = (payload: R) => live("/business_data/business_listings/search/live", payload);
  it("keeps to the circle and the categories asked for, and charges per business", async () => {
    const near = await search({ categories: ["dentist"], location_coordinate: `${bright.lat},${bright.lng},2`, limit: 100 }), r = near.result[0];
    const list = places(r.items);
    assert.equal(r.items![0].type, "business_listing");
    assert.ok(list.length >= 3 && list.every((p) => kmBetween(bright, { lat: p.lat!, lng: p.lng! }) <= 2 && p.categories.includes("Dentist")), "all within 2 km");
    assert.ok(list.some((p) => p.cid === BRIGHT_CID));
    assert.deepEqual([r.total_count, r.count, r.offset], [list.length, list.length, 0]);
    assert.equal(near.cost, Math.round((BUSINESS_LISTINGS_PRICE.perTask + BUSINESS_LISTINGS_PRICE.perItem * list.length) * 1e6) / 1e6);
    const wide = await search({ categories: ["dentist"], location_coordinate: `${bright.lat},${bright.lng},6` });
    assert.ok(wide.result[0].total_count! > list.length, "a bigger circle has more");
    // Sorting, filters and pages, as DataForSEO does them.
    const sorted = places((await search({ categories: ["dentist"], location_coordinate: `${bright.lat},${bright.lng},6`, order_by: ["rating.votes_count,desc"] })).result[0].items);
    assert.ok(sorted.every((p, i) => i === 0 || p.reviews! <= sorted[i - 1].reviews!));
    const busy = places((await search({ categories: ["dentist"], location_coordinate: `${bright.lat},${bright.lng},6`, filters: ["rating.votes_count", ">", 200] })).result[0].items);
    assert.ok(busy.length > 0 && busy.every((p) => p.reviews! > 200));
    const all = places(wide.result[0].items), second = await search({ categories: ["dentist"], location_coordinate: `${bright.lat},${bright.lng},6`, limit: 5, offset: 5 });
    assert.deepEqual(places(second.result[0].items).map((p) => p.cid), all.slice(5, 10).map((p) => p.cid));
    const first = await search({ categories: ["dentist"], location_coordinate: `${bright.lat},${bright.lng},6`, limit: 5 }), next = await search({ categories: ["dentist"], location_coordinate: `${bright.lat},${bright.lng},6`, limit: 5, offset_token: first.result[0].offset_token });
    assert.deepEqual(places(next.result[0].items).map((p) => p.cid), all.slice(5, 10).map((p) => p.cid), "offset_token continues");
    const titled = places((await search({ title: "smile", location_coordinate: `${austin.lat},${austin.lng},15` })).result[0].items);
    assert.ok(titled.length && titled.every((p) => /smile/i.test(p.name)));
    for (const bad of [{ location_coordinate: `${bright.lat},${bright.lng},0.5` }, { limit: 1001 }]) assert.equal((await search({ categories: ["dentist"], ...bad })).statusCode, 40501, JSON.stringify(bad));
  });
});

describe("Business Info", () => {
  it("gives the whole profile, live and queued", async () => {
    const t = await live("/business_data/google/my_business_info/live", { keyword: "Bright Smile Dental", location_name: "Austin,Texas,United States", language_code: "en" });
    assert.equal(t.cost, BUSINESS_INFO_PRICE.live);
    const item = t.result[0].items![0] as R & { rating: { votes_count: number }; rating_distribution: Record<string, number>; people_also_search: { cid: string }[]; work_time: { work_hours: { timetable: R } }; popular_times: { popular_times_by_days: R }; place_topics: Record<string, number> };
    assert.equal(item.type, "google_business_info");
    for (const k of ["rating_distribution", "place_topics", "attributes", "work_time", "popular_times", "people_also_search", "description", "total_photos", "is_claimed", "last_updated_time"]) assert.ok(item[k] !== undefined && item[k] !== null, k);
    assert.equal(Object.values(item.rating_distribution).reduce((a, b) => a + b, 0), item.rating.votes_count);
    assert.ok(item.people_also_search.length === 5 && item.people_also_search.every((p) => dentists.some((d) => d.cid === p.cid)));
    assert.ok(Object.keys(item.place_topics).length >= 4 && placeOf(item)?.cid === BRIGHT_CID);
    const sent = await dfsTaskPost("/business_data/google/my_business_info/task_post", [{ keyword: `cid:${BRIGHT_CID}`, location_name: "United States", language_code: "en", priority: 2, tag: "info-1" }]);
    assert.deepEqual([sent[0].statusCode, sent[0].cost], [20100, BUSINESS_INFO_PRICE.priority]);
    await wait(4300);
    const ready = await dfsTasksReady("/business_data/tasks_ready");
    assert.ok(ready.some((r) => r.id === sent[0].id && r.tag === "info-1"), "Business Data's own tasks_ready lists it");
    const got = await dfsTaskGet<Items>(`/business_data/google/my_business_info/task_get/${sent[0].id}`);
    assert.deepEqual([got.statusCode, got.result![0].items![0].cid], [20000, BRIGHT_CID]);
  });
});

describe("Google Reviews", () => {
  it("is queued only, and checks its depth and order", async () => {
    assert.equal((await live("/business_data/google/reviews/live", { keyword: "Bright Smile Dental", location_name: "United States" })).statusCode, 40400);
    const sent = await dfsTaskPost("/business_data/google/reviews/task_post", [{ cid: BRIGHT_CID, depth: 4500 }, { cid: BRIGHT_CID, sort_by: "oldest" }, { location_name: "United States" }]);
    assert.deepEqual(sent.map((s) => s.statusMessage), ["Invalid Field: 'depth'.", "Invalid Field: 'sort_by'.", "Invalid Field: 'keyword'."]);
  });

  it("gives a business's whole history, the same every time, with owner answers after the reviews", async () => {
    const asks: R[] = [
      { keyword: "Bright Smile Dental", location_name: "Austin,Texas,United States", language_code: "en", depth: 50, sort_by: "newest", priority: 2, tag: "rev-newest" },
      { cid: BRIGHT_CID, location_name: "Austin,Texas,United States", language_code: "en", depth: 50, sort_by: "newest", priority: 2, tag: "rev-again" },
      { cid: BRIGHT_CID, location_name: "Austin,Texas,United States", language_code: "en", depth: 4490, sort_by: "newest", priority: 2, tag: "rev-all" },
      { cid: BRIGHT_CID, location_name: "Austin,Texas,United States", language_code: "en", depth: 30, sort_by: "lowest_rating", priority: 2, tag: "rev-low" },
      { cid: BRIGHT_CID, location_name: "Austin,Texas,United States", language_code: "en", depth: 30, sort_by: "highest_rating", priority: 2, tag: "rev-high" },
      { cid: BRIGHT_CID, location_name: "Austin,Texas,United States", language_code: "en", depth: 20, priority: 2, tag: "rev-relevant" },
    ];
    const sent = await dfsTaskPost("/business_data/google/reviews/task_post", asks);
    assert.ok(sent.every((s) => s.statusCode === 20100));
    assert.deepEqual(sent.map((s) => s.cost), asks.map((a) => Math.round(GOOGLE_REVIEWS_PRICE.priority * Math.ceil(Number(a.depth) / 10) * 1e6) / 1e6));
    await wait(4300);
    const ready = await dfsTasksReady("/business_data/google/reviews/tasks_ready");
    assert.ok(sent.every((s) => ready.some((r) => r.id === s.id)));
    const get = async (i: number) => { const t = await dfsTaskGet<Items>(`/business_data/google/reviews/task_get/${sent[i].id}`); assert.equal(t.statusCode, 20000, t.statusMessage); return t.result![0]; };
    const [newest, again, all, low, high, relevant] = await Promise.all(sent.map((_, i) => get(i)));
    type Rev = { review_id: string; review_text: string | null; timestamp: string; rating: { value: number }; owner_answer: string | null; owner_timestamp: string | null; profile_name: string; profile_image_url: null; images: null; local_guide: boolean };
    const revs = (r: Items) => r.items as unknown as Rev[], ms = (s: string) => Date.parse(s.replace(" +00:00", "Z").replace(" ", "T"));
    assert.deepEqual(revs(newest), revs(again), "the same reviews by name or by cid");
    assert.deepEqual([newest.cid, newest.title, newest.place_id], [BRIGHT_CID, "Bright Smile Dental", bright.placeId]);
    assert.ok(revs(newest).every((r, i) => i === 0 || ms(r.timestamp) <= ms(revs(newest)[i - 1].timestamp)), "newest first");
    // The whole history: as many as the rating counts, averaging to it.
    const maps0 = places((await maps({ keyword: "bright smile dental", location_name: "Austin,Texas,United States" })).result[0].items)[0];
    assert.equal(all.reviews_count, maps0.reviews);
    assert.equal(revs(all).length, maps0.reviews);
    assert.equal(Math.round((revs(all).reduce((n, r) => n + r.rating.value, 0) / revs(all).length) * 10) / 10, maps0.rating);
    const years = (ms(revs(all)[0].timestamp) - ms(revs(all)[revs(all).length - 1].timestamp)) / (365 * 86_400_000);
    assert.ok(years > 5, `spread over years (${years.toFixed(1)})`);
    const now = ms(revs(all)[0].timestamp), lastYear = revs(all).filter((r) => now - ms(r.timestamp) < 365 * 86_400_000).length, firstYear = revs(all).filter((r) => ms(r.timestamp) - ms(revs(all)[revs(all).length - 1].timestamp) < 365 * 86_400_000).length;
    assert.ok(lastYear > firstYear * 2, `more reviews lately (${firstYear} in its first year, ${lastYear} in the last)`);
    const answered = revs(all).filter((r) => r.owner_answer);
    assert.ok(answered.length > 50 && answered.every((r) => ms(r.owner_timestamp!) > ms(r.timestamp)), "owner answers come after their reviews");
    assert.ok(revs(all).every((r) => r.profile_image_url === null && r.images === null && r.rating.value >= 1 && r.rating.value <= 5 && r.profile_name));
    assert.ok(new Set(revs(all).map((r) => r.review_id)).size === revs(all).length, "every review has its own id");
    assert.ok(new Set(revs(all).map((r) => r.review_text).filter(Boolean)).size > 150, "texts vary");
    assert.ok(revs(all).some((r) => r.local_guide) && revs(all).some((r) => !r.review_text), "some local guides, some stars only");
    assert.ok(revs(low).every((r, i) => i === 0 || r.rating.value >= revs(low)[i - 1].rating.value) && revs(low)[0].rating.value === 1);
    assert.ok(revs(high).every((r) => r.rating.value === 5));
    assert.equal(revs(relevant).length, 20);
    assert.ok(revs(all).filter((r) => r.review_text && /parking|wait|price|clean|front desk|Dr\. Castillo/i.test(r.review_text)).length > 40, "they talk about what people talk about");
  });
});

describe("the businesses' own websites", () => {
  const get = async (url: string) => {
    const u = new URL(url), service = sites.find((s) => s.match(u.hostname, u));
    return service ? await service.handle({ url: u, method: "GET", headers: new Headers(), text: async () => "", bytes: async () => new Uint8Array(), json: async <T,>() => ({}) as T, form: async () => null }) : undefined;
  };
  it("answers each business's site, with an icon the app can read", async () => {
    const home = await get("https://www.brightsmiledentalatx.example/");
    assert.ok(home?.status === 200 && (await home.text()).includes("<h1>Bright Smile Dental</h1>"));
    const icon = await get("https://brightsmiledentalatx.example/favicon.svg");
    assert.equal(iconType(Buffer.from(await icon!.arrayBuffer())), "image/svg+xml");
    assert.equal((await get("https://www.brightsmiledentalatx.example/services/teeth-whitening"))?.status, 200);
    assert.equal((await get("https://www.brightsmiledentalatx.example/nope"))?.status, 404);
    for (const b of dentists.filter((x) => x.domain).slice(0, 5)) assert.equal((await get(b.url!))?.status, 200, b.domain!);
    assert.equal(await get("https://somewhere-else.example/"), undefined, "no other site");
  });
});

describe("nothing else", () => {
  it("answered every request the app made", () => assert.deepEqual(missed(), []));
});
