import type { XDataProvider } from "../data-provider";

/**
 * Every X data provider this copy has, by its id. Each is on once its keys are set. When several are,
 * RANKNEST_X_PROVIDER picks one. Without it, the first here is used. README.md, next to this file, says how to add
 * another:
 *
 *   example: () => import("./example").then((m) => m.example),
 */
export const X_PROVIDERS: Record<string, () => Promise<XDataProvider>> = {
  "x-api": () => import("./x-api").then((m) => m.xApi),
};
