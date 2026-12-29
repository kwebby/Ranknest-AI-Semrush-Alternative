// Stands in for lib/db/pg: no database, so the sign-in and site list use files in the scratch folder.
export const pg = async () => null;
export const dbReady = async () => true;
/** For the routes that check for a database themselves before they ask a (fake) store (run.mjs). */
export const opened = async () => ({});
