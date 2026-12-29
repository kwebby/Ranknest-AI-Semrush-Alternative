// One tool list, three readers: the server registry (what runs), the catalog (what the model is
// told and what the cards show) and the chat UI's @ menu (components/aichat/tools.ts). They used to
// be kept by hand and drifted; these checks keep them the same list, and hold the rules every
// tool's metadata carries.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as Lucide from "lucide-react";

process.env.SEOFY_DATA_DIR ??= "/nonexistent-ranknest-tools-catalog";

const { AI_TOOLS, TOOL_META } = await import("../catalog");
const ui = await import("../../../../components/aichat/tools");
const { REGISTERED_TOOL_NAMES, BRAIN_TOOL_NAMES, buildToolSpecs } = await import("../registry");

/** Each tool's cost, and whether it makes a deliverable. */
const FIRST_TOOLS: Record<string, { cost: string; creates: boolean; long?: boolean }> = {
  job_wait: { cost: "free", creates: false, long: true },
  audit_start: { cost: "dataforseo", creates: false, long: true },
  audit_runs: { cost: "free", creates: false },
  audit_report: { cost: "free", creates: false },
  audit_analyze: { cost: "ai", creates: false },
  audit_report_pdf: { cost: "ai", creates: true, long: true },
  audit_export_csv: { cost: "free", creates: true },
  write_content: { cost: "ai", creates: true, long: true },
  content_brief: { cost: "ai", creates: true, long: true },
  create_carousel: { cost: "image", creates: true, long: true },
  create_thumbnail: { cost: "image", creates: true, long: true },
  llms_txt_generate: { cost: "ai", creates: true, long: true },
  export_table: { cost: "free", creates: true },
  gsc_analytics: { cost: "free", creates: false },
  indexation_inspect: { cost: "quota", creates: false },
  library_search: { cost: "free", creates: false },
  insights_read: { cost: "free", creates: false },
};

describe("the catalog, the registry and the chat UI agree", () => {
  it("every catalog tool is registered, and every registered tool is in the catalog", () => {
    assert.deepEqual([...REGISTERED_TOOL_NAMES].sort(), AI_TOOLS.map((t) => t.name).sort());
    assert.equal(new Set(AI_TOOLS.map((t) => t.name)).size, AI_TOOLS.length, "tool names are unique");
  });

  it("the UI's by-name lookup IS the catalog's, so every card has a label and icon", () => {
    assert.equal(ui.TOOLS_BY_NAME, TOOL_META);
    for (const name of REGISTERED_TOOL_NAMES) {
      assert.ok(ui.TOOLS_BY_NAME[name], `${name} has a UI entry`);
      assert.equal(ui.TOOLS_BY_NAME[name].label, TOOL_META[name].label);
    }
  });

  it("the @ menu is the catalog minus the Brain tools and `menu: false`, in catalog order", () => {
    const expected = AI_TOOLS.filter((t) => t.menu !== false && t.group !== "brain");
    assert.deepEqual(
      ui.TOOLS.map((t) => t.name),
      expected.map((t) => t.name),
    );
    for (const t of ui.TOOLS) assert.equal(t, TOOL_META[t.name], `${t.name} is the catalog's own object`);
    for (const name of BRAIN_TOOL_NAMES) assert.ok(!ui.TOOLS.some((t) => t.name === name), `${name} stays out of the menu`);
    for (const name of ["job_wait", "x_search", "x_account_posts", "x_score_draft"]) {
      assert.ok(!ui.TOOLS.some((t) => t.name === name), `${name} stays out of the menu`);
    }
    // The tools the menu has always offered are all still there.
    for (const name of [
      "backlinks_overview", "backlinks_gap", "keyword_research", "serp_analyzer", "domain_overview", "domain_keyword_gap",
      "internal_links", "gsc_strikers", "gsc_get_more_clicks", "gsc_search_trends", "gsc_cannibalization", "gsc_rank_higher",
      "gsc_metrics", "indexation", "ai_visibility", "prompt_research", "search_knowledge_base", "fetch_url", "web_search",
    ]) {
      assert.ok(ui.TOOLS.some((t) => t.name === name), `${name} is still in the menu`);
    }
  });

  it("every group has a label, a colour and a place in the menu order (except the Brain)", () => {
    for (const t of AI_TOOLS) {
      assert.ok(ui.GROUP_LABEL[t.group], `${t.group} label`);
      assert.match(ui.GROUP_COLOR[t.group], /^#[0-9a-f]{6}$/i);
      if (t.group !== "brain") assert.ok(ui.GROUP_ORDER.includes(t.group), `${t.group} is ordered`);
    }
  });

  it("every icon is a real lucide icon (an unknown name renders as a wrench)", () => {
    const icons = Lucide as unknown as Record<string, unknown>;
    for (const t of AI_TOOLS) assert.ok(icons[t.icon], `${t.name}: lucide has ${t.icon}`);
  });
});

describe("each tool's metadata", () => {
  it("each new tool carries the cost, long and creates the plan's table gives it", () => {
    for (const [name, want] of Object.entries(FIRST_TOOLS)) {
      const meta = TOOL_META[name];
      assert.ok(meta, `${name} is in the catalog`);
      assert.equal(meta.cost ?? "free", want.cost, `${name} cost`);
      assert.equal(!!meta.creates, want.creates, `${name} creates`);
      if (want.long) assert.equal(meta.long, true, `${name} long`);
    }
  });

  it("the DataForSEO lookups say they spend", () => {
    for (const name of ["backlinks_overview", "backlinks_gap", "keyword_research", "serp_analyzer", "domain_overview", "domain_keyword_gap", "ai_visibility", "prompt_research"]) {
      assert.equal(TOOL_META[name].cost, "dataforseo", name);
    }
  });

  it("no tool lets the model name a Brain, a scope or a Search Console property", () => {
    for (const spec of buildToolSpecs()) {
      for (const key of Object.keys(spec.function.parameters.properties)) {
        assert.ok(!/^(scope|brain|property|site_?url|siteurl|kb_?namespace)$/i.test(key), `${spec.function.name} takes "${key}"`);
      }
    }
  });

  it("a turn narrowed to an @-mentioned tool also gets the free tools its result sends the model to", () => {
    // Picking "Run site audit" in the @ menu used to offer audit_start alone: the audit started,
    // and job_wait and audit_report came back as "There is no tool named …".
    assert.deepEqual(buildToolSpecs(["audit_start"]).map((s) => s.function.name).sort(), ["audit_report", "audit_start", "job_wait"]);
    assert.deepEqual(buildToolSpecs(["llms_txt_generate"]).map((s) => s.function.name).sort(), ["job_wait", "llms_txt_generate"]);
    // Narrowing still narrows: a tool with no companions comes alone, and none adds a paid tool.
    assert.deepEqual(buildToolSpecs(["keyword_research"]).map((s) => s.function.name), ["keyword_research"]);
    for (const t of AI_TOOLS) {
      for (const next of t.companions ?? []) {
        assert.ok(TOOL_META[next], `${t.name}: companion ${next} is a tool`);
        assert.equal(TOOL_META[next].cost ?? "free", "free", `${t.name}: companion ${next} spends nothing`);
      }
    }
  });

  it("descriptions the model reads stay one paragraph and say when the user is asked", () => {
    for (const t of AI_TOOLS) {
      assert.ok(t.description.length <= 600 && !t.description.includes("\n"), `${t.name} description`);
      if (FIRST_TOOLS[t.name] && FIRST_TOOLS[t.name].cost !== "free") assert.match(t.description, /asked first|asks first/, `${t.name} says it asks`);
    }
  });
});
