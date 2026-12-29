// The ways a request can fail, and whether trying again could work.
export const SAID = "The route's own words about this site.";
export const FAILURES: Record<string, { answer: () => Response; again: boolean; says?: string }> = {
  "400 no_property": { answer: () => Response.json({ error: "no_property", message: SAID }, { status: 400 }), again: false, says: SAID },
  "404 unknown_property": { answer: () => Response.json({ error: "unknown_property", message: SAID }, { status: 404 }), again: false, says: SAID },
  "503 sites_unavailable": { answer: () => Response.json({ error: "sites_unavailable", message: SAID }, { status: 503 }), again: true, says: SAID },
  "no connection": {
    answer: () => {
      throw new TypeError("Failed to fetch");
    },
    again: true,
    says: "The app didn't answer.",
  },
  "a reply that isn't JSON": { answer: () => new Response("<h1>Internal Server Error</h1>"), again: true },
};
