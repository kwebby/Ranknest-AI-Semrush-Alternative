// The opportunity chart's labels: beside their own dot, never over another label or another dot, and none
// for a dot hidden under a better one (QA found "dentists near me" labelled on top of the dot it shares).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { placeLabels, type Dot } from "../chart";

const dot = (text: string, x: number, y: number, r = 6): Dot<string> => ({ item: text, x, y, r, text });
const opts = { max: 5, left: 48, right: 1000 };
const box = (l: { x: number; y: number; anchor: string; text: string }) => {
  const w = l.text.length * 6.2;
  const left = l.anchor === "start" ? l.x : l.anchor === "end" ? l.x - w : l.x - w / 2;
  return { l: left, r: left + w, t: l.y - 11, b: l.y + 2 };
};

describe("chart labels", () => {
  it("go on the right of their dot, or on its left near the edge", () => {
    const [a, b] = placeLabels([dot("best dentist near me", 300, 100), dot("invisalign near me", 980, 200)], opts);
    assert.deepEqual([a.anchor, a.x], ["start", 310]);
    assert.deepEqual([b.anchor, b.x], ["end", 970]);
  });

  it("go above or below the dot when both sides are taken", () => {
    const labels = placeLabels([dot("best dentist near me", 900, 100, 12), dot("dentists near me", 870, 104, 6)], { ...opts, top: 14 });
    assert.equal(labels[0].item, "best dentist near me");
    assert.equal(labels[0].anchor, "middle");
  });

  it("skip a dot that sits under a better one", () => {
    const labels = placeLabels([dot("best dentist near me", 500, 100, 12), dot("dentists near me", 500, 100, 12)], opts);
    assert.deepEqual(labels.map((l) => l.item), ["best dentist near me"]);
  });

  it("never cover another label or another dot", () => {
    const dots = [dot("best dentist near me", 400, 100, 12), dot("teeth whitening near me", 405, 112, 5), dot("dental implants cost", 520, 104, 8), dot("dentist 78704", 200, 300), dot("emergency dentist", 230, 302)];
    const labels = placeLabels(dots, opts);
    const boxes = labels.map(box);
    boxes.forEach((b, i) => boxes.forEach((o, j) => i !== j && assert.ok(!(b.l < o.r && b.r > o.l && b.t < o.b && b.b > o.t), `${labels[i].text} / ${labels[j].text}`)));
    for (const [i, b] of boxes.entries()) {
      for (const d of dots) {
        if (d.item === labels[i].item) continue;
        const nx = Math.max(b.l, Math.min(d.x, b.r)), ny = Math.max(b.t, Math.min(d.y, b.b));
        assert.ok((nx - d.x) ** 2 + (ny - d.y) ** 2 >= (d.r + 1) ** 2, `${labels[i].text} covers ${d.item}`);
      }
    }
    assert.ok(labels.length >= 2);
  });
});
