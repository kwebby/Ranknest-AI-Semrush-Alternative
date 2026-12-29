// The way into the Library: its group in the sidebar (lib/nav.ts), which the ⌘K palette lists
// too. Checks the group sits after GEO and before Property, that its children are the Library's
// own tabs (same routes, same icons, same order), that every Library route marks exactly one of
// them under the sidebar's longest-match rule, and that the palette's words find them.
// `node lib/library/__tests__/run.mjs nav`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { NAV } = await import("../../nav");
const { LIBRARY_SECTIONS } = await import("../../../components/library/format");
const { SECTION_ICON } = await import("../../../components/library/icons");
const lucide = await import("lucide-react");

const library = NAV.find((g) => g.key === "library");

/** The sidebar's rule (components/layout/Sidebar.tsx activeFor): the longest href that owns the path. */
function marked(pathname: string): string[] {
  const owners = NAV.flatMap((g) => g.children).filter((c) => pathname === c.href || pathname.startsWith(`${c.href}/`));
  const longest = Math.max(...owners.map((c) => c.href.length));
  return owners.filter((c) => c.href.length === longest).map((c) => c.href);
}

/** What the palette matches a tool on (components/CommandPalette.tsx): title, "Group · description", aliases. */
function paletteFinds(query: string): string[] {
  const q = query.trim().toLowerCase();
  return NAV.flatMap((g) =>
    g.children
      .filter((c) => `${c.label} ${g.label} · ${c.description} ${(c.aliases ?? []).join(" ")}`.toLowerCase().includes(q))
      .map((c) => c.href),
  );
}

describe("the Library in the sidebar", () => {
  it("is its own group, Assets, after the tool groups (GEO, then Local) and before Property, under the Library icon", () => {
    assert.ok(library, "a Library group");
    const keys = NAV.map((g) => g.key);
    // Local (Google Maps tools, added 2026-12) is the last tool group; the Library of files follows the tools.
    assert.equal(keys.indexOf("local"), keys.indexOf("geo") + 1, "Local right after GEO");
    assert.equal(keys.indexOf("library"), keys.indexOf("local") + 1, "Library right after Local");
    assert.equal(keys.indexOf("property"), keys.indexOf("library") + 1, "right before Property");
    assert.equal(library.label, "Library");
    assert.equal(library.eyebrow, "Assets");
    assert.equal(library.icon, lucide.Library);
  });

  it("lists the Library's tabs, in tab order, with the tab icons", () => {
    assert.deepEqual(
      library!.children.map((c) => [c.label, c.href]),
      [
        ["All", "/library"],
        ["Documents", "/library/docs"],
        ["PDFs", "/library/pdfs"],
        ["Spreadsheets", "/library/spreadsheets"],
        ["Images", "/library/images"],
        ["Carousels", "/library/carousels"],
      ],
    );
    assert.deepEqual(
      library!.children.map((c) => c.href),
      LIBRARY_SECTIONS.map((s) => s.href),
      "the same routes as the page's own tabs",
    );
    library!.children.forEach((c, i) => assert.equal(c.icon, SECTION_ICON[LIBRARY_SECTIONS[i].key], c.label));
    const want = { All: lucide.Library, Documents: lucide.FileText, PDFs: lucide.FileDown, Spreadsheets: lucide.FileSpreadsheet, Images: lucide.FileImage, Carousels: lucide.Images };
    for (const c of library!.children) assert.equal(c.icon, want[c.label as keyof typeof want], c.label);
  });

  it("marks exactly one child on every Library route — a tab its own, an item page All", () => {
    for (const s of LIBRARY_SECTIONS) assert.deepEqual(marked(s.href), [s.href], s.href);
    assert.deepEqual(marked("/library/item/12"), ["/library"]);
    assert.deepEqual(marked("/library/item/0256e73c-2fe3-450a-9df9-4b5563f9802f"), ["/library"]);
    // The AI group's Carousels is another page; neither claims the other's route.
    assert.deepEqual(marked("/ai/carousels"), ["/ai/carousels"]);
    assert.deepEqual(marked("/library/carousels"), ["/library/carousels"]);
  });

  it("no two tools anywhere share an href (the palette keys on it, the sidebar marks by it)", () => {
    const hrefs = NAV.flatMap((g) => g.children.map((c) => c.href));
    assert.equal(new Set(hrefs).size, hrefs.length);
  });

  it("the palette finds the Library by its name and by the words people use for files", () => {
    // The palette shows its first 12 tools: the Library has to be among them, not just matched.
    for (const word of ["library", "files", "downloads", "exports", "assets"]) {
      const at = paletteFinds(word).indexOf("/library");
      assert.ok(at >= 0 && at < 12, `${word}: at ${at}`);
    }
    assert.ok(paletteFinds("pdf").includes("/library/pdfs"));
    assert.ok(paletteFinds("csv").includes("/library/spreadsheets"));
    assert.ok(paletteFinds("docs").includes("/library/docs"));
    assert.ok(paletteFinds("images").includes("/library/images"));
    assert.deepEqual(paletteFinds("library").filter((h) => h.startsWith("/library")).length, 6);
  });
});
