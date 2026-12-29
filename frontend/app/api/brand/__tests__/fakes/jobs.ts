// Stands in for lib/brand/jobs: a build would spend the user's AI key.
import { touch } from "./ledger";

export function startBrandBuild(property: string): string {
  touch("startBrandBuild", property);
  return "job-1";
}
export const getBrandJob = () => null;
