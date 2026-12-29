/** JSON for requests no task covers: built from a JSON schema, or from the shape a prompt describes. */
import { sampleNow } from "../../world";
import { capitalise, topicFor, type Topic } from "./topics";

type Schema = { type?: string | string[]; enum?: unknown[]; const?: unknown; properties?: Record<string, Schema>; required?: string[]; items?: Schema; anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[]; $ref?: string; $defs?: Record<string, Schema>; definitions?: Record<string, Schema>; minItems?: number; maxItems?: number; minimum?: number; maximum?: number; maxLength?: number; format?: string };

/** Text that suits a field's name. */
function words(key: string, t: Topic, n: number): string {
  const k = key.toLowerCase();
  if (/title|headline|name|heading|label/.test(k)) return n ? t.sections[n % t.sections.length].heading : t.title;
  if (/url|link|href/.test(k)) return `https://example.com${t.page || "/"}`;
  if (/question/.test(k)) return t.faq[n % t.faq.length][0];
  if (/keyword|query|term|tag|topic|entit/.test(k)) return n ? t.terms[n % t.terms.length] : t.name;
  if (/date|time/.test(k)) return sampleNow().toISOString().slice(0, 10);
  if (/summary|verdict|answer|description|message|text|content/.test(k)) return t.short;
  return t.sections[n % t.sections.length].text[0];
}

/** A value that fits a JSON schema, including its limits. */
export function fromSchema(schema: Schema, about: string): unknown {
  const t = topicFor(about);
  const build = (s: Schema, key: string, n: number, depth: number): unknown => {
    if (depth > 12) return null;
    if (s.$ref) return build({ ...schema.$defs, ...schema.definitions }[s.$ref.split("/").pop() ?? ""] ?? {}, key, n, depth + 1);
    if (s.const !== undefined) return s.const;
    if (s.enum?.length) return s.enum[n % s.enum.length];
    if (s.allOf?.length) return build(s.allOf.reduce<Schema>((a, b) => ({ ...a, ...b, properties: { ...a.properties, ...b.properties } }), {}), key, n, depth + 1);
    const choice = s.anyOf ?? s.oneOf;
    if (choice?.length) return build(choice.find((c) => c.type !== "null") ?? choice[0], key, n, depth + 1);
    const type = Array.isArray(s.type) ? s.type.find((x) => x !== "null") : s.type;
    if (type === "object" || s.properties) return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, build(v, k, n, depth + 1)]));
    if (type === "array") return Array.from({ length: Math.min(s.maxItems ?? 3, Math.max(s.minItems ?? 0, 3)) }, (_, i) => build(s.items ?? { type: "string" }, key.replace(/s$/, ""), i, depth + 1));
    if (type === "integer" || type === "number") { const low = s.minimum ?? 0, v = Math.min(s.maximum ?? low + 10, low + 1 + n); return type === "integer" ? Math.round(v) : v; }
    if (type === "boolean") return true;
    if (type === "null") return null;
    if (s.format === "uri") return "https://example.com/";
    if (s.format === "email") return "sam@example.com";
    return words(key, t, n).slice(0, s.maxLength ?? 400);
  };
  return build(schema, "", 0, 0);
}

/**
 * Reads the shape a prompt describes, such as { "title": string, "items": [ { "n": number } ] }, and returns a
 * value with that shape. It skips notes in brackets and after //. Null when there's no shape to read.
 */
export function fromShape(prompt: string, about: string): unknown {
  const starts = /JSON[^{[]{0,80}([{[])/gi, t = topicFor(about);
  let best: unknown = null;
  for (let m = starts.exec(prompt); m; m = starts.exec(prompt)) {
    const text = prompt.slice(m.index + m[0].length - 1).replace(/\/\/[^\n]*/g, "");
    let i = 0;
    const space = () => { for (;;) { while (/[\s,|…]/.test(text[i] ?? "")) i += 1; if (text[i] !== "(") return; let depth = 0; do { if (text[i] === "(") depth += 1; if (text[i] === ")") depth -= 1; i += 1; } while (depth && i < text.length); } };
    const quoted = (): string | null => { if (text[i] !== '"') return null; const end = text.indexOf('"', i + 1); if (end < 0) return null; const s = text.slice(i + 1, end); i = end + 1; return s; };
    const value = (key: string, n: number, depth: number): unknown => {
      space();
      if (depth > 10) throw new Error("too deep");
      if (text[i] === "{") {
        i += 1;
        const out: Record<string, unknown> = {};
        for (;;) {
          space();
          if (text[i] === "}") { i += 1; return out; }
          const k = quoted();
          if (k === null) throw new Error("no key");
          space();
          if (text[i] !== ":") throw new Error("no colon");
          i += 1;
          out[k] = value(k, n, depth + 1);
        }
      }
      if (text[i] === "[") {
        i += 1; space();
        const from = i, one = text[i] === "]" ? words(key, t, 0) : value(key, 0, depth + 1), end = i;
        const all = [one];
        if (end > from) for (const at of [1, 2]) { i = from; all.push(value(key, at, depth + 1)); }
        i = end; space();
        while (text[i] && text[i] !== "]") i += 1;
        i += 1;
        return all;
      }
      const s = quoted();
      if (s !== null) { space(); while (text[i] === '"') { quoted(); space(); } return /^[<…]|\.{3}|\s\w+\s/.test(s) || !s ? words(key, t, n) : s.split("|")[0]; }
      const word = /^[A-Za-z<0-9-]+[^,}\]\n(]*/.exec(text.slice(i))?.[0] ?? "";
      if (!word) throw new Error("no value");
      i += word.length;
      if (/string\[\]/.test(word)) { if (text[i] === "]") i += 1; return [0, 1, 2].map((x) => words(key, t, x)); }
      if (/^(string|text)/.test(word) && text[i] === "]") { i += 1; return [0, 1, 2].map((x) => words(key, t, x)); }
      if (/number|integer|\d/.test(word)) return /100/.test(word) ? 70 : 1 + n;
      if (/bool|true|false/.test(word)) return true;
      return /null/.test(word) && !/string/.test(word) ? null : words(key, t, n);
    };
    try { const found = value("", 0, 0); if (!best || JSON.stringify(found).length > JSON.stringify(best).length) best = found; } catch { /* not a shape */ }
  }
  return best;
}

/** Plain text for anything else. */
export function general(question: string): string {
  const t = topicFor(question);
  return `${t.short}\n\n${t.sections.slice(0, 3).map((s) => `- **${capitalise(s.heading)}:** ${s.text[0]}`).join("\n")}`;
}
