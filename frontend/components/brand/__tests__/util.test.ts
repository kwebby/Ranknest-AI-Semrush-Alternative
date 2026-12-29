// What a website's saved colours, sizes and fonts may put into this page's CSS. A CSS background can
// load an address, and "/api/cron" or another site's are ones this page must never load. Then the
// colours chosen for reading, and the copy test's marks, which must match lib/brand/lint's counts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { lintText } from "@/lib/brand/lint";
import type { BrandBrain } from "@/lib/brand/types";
import { IdentityTab } from "../IdentityTab";
import { PreviewTab } from "../PreviewTab";
import { TokensTab } from "../TokensTab";
import { brandPaper, contrast, fontStack, markWords, readableOn, safeColor, safeGradient, safeShadow, safeSize } from "../util";

const BAD = [
  "url(/api/cron)",
  "URL(https://evil.example/x)",
  "u\\72l(/api/cron)",
  "#fff url(/api/cron)",
  "image-set('/api/cron' 1x)",
  "image(/api/cron)",
  "cross-fade(url(/api/cron), red)",
  "linear-gradient(red, blue), url(/api/cron)",
  "linear-gradient(90deg, url(/api/cron), #fff)",
  "linear-gradient(90deg, #fff, #000); background: url(/api/cron)",
  "linear-gradient(90deg, var(--x), #000)",
  "linear-gradient(90deg, attr(data-x), #000)",
  "expression(alert(1))",
  "</style><script>",
];

