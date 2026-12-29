// Stands in for lib/db/pg. `use` sets what opening the database does: give it a real one, none, or fail.
import type { Pg } from "../../../../../lib/db/pg";

let open: () => Promise<Pg | null> = async () => null;
export const use = (next: () => Promise<Pg | null>) => void (open = next);

export const pg = () => open();
export const dbReady = async () => (await open()) !== null;
