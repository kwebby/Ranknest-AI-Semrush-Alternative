// The Dashboard group in the sidebar (lib/nav.ts), which the ⌘K palette lists too: Overview is the
// AI home, Performance is the Search Console page that moved out of it, Bing is Bing Webmaster Tools'
// page, and each dashboard route marks exactly one entry under the sidebar's longest-match rule. The
// Reports group lists "Google vs Bing" right after All Reports.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { NAV } = await import("@/lib/nav");
const lucide = await import("lucide-react");

const dashboard = NAV.find((g) => g.key === "dashboard");

/** The sidebar's rule (components/layout/Sidebar.tsx activeFor): the longest href that owns the path. */
function marked(pathname: string): string[] {
  const owners = NAV.flatMap((g) => g.children).filter((c) => pathname === c.href || pathname.startsWith(`${c.href}/`));
  const longest = Math.max(...owners.map((c) => c.href.length));
  return owners.filter((c) => c.href.length === longest).map((c) => c.label);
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

describe("the Dashboard group", () => {
  it("opens on the AI home, with Performance right under it", () => {
    assert.ok(dashboard, "a Dashboard group");
    assert.equal(NAV[0].key, "dashboard", "still the first group");
    assert.deepEqual(
      dashboard!.children.map((c) => [c.label, c.href]),
      [
        ["Overview", "/dashboard"],
        ["Performance", "/dashboard/performance"],
        ["Bing", "/dashboard/bing"],
        ["Trends", "/dashboard/trends"],
        ["Planner", "/dashboard/planner"],
        ["What's New", "/whats-new"],
      ],
    );
  });

  it("describes Overview as the AI home and Performance as the numbers", () => {
    const [overview, performance] = dashboard!.children;
    assert.equal(overview.description, "Ask AI · today's insights");
    assert.equal(overview.icon, lucide.LayoutDashboard);
    assert.equal(performance.description, "Clicks, impressions, CTR, position");
    assert.equal(performance.icon, lucide.ChartLine);
  });

  it("marks exactly one entry on every dashboard route", () => {
    assert.deepEqual(marked("/dashboard"), ["Overview"]);
    assert.deepEqual(marked("/dashboard/performance"), ["Performance"]);
    assert.deepEqual(marked("/dashboard/bing"), ["Bing"]);
    assert.deepEqual(marked("/dashboard/trends"), ["Trends"]);
    assert.deepEqual(marked("/dashboard/planner/2026-10"), ["Planner"]);
  });

  it("is found by the words a user would type in ⌘K", () => {
    assert.ok(paletteFinds("search performance").includes("/dashboard/performance"));
    assert.ok(paletteFinds("search console").includes("/dashboard/performance"));
    assert.ok(paletteFinds("impressions").includes("/dashboard/performance"));
    assert.ok(paletteFinds("ask ai").includes("/dashboard"));
    assert.ok(paletteFinds("ai insights").includes("/dashboard"));
  });

  it("names Bing's page by what it shows, with words a user would type", () => {
    const bing = dashboard!.children.find((c) => c.href === "/dashboard/bing");
    assert.ok(bing, "a Bing entry");
    assert.equal(bing!.description, "Bing clicks, crawl and Copilot citations");
    assert.equal(bing!.icon, lucide.Radar);
    for (const words of ["bing", "bing webmaster", "copilot", "ai performance"]) assert.ok(paletteFinds(words).includes("/dashboard/bing"), words);
  });

  it("has no href twice anywhere in the sidebar", () => {
    const hrefs = NAV.flatMap((g) => g.children.map((c) => c.href));
    assert.equal(new Set(hrefs).size, hrefs.length);
  });
});

describe("the Reports group", () => {
  const reports = NAV.find((g) => g.key === "reports");

  it("lists Google vs Bing right after All Reports", () => {
    assert.ok(reports, "a Reports group");
    const [all, engines] = reports!.children;
    assert.deepEqual([all.label, all.href], ["All Reports", "/reports"]);
    assert.deepEqual([engines.label, engines.href], ["Google vs Bing", "/reports/search-engines"]);
    assert.equal(engines.description, "Both engines side by side");
    assert.equal(engines.icon, lucide.GitCompareArrows);
  });

  it("marks only Google vs Bing on its page, and is found in ⌘K", () => {
    assert.deepEqual(marked("/reports/search-engines"), ["Google vs Bing"]);
    assert.deepEqual(marked("/reports"), ["All Reports"]);
    assert.ok(paletteFinds("google vs bing").includes("/reports/search-engines"));
    assert.ok(paletteFinds("compare engines").includes("/reports/search-engines"));
  });
});