describe("a website's own styles", () => {
  it("only lets plain colours through", () => {
    for (const ok of ["#fff", "#d97b29", "#d97b2980", "rgb(1, 2, 3)", "rgba(1,2,3,.5)", "hsl(120deg 50% 50% / 0.5)"]) assert.equal(safeColor(ok), ok);
    for (const bad of [...BAD, "red", "#ggg", "", null, undefined]) assert.equal(safeColor(bad), null, String(bad));
  });

  it("only lets gradients of plain colours through", () => {
    for (const ok of ["linear-gradient(90deg, #d97b29, #0f7a43, #1f2a24)", "radial-gradient(circle at center, rgba(1, 2, 3, 0.5) 0%, #fff 100%)"]) assert.equal(safeGradient(ok), ok);
    for (const bad of [...BAD, "#fff", "", null, undefined]) assert.equal(safeGradient(bad), null, String(bad));
  });

  it("only lets plain sizes and shadows through", () => {
    for (const ok of ["12px", "999px", "50%", "0.5rem", "4px 8px"]) assert.equal(safeSize(ok), ok);
    for (const ok of ["0 8px 24px rgba(0, 0, 0, 0.16)", "inset 0 1px 2px #0003, 0 2px 4px #0002"]) assert.equal(safeShadow(ok), ok);
    for (const bad of [...BAD, "calc(1px)", "12px; color: red"]) {
      assert.equal(safeSize(bad), null, bad);
      assert.equal(safeShadow(bad), null, bad);
    }
  });

  it("can't add anything after a font's name", () => {
    assert.equal(fontStack("Open Sans"), '"Open Sans", var(--font-body), sans-serif');
    assert.equal(fontStack('x", url(/api/cron); a:b'), '"x urlapicron ab", var(--font-body), sans-serif');
    assert.equal(fontStack(null), "var(--font-body), sans-serif");
  });

  it("puts none of them in the Identity, Tokens or Preview tabs", () => {
    for (const bad of BAD) {
      const color = { name: "x", hex: bad, role: "brand" };
      const token = [{ name: "x", value: bad }];
      const brain = {
        name: "Brand",
        oneLiner: "",
        colors: { brand: [color], neutrals: [color], semantic: [color], gradients: [], signatureGradient: bad },
        fonts: { sans: bad, families: [{ family: bad, role: "sans", stack: bad, weights: [], source: "system" }] },
        tokens: { radii: token, shadows: token, type: token, spacing: token },
        voice: null,
        logoUrl: "/./api/cron",
        screenshotUrl: "/%2e%2e/api/cron",
      } as unknown as BrandBrain;
      for (const Tab of [IdentityTab, TokensTab, PreviewTab]) {
        const html = renderToStaticMarkup(createElement(Tab, { brain }));
        for (const style of [...html.matchAll(/style="([^"]*)"/g)].map((m) => m[1].replace(/&quot;/g, '"'))) {
          const about = `${Tab.name}: ${bad}\n${style}`;
          // A font's name is the only text a website can add, always in quotes, and it can't end them.
          const names = [...style.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
          for (const name of names) assert.match(name, /^[\p{L}\p{N} _-]+$/u, about);
          const rest = style.replace(/"[^"]*"/g, "");
          const calls = [...rest.matchAll(/([a-z-]+)\(/gi)].map((m) => m[1].toLowerCase());
          assert.deepEqual(calls.filter((c) => !["var", "min", "rgb", "rgba", "hsl", "hsla", "linear-gradient"].includes(c)), [], about);
          assert.ok(!/[\\<>/"']/.test(rest), about);
          const properties = rest.split(";").map((d) => d.split(":")[0].trim());
          assert.deepEqual(properties.filter((name) => !["color", "background-color", "background-image", "border-color", "border-radius", "box-shadow", "font-family", "font-size", ""].includes(name)), [], about);
        }
        assert.ok(!/<img/.test(html), `${Tab.name} loads no picture from an address like that`);
      }
    }
  });
});

describe("colours to read on", () => {
  it("picks the more readable of black and white, for every colour in a gradient", () => {
    assert.equal(readableOn("#ffffff"), "#111827");
    assert.equal(readableOn("#0f3d2e"), "#ffffff");
    assert.ok(Math.abs(contrast("#ffffff", "#000000") - 21) < 1e-9);
    assert.equal(contrast("#ffffff", "nonsense"), 1);
  });

  it("uses the brand's own paper and ink only when they're easy to read", () => {
    const colors = (...hexes: string[]) => ({ colors: { brand: [], semantic: [], gradients: [], neutrals: hexes.map((hex) => ({ hex, name: "", role: "" })) } });
    assert.deepEqual(brandPaper(colors("#1f2a24", "#f4f7f2", "#d9e2da", "#ffffff")), { paper: "#f4f7f2", ink: "#1f2a24" });
    assert.deepEqual(brandPaper(colors("#999999", "#aaaaaa")), { paper: "#ffffff", ink: "#111827" });
    assert.deepEqual(brandPaper({ colors: null }), { paper: "#ffffff", ink: "#111827" });
  });
});

describe("markWords", () => {
  const text = "We delve into the Tapestry of seamless gear. Delve again, but not delved. In today's   world, we try.";
  const words = ["delve", "tapestry", "seamless", "in today's world"];

  it("keeps every character, in order", () => {
    assert.equal(markWords(text, words).map((p) => p.text).join(""), text);
    assert.deepEqual(markWords("", words), []);
    assert.deepEqual(markWords("a b", []), [{ text: "a b", hit: false }]);
  });

  it("marks exactly what the scan counted", () => {
    const counted = lintText(text, words).matches.filter((m) => m.category !== "Structural tell");
    const marked = markWords(text, words).filter((p) => p.hit);
    assert.equal(marked.length, counted.reduce((sum, m) => sum + m.count, 0));
    assert.deepEqual(marked.map((p) => p.text.toLowerCase()), ["delve", "tapestry", "seamless", "delve", "in today's   world"]);
  });

  it("reads a word's own characters, never as a pattern", () => {
    assert.deepEqual(markWords("a+b (c) a.b", ["a+b", "(c)"]).filter((p) => p.hit).map((p) => p.text), ["a+b", "(c)"]);
  });
});
