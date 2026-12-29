/**
 * How RanknestAI names itself to every website it reads: audits, the Knowledge Base, feeds, sitemaps, icons and pictures. One
 * name, so a site owner can find it in a log, allow it or name it in robots.txt (`User-agent: RanknestAI-SelfHosted`). A copy
 * that somebody runs is nobody's robot but theirs, so the name says so, and links to a page that explains it. The optional crawler says
 * the same, and its name is only in crawler/robots.py. What a robots.txt says to that name is lib/http/robots.ts. Safe in the
 * browser: the audit form shows it.
 */
export const OUR_BOT = "RanknestAI-SelfHosted";
/** Whoever names one of these in a robots.txt means this copy too. The first that a file has rules for holds. */
export const OUR_NAMES: readonly string[] = [OUR_BOT, "RanknestAIBot"];
/** This project's page, with its source code. */
export const OUR_PAGE = "https://github.com/kwebby/Ranknest-AI-Semrush-Alternative";
/** Where a site owner reads who is asking. Not OUR_PAGE: many sites turn away every robot with "semrush" in its name. */
export const ABOUT_ROBOT = "https://ranknestai.com/crawler";
export const OUR_AGENT = `Mozilla/5.0 (compatible; ${OUR_BOT}/1.0; +${ABOUT_ROBOT})`;

/** How a site that names us in its robots.txt is told to the user, everywhere: the start of a sentence. */
export const keptOutBy = (site: string): string => `The robots.txt of ${site} keeps this app out by name (${OUR_NAMES.join(" or ")})`;

/** Audit settings saved before the app had this name still carry the old one. */
export const isOldAgent = (agent: string): boolean => /^RanknestAI \(self-hosted\)$/.test(agent);
