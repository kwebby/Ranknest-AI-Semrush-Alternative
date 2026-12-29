// Stands in for lib/db/pg: no database, so the sign-in and site list use files in the scratch folder.
export const pg = async () => null;
export const dbReady = async () => false;
