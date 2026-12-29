import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BRAIN_ENTITY_KINDS, BRAIN_RUN_KINDS, type BrainEdge, type BrainEdgeKind, type BrainNode, type BrainNodeKind } from "@/lib/brain/types";
import { hiddenByKinds } from "../hide";
import { AREAS, GRAPH_COLORS, KIND_META, edgeWord, kindMeta } from "../palette";
import { buildTimeline, joinedTo, nodeSite, versionOf } from "../rows";

const at = (date: number, hour = 12) => new Date(2026, 10, date, hour).toISOString();
const node = (id: string, kind: BrainNodeKind, more: Partial<BrainNode> = {}): BrainNode => ({
  id, scope: "example.com", kind, label: id, summary: null, href: null, property: null, weight: 1, hits: 1, degree: 0, createdAt: at(1), lastSeenAt: at(1), ...more,
});
const edge = (source: string, target: string, kind: BrainEdgeKind, weight = 1): BrainEdge => ({ source, target, kind, weight, createdAt: at(1) });

describe("the Brain's colours and shapes", () => {
  it("gives every kind a name, one of the five area colours, and its family's shape", () => {
    const colors = new Set(AREAS.map((a) => a.color));
    assert.equal(colors.size, 5);
    for (const kind of [...BRAIN_RUN_KINDS, ...BRAIN_ENTITY_KINDS]) {
      const meta = KIND_META[kind];
      assert.ok(meta?.label, kind);
      assert.ok(colors.has(meta.color), kind);
      assert.equal(GRAPH_COLORS[kind], meta.color);
      assert.equal(meta.shape, (BRAIN_RUN_KINDS as readonly string[]).includes(kind) ? "square" : "dot", kind);
    }
    assert.equal(kindMeta("from a newer version").label, "Other");
  });
});

describe("what tells the details panel to check its item again", () => {
  const chat = node("chat", "chat", { summary: "What it said" });
  const boots = node("boots", "term");
  const stove = node("stove", "term");
  const edges = [edge("chat", "boots", "mentions"), edge("chat", "stove", "mentions")];
  const now = versionOf("chat", [chat, boots, stove], edges);

  it("changes with its text, dates, visits, link and connections, and when it goes", () => {
    const differ: Record<string, string> = {
      gone: versionOf("chat", [boots, stove], []),
      "a connection went": versionOf("chat", [chat, boots], edges.slice(0, 1)),
      "a connection was added": versionOf("boots", [chat, boots, stove], [...edges, edge("boots", "stove", "similar")]),
    };
    const changes: Partial<BrainNode>[] = [{ label: "x" }, { summary: "x" }, { summary: null }, { href: "/x" }, { hits: 2 }, { createdAt: at(2) }, { lastSeenAt: at(2) }];
    for (const more of changes) differ[JSON.stringify(more)] = versionOf("chat", [{ ...chat, ...more }, boots, stove], edges);
    const bootsNow = versionOf("boots", [chat, boots, stove], edges);
    for (const [what, version] of Object.entries(differ)) {
      assert.notEqual(version, now, what);
      assert.notEqual(version, bootsNow, what);
    }
  });

  it("stays the same when only other items change, or the map's order and sizes do", () => {
    const others = [{ ...stove, summary: "x", hits: 9 }, { ...chat, weight: 7, degree: 9 }, boots, node("new", "term")];
    assert.equal(versionOf("chat", others, [edge("new", "stove", "similar"), ...edges].reverse()), now);
  });
});

describe("the timeline", () => {
  const chat = node("chat", "chat", { lastSeenAt: at(20, 9) });
  const report = node("report", "report", { lastSeenAt: at(20, 16) });
  const old = node("old", "keyword", { lastSeenAt: at(3) });
  const stove = node("stove", "term", { weight: 5, lastSeenAt: at(28) });
  const boots = node("boots", "term", { weight: 9 });
  const all = [stove, old, chat, boots, report];

  it("lists what the user did, newest first, and not what it was about", () => {
    const items = buildTimeline(all, []);
    assert.deepEqual(items.map((i) => i.node.id), ["report", "chat", "old"]);
    assert.equal(items[0].day, items[1].day);
    assert.notEqual(items[1].day, items[2].day);
  });

  it("says how each connection reads from that end, the strongest first", () => {
    const edges = [
      edge("chat", "stove", "mentions", 0.5),
      edge("chat", "boots", "mentions", 0.5),
      edge("chat", "report", "derived", 0.9),
      edge("old", "chat", "follows", 0.1),
      edge("chat", "not on the map", "about", 1),
    ];
    const items = buildTimeline(all, edges);
    const joined = (id: string) => items.find((i) => i.node.id === id)?.joined.map((j) => `${j.word} ${j.node.id}`);
    assert.deepEqual(joined("chat"), ["Came from report", "Mentions boots", "Mentions stove", "Follows old"]);
    assert.deepEqual(joined("report"), ["Led to chat"]);
    assert.deepEqual(joined("old"), ["Followed by chat"]);
  });

  it("copes with a date it can't read", () => {
    const items = buildTimeline([node("broken", "chat", { lastSeenAt: "soon" }), chat], []);
    assert.deepEqual(items.map((i) => i.node.id), ["chat", "broken"]);
  });

  it("words a connection kind it doesn't know with its own name", () => {
    assert.equal(edgeWord("inspired", "in"), "inspired");
    assert.equal(edgeWord("about", "out"), "About");
  });
});

describe("joinedTo", () => {
  it("is the node and what's one step away", () => {
    const edges = [edge("a", "b", "about"), edge("c", "a", "similar"), edge("b", "d", "within")];
    assert.deepEqual([...joinedTo("a", edges)].sort(), ["a", "b", "c"]);
    assert.equal(joinedTo(null, edges).size, 0);
  });
});

describe("nodeSite", () => {
  it("is the address of a site or page, and never a guess from any other name", () => {
    assert.equal(nodeSite(node("example.com", "site")), "example.com");
    assert.equal(nodeSite(node("peakgear.example", "domain")), "peakgear.example");
    assert.equal(nodeSite(node("/guides", "page", { href: "https://example.com/guides" })), "https://example.com/guides");
    assert.equal(nodeSite(node("evil.example", "chat")), null);
    assert.equal(nodeSite(node("node.dev", "term")), null);
  });
});

describe("hiding a kind", () => {
  // A pages-only llms.txt run, and an audit of the same site.
  const nodes = [node("llms", "llms"), node("audit", "audit"), node("site", "site"), node("listed", "page"), node("audited", "page")];
  const edges = [
    edge("llms", "site", "about"),
    edge("audit", "site", "about"),
    edge("llms", "listed", "mentions"),
    edge("audit", "audited", "mentions"),
    edge("listed", "site", "within"),
    edge("audited", "site", "within"),
  ];
  const left = (...hidden: BrainNodeKind[]) => {
    const gone = hiddenByKinds(nodes, edges, new Set(hidden));
    return nodes.map((n) => n.id).filter((id) => !gone.has(id));
  };

  it("takes what its runs found, but never another tool's runs or what they're about", () => {
    assert.deepEqual(left(), ["llms", "audit", "site", "listed", "audited"]);
    assert.deepEqual(left("llms"), ["audit", "site", "audited"]);
    assert.deepEqual(left("page"), ["llms", "audit", "site"]);
  });
});
