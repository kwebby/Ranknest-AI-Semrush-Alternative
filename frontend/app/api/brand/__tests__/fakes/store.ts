// Stands in for lib/brand/store.
import type { BrandBrain, BrandUpdate, ContentFormat } from "@/lib/brand/types";
import { touch } from "./ledger";

const brain = (property: string) =>
  ({ property, name: property, status: "ready", bannedWords: ["only-in-this-brand"], customWords: [], allowedWords: [], formats: [] }) as unknown as BrandBrain;

export async function getBrain(property: string) {
  touch("getBrain", property);
  return brain(property);
}
export async function updateBrain(property: string, _update: BrandUpdate) {
  touch("updateBrain", property);
  return brain(property);
}
export async function deleteBrain(property: string) {
  touch("deleteBrain", property);
}
export async function getFormats(property: string): Promise<ContentFormat[]> {
  touch("getFormats", property);
  return [];
}
export async function saveFormats(property: string, formats: ContentFormat[]) {
  touch("saveFormats", property);
  return formats;
}
