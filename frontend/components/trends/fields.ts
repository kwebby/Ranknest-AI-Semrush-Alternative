import type { RowActionItem } from "@/components/actions/actionItems";

export type FieldValue = string | number;

/** Shown in a section of its own, with its links. */
const OWN_SECTION = "Why it's popular";

/** An item's fields that have something to show: no blanks, and yes or no in words. */
export function detailFields(item: RowActionItem): [string, FieldValue][] {
  return (item.fields ?? []).flatMap(([label, value]): [string, FieldValue][] => {
    if (label === OWN_SECTION || value === null || value === undefined || value === "") return [];
    if (typeof value === "boolean") return [[label, value ? "Yes" : "No"]];
    return [[label, typeof value === "number" ? value.toLocaleString("en-US") : String(value)]];
  });
}
