// lib/audit/domain: the domain key the audit page and the server share, and the per-domain settings
// profile the page saves. A pasted " https://site.com" used to come out as "https:" and get crawled
// as a host; changing the target with Audit settings open used to save one property's snippets
// over another's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_AUDIT_CONFIG, type AuditConfig } from "../config";
import { editProfile, normalizeDomain, openProfile, profileToSave, type DomainProfile } from "../domain";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("normalizeDomain: what the user pastes", () => {
  const cases: [string, string][] = [
    [" https://example.com/", "example.com"],
    ["HTTPS://Example.com", "example.com"],
    ["Https://example.com", "example.com"],
    [" www.example.com", "example.com"],
    ["WWW.Example.com", "example.com"],
    ["\thttp://www.example.com/blog/post\n", "example.com"],
    ["sc-domain:www.example.com/x", "example.com"],
    [" SC-DOMAIN:Example.com", "example.com"],
    ["https://www.example.com/path?q=1#top", "example.com"],
    ["example.com?utm_source=x", "example.com"],
    ["example.com#pricing", "example.com"],
    ["https://blog.example.co.uk/", "blog.example.co.uk"],
    ["http://localhost:3000/x", "localhost:3000"],
    ["", ""],
    ["   ", ""],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} → ${JSON.stringify(expected)}`, () => {
      assert.equal(normalizeDomain(input), expected);
    });
  }

  it("never turns a scheme into the host", () => {
    for (const input of [" https://site.com", "HTTPS://site.com", " http://site.com/", "Http://site.com"]) {
      assert.equal(normalizeDomain(input), "site.com", JSON.stringify(input));
    }
  });

  it("keeps every key the old chain already got right, so saved runs and History still match", () => {
    // The chain the page and service.ts each had before. For well-formed input it must agree,
    // or reports saved under the old key would stop being found.
    const legacy = (value: string) =>
      value
        .replace(/^sc-domain:/, "")
        .replace(/^https?:\/\//, "")
        .replace(/\/.*$/, "")
        .replace(/^www\./, "")
        .trim()
        .toLowerCase();
    for (const input of [
      "example.com",
      "www.example.com",
      "https://example.com/",
      "https://www.example.com/blog/",
      "http://example.com",
      "sc-domain:example.com",
      "sc-domain:www.example.com",
      "Example.com",
      "shop.example.com ",
      "https://example.com:8443/",
    ]) {
      assert.equal(normalizeDomain(input), legacy(input), JSON.stringify(input));
    }
  });

  it("is idempotent", () => {
    for (const input of [" HTTPS://www.Example.com/x?y#z", "sc-domain:example.com", "example.com"]) {
      const once = normalizeDomain(input);
      assert.equal(normalizeDomain(once), once);
    }
  });
});

// Read as source rather than imported: service.ts pulls in lib/gsc/store, which fixes its data
// folder at load time, and this runner shares one module cache with the route tests.
describe("normalizeDomain: one function on both sides", () => {
  it("service.ts re-exports this one, so routes and jobs.ts key the same way", () => {
    const service = readFileSync(path.join(here, "../service.ts"), "utf8");
    assert.match(service, /^import \{ normalizeDomain \} from "\.\/domain";$/m);
    assert.match(service, /^export \{ normalizeDomain \};$/m);
    assert.doesNotMatch(service, /function normalizeDomain/);
  });

  it("the audit page has no regex chain of its own left", () => {
    const view = readFileSync(path.join(here, "../../../components/audit/AuditView.tsx"), "utf8");
    assert.match(view, /import \{[^}]*\bnormalizeDomain\b[^}]*\} from "@\/lib\/audit\/domain"/);
    assert.doesNotMatch(view, /replace\(\/\^https\?/);
    assert.doesNotMatch(view, /\btoDomain\b/);
  });
});

// --- the settings profile -------------------------------------------------------------------

/** localStorage, as loadStoredConfig/storeConfig use it: one entry per domain. */
function fakeStorage(seed: Record<string, AuditConfig> = {}) {
  const entries = new Map(Object.entries(seed).map(([d, c]) => [d, JSON.stringify(c)]));
  const writes: string[] = [];
  return {
    entries,
    writes,
    load: (domain: string): AuditConfig =>
      entries.has(domain) ? (JSON.parse(entries.get(domain)!) as AuditConfig) : DEFAULT_AUDIT_CONFIG,
    store: (domain: string, config: AuditConfig) => {
      writes.push(domain);
      entries.set(domain, JSON.stringify(config));
    },
    read: (domain: string) => (entries.has(domain) ? (JSON.parse(entries.get(domain)!) as AuditConfig) : null),
  };
}

/**
 * AuditView's wiring, step for step: one `profile` state, a load effect on the target that calls
 * openProfile, and a save effect on `[profile]` that writes profileToSave. React re-runs that
 * effect only when the profile object changes, and the panel no longer saves anything itself.
 */
function page(storage: ReturnType<typeof fakeStorage>) {
  let profile: DomainProfile<AuditConfig> = { domain: "", config: DEFAULT_AUDIT_CONFIG, edited: false };
  let committed: DomainProfile<AuditConfig> | null = null;
  const commit = () => {
    if (profile === committed) return;
    committed = profile;
    const save = profileToSave(profile);
    if (save) storage.store(save.domain, save.config);
  };
  commit();
  return {
    get profile() {
      return profile;
    },
    /** The target box or the header picker changed: the load effect runs. */
    target(value: string) {
      // The render with the new target commits first, with the old profile untouched.
      commit();
      const domain = normalizeDomain(value);
      if (domain) profile = openProfile(domain, storage.load);
      commit();
    },
    /** The panel's onChange, i.e. setProfile((prev) => editProfile(prev, next)). Several per tick. */
    edit(...updates: (AuditConfig | ((prev: AuditConfig) => AuditConfig))[]) {
      for (const next of updates) profile = editProfile(profile, next);
      commit();
    },
  };
}

const snippet = (id: string) => ({ id, name: id, code: "return seofy.data(1);", enabled: true });
const withSnippets = (...ids: string[]) => (prev: AuditConfig): AuditConfig => ({
  ...prev,
  crawl: { ...prev.crawl, snippets: [...prev.crawl.snippets, ...ids.map(snippet)] },
});
const configA: AuditConfig = withSnippets("a-title", "a-schema", "a-ga4")(DEFAULT_AUDIT_CONFIG);

describe("settings profile: a config is only ever saved under the domain it was loaded for", () => {
  it("switching property with settings open leaves the other property's snippets alone", () => {
    const storage = fakeStorage({ "a.com": configA });
    const view = page(storage);
    view.target("b.com");
    view.edit(withSnippets("b-only"), (prev) => ({ ...prev, crawl: { ...prev.crawl, maxPages: 40 } }));
    assert.deepEqual(storage.writes, ["b.com"]);

    view.target("a.com"); // the header picker
    assert.deepEqual(storage.read("a.com"), configA, "A's three snippets survive");
    assert.deepEqual(view.profile.config, configA, "and A's settings are what the next run sends");
    assert.equal(storage.read("b.com")?.crawl.snippets[0]?.id, "b-only");
    assert.equal(storage.read("b.com")?.crawl.maxPages, 40);
    assert.deepEqual(storage.writes, ["b.com"], "opening A wrote nothing");
  });

  it("typing a domain letter by letter writes no partial keys and keeps the target's entry", () => {
    const storage = fakeStorage({ "a.com": configA });
    const view = page(storage);
    view.target("b.com");
    view.edit(withSnippets("b-only"));
    let typed = "";
    view.target(typed);
    for (const ch of "https://a.com") view.target((typed += ch));
    assert.deepEqual(storage.writes, ["b.com"]);
    assert.deepEqual([...storage.entries.keys()].sort(), ["a.com", "b.com"]);
    assert.deepEqual(storage.read("a.com"), configA);
    assert.equal(view.profile.domain, "a.com");
  });

  it("opening the panel before properties load can't write the defaults over the first property", () => {
    const storage = fakeStorage({ "a.com": configA });
    const view = page(storage);
    view.edit((prev) => ({ ...prev, crawl: { ...prev.crawl, maxPages: 10 } })); // no domain yet
    view.target("a.com");
    assert.deepEqual(storage.writes, []);
    assert.deepEqual(storage.read("a.com"), configA);
  });

  it("edits after a switch land under the new domain only", () => {
    const storage = fakeStorage({ "a.com": configA });
    const view = page(storage);
    view.target("b.com");
    view.target("a.com");
    view.edit(withSnippets("a-new"));
    assert.deepEqual(storage.writes, ["a.com"]);
    assert.deepEqual(
      storage.read("a.com")?.crawl.snippets.map((s) => s.id),
      ["a-title", "a-schema", "a-ga4", "a-new"],
    );
    assert.equal(storage.read("b.com"), null);
  });

  it("functional edits in one tick all land, and Reset is saved under the profile's own domain", () => {
    const storage = fakeStorage();
    const view = page(storage);
    view.target("c.com");
    view.edit(
      (prev) => ({ ...prev, crawl: { ...prev.crawl, renderJs: !prev.crawl.renderJs } }),
      (prev) => ({ ...prev, crawl: { ...prev.crawl, respectRobots: !prev.crawl.respectRobots } }),
      withSnippets("c1"),
    );
    const saved = storage.read("c.com")!;
    assert.equal(saved.crawl.renderJs, !DEFAULT_AUDIT_CONFIG.crawl.renderJs);
    assert.equal(saved.crawl.respectRobots, !DEFAULT_AUDIT_CONFIG.crawl.respectRobots);
    assert.equal(saved.crawl.snippets.length, 1);

    view.edit(DEFAULT_AUDIT_CONFIG); // the panel's Reset passes a value, not a function
    assert.deepEqual(storage.read("c.com"), DEFAULT_AUDIT_CONFIG);
    assert.deepEqual(storage.writes, ["c.com", "c.com"]);
  });

  it("editProfile never moves a config to another domain, and profileToSave needs an edit and a domain", () => {
    const opened = openProfile("a.com", () => configA);
    assert.equal(profileToSave(opened), null);
    const edited = editProfile(opened, withSnippets("x"));
    assert.equal(edited.domain, "a.com");
    assert.equal(opened.config.crawl.snippets.length, 3, "the previous profile is not mutated");
    assert.deepEqual(profileToSave(edited), { domain: "a.com", config: edited.config });
    assert.equal(profileToSave(editProfile({ domain: "", config: configA, edited: false }, configA)), null);
  });
});
