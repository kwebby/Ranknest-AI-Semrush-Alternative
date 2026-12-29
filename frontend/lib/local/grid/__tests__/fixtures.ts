// Made-up DataForSEO answers in the real API's shapes (docs.dataforseo.com: serp/google/maps,
// business_listings/search, my_business_info). Nothing here is sent anywhere.

export const CENTER = { lat: 30.2672, lng: -97.7431 };
export const YOU = "11111111111111111111";

const places = [
  { cid: YOU, title: "Bright Smile Dental", lat: 30.2672, lng: -97.7431, strength: 1.2, domain: "brightsmile.example" },
  { cid: "22222222222222222222", title: "Lakeside Family Dentistry", lat: 30.2902, lng: -97.7431, strength: 1.4, domain: "lakeside.example" },
  { cid: "33333333333333333333", title: "Congress Ave Dental", lat: 30.2672, lng: -97.7131, strength: 1.0, domain: null },
  { cid: "44444444444444444444", title: "South Lamar Smiles", lat: 30.2402, lng: -97.7631, strength: 0.9, domain: "southlamar.example" },
  { cid: "55555555555555555555", title: "Downtown Dental Studio", lat: 30.2702, lng: -97.7461, strength: 0.6, domain: "dds.example" },
  ...Array.from({ length: 22 }, (_, i) => ({
    cid: String(60000000000000000000n + BigInt(i)),
    title: `Austin Dental ${i + 1}`,
    lat: CENTER.lat + Math.sin(i) * 0.05,
    lng: CENTER.lng + Math.cos(i) * 0.05,
    strength: 0.4 + (i % 5) * 0.1,
    domain: null,
  })),
];

const item = (p: (typeof places)[number], rank: number) => ({
  type: "maps_search",
  rank_group: rank,
  rank_absolute: rank + 1,
  domain: p.domain,
  title: p.title,
  url: p.domain ? `https://${p.domain}/` : null,
  rating: { rating_type: "Max5", value: 4.1 + (rank % 9) / 10, votes_count: 40 + rank * 7, rating_max: 5 },
  rating_distribution: null,
  snippet: "Dentist",
  address: `${100 + rank} Example St, Austin, TX`,
  address_info: { borough: null, address: `${100 + rank} Example St`, city: "Austin", zip: "78701", region: "TX", country_code: "US" },
  place_id: `ChIJ${p.cid.slice(0, 8)}`,
  phone: "+1 512-555-0100",
  main_image: null,
  total_photos: 12 + rank,
  category: "Dentist",
  additional_categories: ["Cosmetic dentist"],
  category_ids: ["dentist"],
  work_hours: { timetable: null, current_status: rank % 2 ? "open" : "close" },
  feature_id: "0x0:0x0",
  cid: p.cid,
  latitude: p.lat,
  longitude: p.lng,
  is_claimed: rank % 3 !== 0,
  local_justifications: null,
  is_directory_item: false,
  price_level: null,
  hotel_rating: null,
});

/** The Maps answer (`result`) seen from a point: nearer and stronger places rank higher; a paid ad first. */
export function mapsResult(lat: number, lng: number) {
  const ranked = [...places]
    .map((p) => ({ p, score: Math.hypot(p.lat - lat, (p.lng - lng) * 0.86) / p.strength }))
    .sort((a, b) => a.score - b.score)
    .map((x) => x.p);
  const ad = { type: "maps_paid_item", rank_group: 1, rank_absolute: 1, title: "Sponsored Dental", cid: "99999999999999999999", latitude: lat, longitude: lng };
  return [
    {
      keyword: "dentist",
      type: "maps",
      se_domain: "google.com",
      location_code: null,
      language_code: "en",
      check_url: "https://google.com/maps/search/dentist/",
      datetime: "2026-12-05 10:00:00 +00:00",
      item_types: ["maps_paid_item", "maps_search"],
      items_count: 26,
      items: [ad, ...ranked.slice(0, 25).map((p, i) => item(p, i + 1))],
    },
  ];
}

export function listingsResult() {
  return [
    {
      total_count: 241,
      count: 3,
      offset: 0,
      offset_token: "x",
      items: [
        { type: "business_listing", title: "Lakeside Family Dentistry", cid: "22222222222222222222", category: "Dentist", latitude: 30.2902, longitude: -97.7431, rating: { value: 4.7, votes_count: 210 }, is_claimed: true, address: "1 Lake St", domain: "lakeside.example", url: "https://lakeside.example" },
        { type: "business_listing", title: "Bright Smile Dental", cid: YOU, category: "Dentist", latitude: 30.2672, longitude: -97.7431 },
        { type: "business_listing", title: "Riverside Orthodontics", cid: "77777777777777777777", category: "Orthodontist", latitude: 30.25, longitude: -97.72, rating: null, is_claimed: false },
        { type: "business_listing", title: "No id here", latitude: 30.25, longitude: -97.72 },
      ],
    },
  ];
}

export function businessInfoResult() {
  return [
    {
      keyword: "cid:22222222222222222222",
      items_count: 1,
      items: [
        {
          type: "google_business_info",
          title: "Lakeside Family Dentistry",
          description: "Family dentistry by the lake.",
          category: "Dentist",
          additional_categories: ["Pediatric dentist"],
          cid: "22222222222222222222",
          latitude: 30.2902,
          longitude: -97.7431,
          is_claimed: true,
          total_photos: 88,
          rating: { rating_type: "Max5", value: 4.7, votes_count: 210, rating_max: 5 },
          rating_distribution: { "1": 4, "2": 3, "3": 8, "4": 40, "5": 155 },
          place_topics: { cleaning: 31, "friendly staff": 54, parking: 0 },
          attributes: {
            available_attributes: { accessibility: ["has_wheelchair_accessible_entrance"], payments: ["pay_credit_card"] },
            unavailable_attributes: { amenities: ["has_wi_fi"] },
          },
          work_time: {
            work_hours: {
              timetable: {
                monday: [{ open: { hour: 8, minute: 0 }, close: { hour: 17, minute: 30 } }],
                sunday: null,
              },
              current_status: "open",
            },
          },
          popular_times: { popular_times_by_day: { monday: [{ time: { hour: 9, minute: 0 }, popular_index: 42 }, { time: { hour: 10, minute: 0 }, popular_index: 140 }] } },
          people_also_search: [{ cid: "33333333333333333333", title: "Congress Ave Dental", rating: { value: 4.5, votes_count: 99 } }, { title: "" }],
          last_updated_time: "2026-11-30 08:15:00 +00:00",
        },
      ],
    },
  ];
}
