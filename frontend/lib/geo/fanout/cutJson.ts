/**
 * An AI model's JSON answer, even if it was cut off (its length limit, or a lost connection). What came
 * back was paid for, so every complete item is kept. Pure.
 *
 * It's for the shape these answers have: an object whose values are text or lists. Only whole values and
 * whole list items are kept, never part of one.
 */
export interface ReadJson {
  value: Record<string, unknown>;
  /** It was cut off. */
  cut: boolean;
  /** The list it was cut in. Its whole items are in `value`, and it may have had more. */
  partial: string | null;
}

const asObject = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export function readJson(raw: string | null | undefined): ReadJson | null {
  const text = String(raw ?? "");
  const start = text.indexOf("{");
  if (start < 0) return null;
  // The usual case. Anything outside the outermost braces (a ```json fence, a line of prose) is left out.
  const end = text.lastIndexOf("}");
  if (end > start) {
    try {
      const value = asObject(JSON.parse(text.slice(start, end + 1)));
      if (value) return { value, cut: false, partial: null };
    } catch {
      /* cut off, or not JSON */
    }
  }

  // The last place where everything before it was whole: between two of the object's values, or two items of a list.
  const open: string[] = [];
  let whole: { at: number; open: string[]; key: string | null } | null = null;
  let key: string | null = null;
  const safe = (at: number) => {
    if (open.length === 1) whole = { at, open: [...open], key: null };
    else if (open.length === 2 && open[1] === "[") whole = { at, open: [...open], key };
  };
  for (let i = start; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"') {
      const from = i;
      for (i += 1; i < text.length && text[i] !== '"'; i += 1) if (text[i] === "\\") i += 1;
      if (i >= text.length) break;
      if (open.length === 1 && /^\s*:/.test(text.slice(i + 1, i + 20))) {
        try {
          key = JSON.parse(text.slice(from, i + 1)) as string;
        } catch {
          return null;
        }
      }
    } else if (c === "{" || c === "[") open.push(c);
    else if (c === "}" || c === "]") {
      if (open.pop() !== (c === "}" ? "{" : "[")) return null;
      // The object ended, so it isn't cut off: it isn't JSON.
      if (!open.length) return null;
      safe(i + 1);
    } else if (c === ",") safe(i);
  }
  const last = whole as { at: number; open: string[]; key: string | null } | null;
  if (!last) return null;
  try {
    const closing = [...last.open].reverse().map((o) => (o === "{" ? "}" : "]")).join("");
    const value = asObject(JSON.parse(text.slice(start, last.at) + closing));
    return value && Object.keys(value).length ? { value, cut: true, partial: last.key } : null;
  } catch {
    return null;
  }
}
