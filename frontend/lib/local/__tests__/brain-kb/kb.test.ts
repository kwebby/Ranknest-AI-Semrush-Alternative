// The user's own website, from its Knowledge Base, for the Local section (lib/local/kb.ts), on a REAL PGlite with
// made-up Knowledge Base pages: which Knowledge Base is read, whether the site has a page about each gap keyword, the
// NAP check (found / different / missing, with the page), the facts a review reply may quote, and the two routes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { place } from "./setup";
import type { GapRunData } from "@/lib/local/gaps/types";

const store = await import("@/lib/local/store");
const kb = await import("@/lib/local/kb");
const { upsertPage } = await import("@/lib/kb/store");
const kbRoute = await import("@/app/api/local/kb/route");
const gapsRoute = await import("@/app/api/local/gaps/route");

/** One Knowledge Base page with one passage per [heading, text], kept for keyword search (no vectors, as without a key). */
async function page(property: string, url: string, title: string, passages: [string, string][]): Promise<void> {
  await upsertPage({
    property,
    url,
    title,
    contentHash: createHash("sha1").update(url + JSON.stringify(passages)).digest("hex"),
    lastmod: null,
    etag: null,
    wordCount: passages.join(" ").split(/\s+/).length,
    tokenCount: 50,
    chunks: passages.map(([heading, content], i) => ({ headingPath: `${title} › ${heading}`, content, tokenCount: 20, chunkIndex: i, embedding: null })),
  });
}

const SITE = "sc-domain:brightsmile-kb.test";
await page(SITE, "https://brightsmile-kb.test/", "Bright Smile Dental | Family Dentist in Austin", [["Welcome", "Welcome to Bright Smile Dental. We're a family dentist in Austin, open six days a week."]]);
await page(SITE, "https://brightsmile-kb.test/services/emergency-dentist/", "Emergency Dentist in Austin", [["Same-day care", "Toothache or a broken tooth? Our emergency dentist sees you the same day."]]);
await page(SITE, "https://brightsmile-kb.test/blog/brighter-smiles/", "Five habits for a brighter smile", [["Habits", "Whitening toothpaste helps a little, but teeth whitening at the office lasts longer."]]);
await page(SITE, "https://brightsmile-kb.test/contact/", "Contact us", [
  [
    "Visit",
    "Bright Smile Dental\n4301 Guadalupe St Suite 120, Austin, TX 78751\nCall (512) 555-0100 or write to hello@brightsmile-kb.test.\nFree parking behind the building on 43rd Street.\nMonday 8:00 AM - 5:00 PM\nTuesday 8:00 AM - 5:00 PM\nSaturday closed",
  ],
]);
await page(SITE, "https://brightsmile-kb.test/book/", "Book an appointment", [["Booking", "Book your visit online any time, or ask at the front desk for the next free slot."]]);
await page(SITE, "https://brightsmile-kb.test/services/teeth-cleaning/", "Teeth Cleaning", [["What happens", "A cleaning with our hygienists takes about 45 minutes and includes an exam."]]);

// Another site, whose pages say things a little differently.
const OTHER = "sc-domain:smiles-two.test";
await page(OTHER, "https://smiles-two.test/about/", "About Bright Smile Dentistry", [["Who we are", "Bright Smile Dentistry, 4310 Guadalupe Street, Austin TX 78751. Call 512-555-0199 to talk to us."]]);
// An agency's site, with nothing about any dentist.
const AGENCY = "sc-domain:agency-kb.test";
await page(AGENCY, "https://agency-kb.test/", "Local SEO agency", [["Hello", "We help local businesses rank. Parking is free for visitors at our office."]]);

const add = (property: string, domain: string | null, extra = {}) =>
  store.addBusiness(property, place(`c-${property}-${domain}`, "Bright Smile Dental", { address: "4301 Guadalupe St Suite 120, Austin, TX 78751", phone: "+1 512-555-0100", domain, ...extra }));

const own = (await add(SITE, "brightsmile-kb.test"))!;
const other = (await add(OTHER, "smiles-two.test"))!;
const agency = (await add(AGENCY, "realdental-kb.test"))!;
const none = (await add("sc-domain:no-kb.test", "no-kb.test"))!;

