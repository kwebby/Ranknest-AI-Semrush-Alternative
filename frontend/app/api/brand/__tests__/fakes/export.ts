// Stands in for lib/brand/export.
import type { BrandBrain } from "@/lib/brand/types";
import { touch } from "./ledger";

export async function buildBrandZip(brain: BrandBrain): Promise<Uint8Array> {
  touch("buildBrandZip", brain.property);
  return new Uint8Array([80, 75]);
}
