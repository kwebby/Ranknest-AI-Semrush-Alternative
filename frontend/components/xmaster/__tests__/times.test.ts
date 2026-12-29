// A planned time never moves unless the user changes it. The box shows local time, to the minute, but
// what's saved is an exact moment, so the composer keeps that moment beside the box. These open and save
// real drafts in the real composer, with the Mac set to each time zone.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { draft, elements, HANDLE, open, restore, savedDrafts, type Opened } from "./harness";

const { ComposerPage } = await import("../ComposerPage");
const { studyTable } = await import("../composer/study");
const { OverviewPage } = await import("../OverviewPage");
const { WeekCalendar } = await import("../WeekCalendar");
const { fieldTime, NO_PLAN, planAt, planFromAddress, planTyped } = await import("../logic");

const home = process.env.TZ;
afterEach(() => {
  restore();
  if (home === undefined) delete process.env.TZ;
  else process.env.TZ = home;
});

const ID = "11111111-1111-4111-8111-111111111111";
const Composer = ({ handle }: { handle: string }) => ComposerPage({ handle, study: studyTable() });
const box = (p: Opened) => elements(p.result()).find((el) => el.props?.type === "datetime-local")!.props as { value: string; onChange(e: object): void };
const type = async (p: Opened, value: string) => {
  box(p).onChange({ target: { value } });
  await p.settle();
};
const bodies = (p: Opened) => p.asked.filter((a) => a.line === "POST /api/x/drafts").map((a) => a.body as { scheduledAt: string | null; status?: string });
const note = (p: Opened) => elements(p.result()).map((el) => el.props?.children).filter((c): c is string => typeof c === "string" && c.startsWith("Saved as")).join();

/** A zone, a moment (with its seconds), and what the box must show for it there. */
const ZONES: [zone: string, what: string, iso: string, shows: string][] = [
  ["UTC", "UTC", "2026-12-02T14:30:15.123Z", "2026-12-02T14:30"],
  ["Asia/Kolkata", "+5:30", "2026-12-02T14:30:15.123Z", "2026-12-02T20:00"],
  ["Asia/Kathmandu", "+5:45", "2026-12-02T14:30:15.123Z", "2026-12-02T20:15"],
  ["America/Los_Angeles", "-8", "2026-12-02T14:30:15.123Z", "2026-12-02T06:30"],
  ["Pacific/Kiritimati", "+14, so it's the next day", "2026-12-02T14:30:15.123Z", "2026-12-03T04:30"],
  ["America/Los_Angeles", "the first of an hour that happens twice", "2026-11-01T08:30:00.000Z", "2026-11-01T01:30"],
  ["America/Los_Angeles", "the second of an hour that happens twice", "2026-11-01T09:30:00.000Z", "2026-11-01T01:30"],
  ["America/Los_Angeles", "just before the clocks go forward", "2027-03-14T09:59:59.000Z", "2027-03-14T01:59"],
  ["America/Los_Angeles", "just after the clocks go forward", "2027-03-14T10:00:00.000Z", "2027-03-14T03:00"],
];

describe("a saved time", () => {
  for (const [zone, what, iso, shows] of ZONES) {
    it(`is exactly the same after being opened and saved three times: ${what}`, async () => {
      process.env.TZ = zone;
      const server = savedDrafts(draft(ID, { scheduledAt: iso, status: "scheduled" }));
      for (let round = 1; round <= 3; round += 1) {
        const p = await open(Composer, { handle: HANDLE }, { search: `draft=${ID}`, answers: server.answers });
        assert.equal(box(p).value, shows, "the box shows local time");
        await p.press("Save");
        assert.deepEqual(bodies(p).map((b) => b.scheduledAt), [iso]);
        assert.equal(box(p).value, shows);
        // Again, without opening it again.
        await p.press("Save");
        assert.equal(server.rows.get(ID)!.scheduledAt, iso, `round ${round}`);
        p.close();
      }
    });
  }

  it("that was changed and changed back is still the same moment, even the second of two", async () => {
    process.env.TZ = "America/Los_Angeles";
    const second = "2026-11-01T09:30:00.000Z";
    const server = savedDrafts(draft(ID, { scheduledAt: second, status: "scheduled" }));
    const p = await open(Composer, { handle: HANDLE }, { search: `draft=${ID}`, answers: server.answers });
    await type(p, "2026-11-02T01:30");
    await type(p, "2026-11-01T01:30");
    await p.press("Save");
    assert.equal(server.rows.get(ID)!.scheduledAt, second);
    await type(p, "2026-11-02T01:30");
    await p.press("Save");
    assert.equal(server.rows.get(ID)!.scheduledAt, "2026-11-02T09:30:00.000Z", "a time the user did change is used");
    await type(p, "");
    await p.press("Save");
    assert.deepEqual([server.rows.get(ID)!.scheduledAt, server.rows.get(ID)!.status], [null, "draft"], "and so is none at all");
    p.close();
  });

  it("that the user changes while it's being saved isn't changed back", async () => {
    process.env.TZ = "Asia/Kolkata";
    const server = savedDrafts(draft(ID, { scheduledAt: "2026-12-02T14:30:00.000Z", status: "scheduled" }));
    let finish = () => {};
    server.saves.push((apply) => new Promise((resolve) => (finish = () => resolve(apply()))));
    const p = await open(Composer, { handle: HANDLE }, { search: `draft=${ID}`, answers: server.answers });
    await p.press("Save");
    await type(p, "2026-12-05T09:15");
    finish();
    await p.settle();
    assert.equal(box(p).value, "2026-12-05T09:15");
    await p.press("Save");
    assert.equal(server.rows.get(ID)!.scheduledAt, "2026-12-05T03:45:00.000Z");
    p.close();
  });
});