describe("which Knowledge Base", () => {
  it("the business's own website's, else its property's, else none, and says which", async () => {
    const mine = (await kb.kbFor(own))!;
    assert.equal(mine.property, SITE);
    assert.equal(mine.site, "brightsmile-kb.test");
    assert.equal(mine.ownSite, true);
    const theirs = (await kb.kbFor(agency))!;
    assert.equal(theirs.property, AGENCY, "the property's, when the website has none");
    assert.equal(theirs.ownSite, false);
    assert.match(kb.kbNote(theirs, agency), /This is the Knowledge Base of agency-kb\.test, the property Bright Smile Dental belongs to\. Its own website is realdental-kb\.test/);
    // A property for the website: its own site's Knowledge Base is found from the business's website.
    const viaWebsite = (await kb.kbFor({ property: "sc-domain:no-kb.test", domain: "www.brightsmile-kb.test" }))!;
    assert.equal(viaWebsite.property, SITE);
    assert.equal(await kb.kbFor(none), null);
    assert.match(kb.kbNote(null, none), /There's no Knowledge Base for this business's website or its property yet/);
  });
});

describe("keyword gaps: does the site have a page about it", () => {
  it("finds the page about a keyword, tells a mention from a page, and says when there's none", async () => {
    const got = await kb.gapPages(own, ["emergency dentist austin", "teeth whitening near me", "dental implants", "Dentist"]);
    const emergency = got.matches[kb.gapKey("emergency dentist austin")];
    assert.equal(emergency.status, "page");
    assert.equal(emergency.level, "high");
    assert.equal(emergency.url, "https://brightsmile-kb.test/services/emergency-dentist/");
    assert.equal(emergency.title, "Emergency Dentist in Austin");
    assert.ok(emergency.confidence >= 0.9);
    const whitening = got.matches[kb.gapKey("teeth whitening near me")];
    assert.equal(whitening.status, "mention", "only mentioned in a blog post's text");
    assert.equal(whitening.level, "low");
    assert.equal(whitening.url, "https://brightsmile-kb.test/blog/brighter-smiles/");
    assert.deepEqual(got.matches[kb.gapKey("dental implants")], { url: null, title: null, confidence: 0, level: "none", status: "none" });
    assert.equal(got.matches[kb.gapKey("Dentist")].status, "page");
    assert.match(got.note, /Read from the Knowledge Base of brightsmile-kb\.test \(6 pages/);
  });

  it("with no Knowledge Base, nothing is matched and the note says so", async () => {
    const got = await kb.gapPages(none, ["emergency dentist"]);
    assert.equal(got.kb, null);
    assert.deepEqual(got.matches, {});
  });

  it("the gaps route adds it as `site`, by the table's keyword key, and keeps everything else", async () => {
    const data: GapRunData = {
      you: "brightsmile-kb.test",
      locationName: "United States",
      languageCode: "en",
      competitors: [{ domain: "rival-kb.test", name: "Rival", cid: null, from: "typed" }],
      parts: { "rival-kb.test": { status: "done", rows: [{ keyword: "Emergency  Dentist Austin", volume: 900, kd: 10, intent: "commercial", cpc: 2, position: 2, url: "" }], cost: 0.01, total: 1 } },
      own: { status: "done", rows: [], cost: 0.01 },
    };
    const run = (await store.startRun(own.id, "gaps", "vs rival-kb.test", data))!;
    await store.updateRun(run.id, { status: "done", data, summary: { gaps: 1, competitors: 1, keywords: 1 } });
    const res = await gapsRoute.GET(new Request(`http://localhost/api/local/gaps?business=${own.id}`));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { site: { matches: Record<string, { status: string; url: string }>; note: string }; run: { id: string }; candidates: unknown[] };
    assert.equal(body.run.id, run.id);
    assert.ok(Array.isArray(body.candidates), "the route's other fields are still there");
    assert.equal(body.site.matches[kb.gapKey("Emergency  Dentist Austin")].status, "page");
    assert.equal(body.site.matches["emergency dentist austin"].url, "https://brightsmile-kb.test/services/emergency-dentist/");
  });
});

describe("NAP: the name, address and phone on Google Maps against the site", () => {
  it("found, with the page that says it", async () => {
    const r = await kb.napCheck(own);
    const by = Object.fromEntries(r.fields.map((f) => [f.field, f]));
    assert.equal(by.name.status, "found");
    assert.equal(by.address.status, "found");
    assert.equal(by.address.url, "https://brightsmile-kb.test/contact/");
    assert.equal(by.phone.status, "found");
    assert.equal(by.phone.url, "https://brightsmile-kb.test/contact/");
    assert.equal(by.phone.google, "+1 512-555-0100");
  });

  it("different, with what the page says instead", async () => {
    const r = await kb.napCheck(other);
    const by = Object.fromEntries(r.fields.map((f) => [f.field, f]));
    assert.equal(by.name.status, "different");
    assert.equal(by.name.seen, "Bright Smile Dentistry");
    assert.equal(by.name.url, "https://smiles-two.test/about/");
    assert.equal(by.address.status, "different");
    assert.match(by.address.seen!, /^4310 Guadalupe Street/);
    assert.equal(by.phone.status, "different");
    assert.equal(by.phone.seen, "512-555-0199");
  });

  it("missing when the site never says it, and unknown with no Knowledge Base", async () => {
    const r = await kb.napCheck(agency);
    assert.deepEqual(
      r.fields.map((f) => [f.field, f.status]),
      [
        ["name", "missing"],
        ["address", "missing"],
        ["phone", "missing"],
      ],
    );
    const blank = await kb.napCheck(none);
    assert.equal(blank.kb, null);
    assert.deepEqual(blank.fields.map((f) => f.status), [null, null, null]);
  });

  it("GET /api/local/kb?business= answers the check, and 404 for a business that isn't there", async () => {
    const res = await kbRoute.GET(new Request(`http://localhost/api/local/kb?business=${own.id}`));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { kb: { site: string }; fields: { field: string; status: string }[]; note: string };
    assert.equal(body.kb.site, "brightsmile-kb.test");
    assert.deepEqual(body.fields.map((f) => f.status), ["found", "found", "found"]);
    assert.equal((await kbRoute.GET(new Request("http://localhost/api/local/kb?business=nope"))).status, 404);
  });

  it("reads the address's parts", () => {
    assert.deepEqual(kb.addressParts("4301 Guadalupe St Suite 120, Austin, TX 78751"), { number: "4301", street: ["guadalupe"], postcode: "78751" });
    assert.deepEqual(kb.addressParts("221B Baker Street, London NW1 6XE, UK"), { number: "221b", street: ["baker"], postcode: "NW1 6XE" });
  });
});

describe("facts a review reply may quote", () => {
  it("parking, booking and a service the review names, from the business's own site, without links, emails or phone numbers", async () => {
    const facts = await kb.replyFacts(own, { text: "Parking was hard to find and I couldn't book online. The cleaning itself was fine." });
    assert.deepEqual(
      facts.map((f) => [f.topic, f.text, f.url]),
      [
        ["parking", "Free parking behind the building on 43rd Street.", "https://brightsmile-kb.test/contact/"],
        ["booking", "Book your visit online any time, or ask at the front desk for the next free slot.", "https://brightsmile-kb.test/book/"],
        ["service", "Teeth Cleaning: A cleaning with our hygienists takes about 45 minutes and includes an exam.", "https://brightsmile-kb.test/services/teeth-cleaning/"],
      ],
    );
    for (const f of facts) assert.doesNotMatch(f.text, /https?:|@|555/, "no link, email or phone number");
  });

  it("opening hours, as the site writes them", async () => {
    const [hours] = await kb.replyFacts(own, { text: "Are you open on Saturdays? Couldn't tell." });
    assert.equal(hours.topic, "hours");
    assert.equal(hours.text, "Opening hours: Monday 8:00 AM - 5:00 PM; Tuesday 8:00 AM - 5:00 PM; Saturday closed");
  });

  it("none when the review asks about nothing the site answers, or the Knowledge Base isn't the business's own site", async () => {
    assert.deepEqual(await kb.replyFacts(own, { text: "Lovely people." }), []);
    assert.deepEqual(await kb.replyFacts(own, { text: null }), []);
    assert.deepEqual(await kb.replyFacts(agency, { text: "Where do I park?" }), [], "another site's parking isn't this business's");
    assert.deepEqual(await kb.replyFacts(none, { text: "Where do I park?" }), []);
  });
});
