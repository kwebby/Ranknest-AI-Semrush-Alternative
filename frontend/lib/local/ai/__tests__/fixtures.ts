// Answers shaped as DataForSEO documents them (the same shapes as the samples in
// lib/geo/visibility/__tests__/fixtures and lib/serp/__tests__/fixtures), with local content: what a
// "best dentist in austin" answer looks like on each engine. Made up: no real business or person.

export const BUSINESS = {
  id: "biz-1", property: "sc-domain:example.com", cid: "111", placeId: null, name: "Bright Smile Dental", category: "Dentist", categories: ["Dentist", "Cosmetic dentist"], address: "1200 S Lamar Blvd, Austin, TX 78704",
  city: "Austin", region: "Texas", countryCode: "US", lat: 30.2531, lng: -97.7643, rating: 4.8, reviews: 312, phone: null, url: "https://brightsmiledental.example/", domain: "brightsmiledental.example",
  claimed: true, photos: 40, priceLevel: null, openNow: null, locationName: "United States", keywords: ["dentist", "emergency dentist"], watched: [], prompts: [], createdAt: "", updatedAt: "",
};

export const KNOWN = [
  { key: "c:222", name: "Lone Star Smiles", domain: "lonestarsmiles.example", cid: "222" },
  { key: "c:333", name: "Capitol Family Dentistry", domain: "capitolfamilydentistry.example", cid: "333" },
];

/** ai_optimization/chat_gpt/llm_scraper task_get/advanced result, with a chat_gpt_local_businesses item. */
export function chatGptResult(keyword: string, order: string[] = ["Lone Star Smiles", "Bright Smile Dental", "Zilker Dental Studio"]) {
  const domains: Record<string, string | null> = { "Lone Star Smiles": "www.lonestarsmiles.example", "Bright Smile Dental": "www.brightsmiledental.example", "Zilker Dental Studio": null };
  const cards = order.map((title) => ({
    type: "chat_gpt_local_businesses_element", title, description: "Well reviewed, takes new patients.", address: "Austin, TX", phone: null, reviews_count: 120,
    url: domains[title] ? `http://${domains[title]}?utm_source=chatgpt.com` : null, domain: domains[title], rating: { rating_type: "Max5", value: 4.7, votes_count: 120, rating_max: 5 },
  }));
  const cardsMd = order.map((t) => (domains[t] ? `**[${t}](http://${domains[t]}?utm_source=chatgpt.com)**  \n_Austin, TX_` : `**${t}**  \n_Austin, TX_`)).join("\n\n");
  const intro = `Here are some well-reviewed dentists in Austin ([1](https://www.yelp.com/search?find_desc=dentist&utm_source=chatgpt.com)):`;
  return {
    keyword, location_code: 2840, language_code: "en", model: "gpt-5", check_url: "https://chatgpt.com/", datetime: "2026-12-05 10:00:00 +00:00",
    markdown: `${intro}\n\n${cardsMd}\n\nTip: check which insurance plans each office takes.`,
    search_results: [{ type: "chat_gpt_search_result", url: "https://www.yelp.com/search?find_desc=dentist", domain: "www.yelp.com", title: "Top 10 Best Dentists in Austin" }],
    sources: [
      { type: "chat_gpt_source", title: "Top 10 Best Dentists", domain: "www.yelp.com", url: "https://www.yelp.com/search?find_desc=dentist&utm_source=chatgpt.com", snippet: null, thumbnail: null, source_name: "Yelp", publication_date: null, markdown: null },
      { type: "chat_gpt_source", title: "Bright Smile Dental", domain: "brightsmiledental.example", url: "https://brightsmiledental.example/?utm_source=chatgpt.com", snippet: null, thumbnail: null, source_name: null, publication_date: null, markdown: null },
    ],
    fan_out_queries: ["best dentist austin reviews"],
    brand_entities: [{ type: "chat_gpt_brand_entity", title: "Lone Star Smiles", category: "Dentist", markdown: null, urls: null }],
    item_types: ["chat_gpt_text", "chat_gpt_local_businesses"],
    items_count: 2,
    items: [
      { type: "chat_gpt_text", rank_group: 1, rank_absolute: 1, markdown: intro, sources: [] },
      { type: "chat_gpt_local_businesses", rank_group: 1, rank_absolute: 2, markdown: cardsMd, items: cards },
    ],
  };
}

