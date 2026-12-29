// What's New: every release note is shown word for word (site icons never change its text), the
// kind filter loses nothing, and the dates and gaps are right whatever the time zone.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RELEASES as SHIPPED, type Release } from "@/lib/changelog";
import { splitSites } from "@/lib/site-icons/host";
import { KINDS, countOf, daysSince, gapLabel, releaseDate, releasesWith } from "../releases";

/** What has shipped, and a longer list that also has fixes, improvements and a release without anything new. */
const RELEASES: Release[] = [
  { version: "9.2", date: "2027-02-01", title: "Repairs", changes: [{ kind: "fix", text: "Pages from www.acme.example and blog.acme.example/post open again." }, { kind: "improvement", text: "Tables load faster." }, { kind: "fix", text: "Dates are right." }] },
  { version: "9.1", date: "2027-01-20", title: "Smaller", changes: [{ kind: "improvement", text: "Less to download." }] },
  ...SHIPPED,
];

describe("the release notes", () => {
  it("are all there, word for word, after looking for sites to give an icon", () => {
    const notes = RELEASES.flatMap((r) => r.changes);
    assert.ok(SHIPPED.length > 0 && SHIPPED.every((r) => r.changes.length > 0));
    for (const { text } of notes) assert.equal(splitSites(text).map((p) => p.text).join(""), text);
  });

  it("lose nothing to the kind filter: the three kinds add up to all of them, in the same order", () => {
    const all = RELEASES.flatMap((r) => r.changes.map((c) => c.text));
    const split = KINDS.flatMap((k) => releasesWith(RELEASES, k.kind).flatMap((r) => r.changes));
    assert.deepEqual(split.map((c) => c.text).sort(), [...all].sort());
    assert.deepEqual(releasesWith(RELEASES, "all").flatMap((r) => r.changes.map((c) => c.text)), all);
    for (const k of KINDS) {
      for (const r of releasesWith(RELEASES, k.kind)) assert.equal(countOf(r, "all"), countOf(RELEASES.find((x) => x.version === r.version)!, k.kind));
    }
  });
});

describe("dates and gaps", () => {
  it("count the days between releases, and know the first one", () => {
    const list = [
      { version: "3", date: "2026-03-30", title: "", changes: [] },
      { version: "2", date: "2026-03-28", title: "", changes: [] },
      { version: "1", date: "2026-03-28", title: "", changes: [] },
    ];
    assert.equal(gapLabel(list, "3"), "2 days after v2", "across a clock change too");
    assert.equal(gapLabel(list, "2"), "Same day as v1");
    assert.equal(gapLabel(list, "1"), "The first release");
    assert.equal(daysSince(list, "missing"), null);
  });

  it("show the day as written, west of Greenwich too", () => {
    const before = process.env.TZ;
    try {
      for (const zone of ["America/Los_Angeles", "Asia/Kolkata"]) {
        process.env.TZ = zone;
        assert.match(releaseDate("2026-10-30"), /30/, zone);
      }
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
});