describe("a time the user types", () => {
  it("that happens twice is the first one, and stays that one", async () => {
    process.env.TZ = "America/Los_Angeles";
    const server = savedDrafts(draft(ID));
    const p = await open(Composer, { handle: HANDLE }, { search: `draft=${ID}`, answers: server.answers });
    await type(p, "2026-11-01T01:30");
    await p.press("Save");
    await p.press("Save");
    assert.deepEqual([server.rows.get(ID)!.scheduledAt, box(p).value], ["2026-11-01T08:30:00.000Z", "2026-11-01T01:30"]);
    p.close();
  });

  it("that doesn't exist moves forward, and the box and the message say so", async () => {
    process.env.TZ = "America/Los_Angeles";
    const server = savedDrafts(draft(ID));
    const p = await open(Composer, { handle: HANDLE }, { search: `draft=${ID}`, answers: server.answers });
    await type(p, "2027-03-14T02:30");
    await p.press("Save");
    assert.deepEqual([server.rows.get(ID)!.scheduledAt, box(p).value], ["2027-03-14T10:30:00.000Z", "2027-03-14T03:30"]);
    assert.match(note(p), /planned for 03:30, because the clocks go forward and 02:30 doesn't happen that day/);
    await p.press("Save");
    assert.equal(server.rows.get(ID)!.scheduledAt, "2027-03-14T10:30:00.000Z");
    assert.doesNotMatch(note(p), /clocks/, "it's only said when it moved");
    p.close();
  });

  it("that isn't real is never saved as something else", async () => {
    const server = savedDrafts(draft(ID, { scheduledAt: "2026-12-02T14:30:00.000Z", status: "scheduled" }));
    const before = server.all();
    const p = await open(Composer, { handle: HANDLE }, { search: `draft=${ID}`, answers: server.answers });
    await type(p, "2026-13-45T99:99");
    await p.press("Save");
    assert.deepEqual([bodies(p), server.all()], [[], before]);
    assert.equal(p.control("Save").disabled, false, "it can be put right and saved");
    p.close();
  });
});

describe("a time in the address", () => {
  for (const [zone, what, iso, shows] of ZONES.slice(0, 5)) {
    it(`is the one the planner's slot shows: ${what}`, async () => {
      process.env.TZ = zone;
      const server = savedDrafts();
      const p = await open(Composer, { handle: HANDLE }, { search: `at=${encodeURIComponent(fieldTime(new Date(iso)))}`, answers: server.answers });
      assert.equal(box(p).value, shows);
      (elements(p.result()).find((el) => el.props?.placeholder === "Write your post…")!.props!.onChange as (e: object) => void)({ target: { value: "Words" } });
      await p.settle();
      await p.press("Save");
      assert.equal(bodies(p)[0].scheduledAt, new Date(Math.floor(Date.parse(iso) / 60_000) * 60_000).toISOString());
      p.close();
    });
    it(`that's an exact moment is kept to the millisecond: ${what}`, () => {
      process.env.TZ = zone;
      assert.deepEqual(planFromAddress(iso), { field: shows, iso });
    });
  }

  it("keeps its zone, and is nothing at all if it isn't a time", () => {
    process.env.TZ = "Asia/Kolkata";
    const want = { field: "2026-12-02T20:00", iso: "2026-12-02T14:30:00.000Z" };
    // As written, and with the "+" turned into a space, as an address does.
    for (const at of ["2026-12-02T20:00", "2026-12-02T20:00+05:30", "2026-12-02T20:00 05:30", "2026-12-02T06:30:00-08:00", "2026-12-02T14:30:00Z"]) assert.deepEqual(planFromAddress(at), want, at);
    for (const at of [null, undefined, "", "tomorrow", "2026-12-02", "2026-99-99T10:00", "1764685800000", "<script>"]) assert.deepEqual(planFromAddress(at), NO_PLAN, String(at));
  });

  it("from the planner is the slot that was pressed, in every zone", async () => {
    for (const [zone] of ZONES.slice(0, 5)) {
      process.env.TZ = zone;
      const when = new Date(2026, 11, 2, 9);
      const planner = await open(OverviewPage, { handle: HANDLE });
      (planner.child(WeekCalendar).onPlan as (when: Date) => void)(when);
      const [address] = planner.pushed;
      planner.close();
      const server = savedDrafts();
      const p = await open(Composer, { handle: HANDLE }, { search: address.split("?")[1], answers: server.answers });
      assert.equal(box(p).value, "2026-12-02T09:00", zone);
      (elements(p.result()).find((el) => el.props?.placeholder === "Write your post…")!.props!.onChange as (e: object) => void)({ target: { value: "Words" } });
      await p.settle();
      await p.press("Save");
      assert.equal(bodies(p)[0].scheduledAt, when.toISOString(), zone);
      p.close();
      restore();
    }
  });
});

describe("the box and its moment", () => {
  it("never throw, whatever is saved or typed", () => {
    for (const iso of [null, undefined, "", "not a date"]) assert.deepEqual(planAt(iso), NO_PLAN);
    assert.deepEqual(planTyped(""), NO_PLAN);
    assert.deepEqual(planTyped("nonsense"), { field: "nonsense", iso: null });
    assert.deepEqual(planTyped("", planAt("2026-12-02T14:30:00Z")), NO_PLAN, "clearing it doesn't bring the saved time back");
  });
});