/** ai_optimization/gemini/llm_scraper result: a numbered list in Markdown, citations as links named by their site. */
export function geminiResult(keyword: string) {
  const markdown = [
    "Austin has many well-reviewed dentists. Here are a few options:",
    "",
    "### Top picks",
    "1. **Capitol Family Dentistry** – a general practice downtown.[capitolfamilydentistry.example](https://capitolfamilydentistry.example/about)",
    "2. **Zilker Dental Studio** – known for cosmetic work.",
    "3. **Bright Smile Dental** – same-day emergency visits.[healthgrades.com](https://www.healthgrades.com/dentist/austin)",
    "",
    "**Things to consider**",
    "- Check your insurance first.",
  ].join("\n");
  return {
    keyword, location_code: 2840, language_code: "en", model: "gemini-2.5-flash", datetime: "2026-12-05 10:00:00 +00:00", markdown,
    sources: [
      { type: "gemini_source", title: "About us", domain: "capitolfamilydentistry.example", url: "https://capitolfamilydentistry.example/about", snippet: null },
      { type: "gemini_source", title: "Best dentists in Austin", domain: "www.healthgrades.com", url: "https://www.healthgrades.com/dentist/austin", snippet: null },
    ],
    se_results_count: 2, item_types: ["gemini_text"], items_count: 1,
    items: [{ type: "gemini_text", rank_group: 1, rank_absolute: 1, markdown, sources: [] }],
  };
}

/** serp/google/ai_mode result: one ai_overview item, references in order, a Google link among them. */
export function aiModeResult(keyword: string) {
  const markdown = "Popular choices include **Lone Star Smiles** in South Austin and **Capitol Family Dentistry** downtown.[[1]](https://www.yelp.com/biz/lone-star-smiles)";
  return {
    keyword, type: "ai_mode", se_domain: "google.com", location_code: 2840, language_code: "en", check_url: "https://www.google.com/search?q=x&udm=50", datetime: "2026-12-05 10:00:00 +00:00",
    item_types: ["ai_overview"], items_count: 1,
    items: [{
      type: "ai_overview", rank_group: 1, rank_absolute: 1, markdown,
      items: [{ type: "ai_overview_element", title: null, text: "Popular choices include Lone Star Smiles and Capitol Family Dentistry.", markdown, references: [], links: null, images: null }],
      references: [
        { type: "ai_overview_reference", source: "Yelp", domain: "www.yelp.com", url: "https://www.yelp.com/biz/lone-star-smiles", title: "Lone Star Smiles", text: "" },
        { type: "ai_overview_reference", source: "Google", domain: "www.google.com", url: "https://www.google.com/maps/place/x", title: "Maps", text: "" },
      ],
    }],
  };
}

/** ai_optimization/perplexity/llm_responses/live result: one message, its sources as annotations. */
export function perplexityResult() {
  return {
    model_name: "sonar", input_tokens: 40, output_tokens: 120, reasoning_tokens: 0, web_search: true, money_spent: 0.0052, datetime: "2026-12-05 10:00:00 +00:00",
    items: [{
      type: "message",
      sections: [{
        type: "text",
        text: "For Austin, **Bright Smile Dental** is often recommended[1], followed by Lone Star Smiles[2].",
        annotations: [{ title: "Bright Smile Dental", url: "https://brightsmiledental.example/emergency" }, { title: "Yelp", url: "https://www.yelp.com/search?find_desc=dentist" }],
      }],
    }],
    fan_out_queries: null,
  };
}
