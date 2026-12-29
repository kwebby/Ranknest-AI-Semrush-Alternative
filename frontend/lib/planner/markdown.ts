/**
 * A planner note's checklist, read and changed as markdown text — shared by the board (NoteNode
 * ticks a box in the card's preview) and AI chat's planner tools (planner_add writes a checklist,
 * planner_update ticks an item). One definition of what a task line is, so a box chat ticks is the
 * box the card draws.
 *
 * A task line is "- [ ] text" (or *, +; [x] or [X] when done), indented any amount; a line inside
 * a ``` or ~~~ fence is never one.
 *
 * Pure — no React, no database — so the server and the client share it.
 */

export const TASK_RE = /^(\s*)[-*+]\s+\[([ xX])\](?:[ \t]+|$)(.*)$/;
export const FENCE_RE = /^\s*(```|~~~)/;

/** A note's lines, whatever line endings it was written with. */
export const noteLines = (markdown: string): string[] => markdown.replace(/\r\n?/g, "\n").split("\n");

/** The markdown with the checklist item on `line` ticked or unticked, or null if it is not one. */
export function toggleTaskLine(markdown: string, line: number): string | null {
  const all = noteLines(markdown);
  if (!TASK_RE.test(all[line] ?? "")) return null;
  all[line] = all[line].replace(/\[([ xX])\]/, (_, c: string) => (c === " " ? "[x]" : "[ ]"));
  return all.join("\n");
}

/**
 * The markdown with the item on `line` set to `checked` — unlike a toggle, asking twice changes
 * nothing the second time (a retried "tick it" must not untick it). Null if `line` is not a task.
 */
export function setTaskLine(markdown: string, line: number, checked: boolean): string | null {
  const all = noteLines(markdown);
  if (!TASK_RE.test(all[line] ?? "")) return null;
  all[line] = all[line].replace(/\[([ xX])\]/, checked ? "[x]" : "[ ]");
  return all.join("\n");
}

export interface NoteTask {
  /** The line it is on (0-based), what toggleTaskLine / setTaskLine take. */
  line: number;
  checked: boolean;
  text: string;
}

/** Every checklist item of a note, in order, skipping fenced code. */
export function noteTasks(markdown: string): NoteTask[] {
  const out: NoteTask[] = [];
  let fence = false;
  noteLines(String(markdown ?? "")).forEach((line, i) => {
    if (FENCE_RE.test(line)) {
      fence = !fence;
      return;
    }
    if (fence) return;
    const task = TASK_RE.exec(line);
    if (task) out.push({ line: i, checked: task[2] !== " ", text: task[3].trim() });
  });
  return out;
}

/** "- [ ] item" lines for a new checklist, each item on one line. */
export const checklistMarkdown = (items: readonly string[]): string =>
  items
    .map((item) => item.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((item) => `- [ ] ${item}`)
    .join("\n");

const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * The checklist item someone means: a 1-based number ("tick 2"), or words — the item that reads
 * exactly so first, else the one item that contains them. Null when nothing (or more than one item)
 * matches, so a vague request never ticks the wrong box.
 */
export function findTask(tasks: readonly NoteTask[], ref: unknown): NoteTask | null {
  if (typeof ref === "number" || (typeof ref === "string" && /^\s*\d{1,3}\s*$/.test(ref))) {
    const n = Number(ref);
    return Number.isInteger(n) && n >= 1 && n <= tasks.length ? tasks[n - 1] : null;
  }
  const want = plain(typeof ref === "string" ? ref : "");
  if (!want) return null;
  const exact = tasks.filter((t) => plain(t.text) === want);
  if (exact.length) return exact[0];
  const partial = tasks.filter((t) => plain(t.text).includes(want));
  return partial.length === 1 ? partial[0] : null;
}
