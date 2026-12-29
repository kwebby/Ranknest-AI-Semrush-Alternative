/**
 * The made-up Local world: real cities and neighbourhoods, and made-up businesses in them in many categories, with
 * everything Google Maps shows about each. The local DataForSEO endpoints (./local.ts), the local AI answers
 * (./local-ai.ts) and the local Labs keywords (./local-labs.ts) all read it, so they agree.
 *
 * - The same city and category always give the same businesses, cids, place ids, ratings and review histories.
 * - Any name searched with a town makes a business of that name there (`findBusinesses`). It's kept in the data folder
 *   (sample-local-world.json), so later searches, grids and lookups by cid find it too. A town the world doesn't have
 *   is added the same way, near its country's main city.
 * - Only made-up businesses and people. Phone numbers are in the ranges set aside for fiction (555-0100 to 555-0199 in
 *   North America, Ofcom's drama numbers in the UK, ACMA's in Australia). Streets are made up too, and websites end
 *   in .example. Only the businesses in PINS are written out by hand.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { sampleNow, seeded } from "../../world";
import { today, wave } from "./drift";

/* ───────────────────────────── places ───────────────────────────── */

type Zone = "us-eastern" | "us-central" | "us-mountain" | "us-arizona" | "us-pacific" | "uk" | "au-east" | "au-brisbane" | "au-adelaide" | "au-perth";
export type Country = "United States" | "United Kingdom" | "Canada" | "Australia";
export const COUNTRY_CODES: Record<Country, { iso: string; code: number }> = {
  "United States": { iso: "US", code: 2840 }, "United Kingdom": { iso: "GB", code: 2826 }, Canada: { iso: "CA", code: 2124 }, Australia: { iso: "AU", code: 2036 },
};
/** Where a search with only a country looks. */
const MAIN_CITY: Record<Country, string> = { "United States": "austin", "United Kingdom": "london", Canada: "toronto", Australia: "sydney" };

export interface Area { name: string; lat: number; lng: number; zip: string }
export interface City {
  id: string; index: number; name: string; region: string; regionCode: string; country: Country; lat: number; lng: number;
  zone: Zone; tag: string; phones: string[]; areas: Area[]; streets: string[]; flavour: string[];
  /** 1 for a big city; suburbs have fewer businesses. */
  size: number; suburb: boolean; locationCode: number | null; madeUp: boolean;
}

type AreaRow = [name: string, lat: number, lng: number, zip: string];
interface CityRow { id: string; name: string; region: string; regionCode: string; country: Country; lat: number; lng: number; zone: Zone; tag: string; phones: string[]; code?: number; areas?: AreaRow[]; flavour?: string[]; zip?: string; suburb?: boolean }

/** Never reorder: a business's cid holds its city's place in this list. Add new cities at the end. */
const CITY_ROWS: CityRow[] = [
  {
    id: "austin", name: "Austin", region: "Texas", regionCode: "TX", country: "United States", lat: 30.2672, lng: -97.7431, zone: "us-central", tag: "atx", phones: ["512", "737"], code: 1026201,
    areas: [["Downtown", 30.268, -97.743, "78701"], ["Hyde Park", 30.307, -97.729, "78751"], ["North Loop", 30.319, -97.723, "78751"], ["South Congress", 30.248, -97.75, "78704"], ["Bouldin Creek", 30.254, -97.759, "78704"], ["Zilker", 30.262, -97.772, "78704"], ["Barton Hills", 30.251, -97.785, "78704"], ["Travis Heights", 30.245, -97.74, "78704"], ["East Cesar Chavez", 30.258, -97.725, "78702"], ["Mueller", 30.299, -97.704, "78723"], ["Cherrywood", 30.287, -97.714, "78722"], ["Clarksville", 30.282, -97.76, "78703"], ["Tarrytown", 30.295, -97.77, "78703"], ["Rosedale", 30.32, -97.748, "78756"], ["Allandale", 30.342, -97.747, "78757"], ["Crestview", 30.344, -97.73, "78757"], ["Windsor Park", 30.313, -97.695, "78723"], ["Riverside", 30.24, -97.72, "78741"], ["St. Johns", 30.335, -97.7, "78752"], ["Montopolis", 30.232, -97.7, "78741"], ["Galindo", 30.235, -97.77, "78704"], ["West Campus", 30.288, -97.747, "78705"]],
    flavour: ["Lone Star", "Bluebonnet", "Capital City", "Live Oak", "Pecan Street", "Barton Creek", "Hill Country", "Moontower", "Cypress", "Redbud", "Mesquite", "Colorado River"],
  },
  {
    id: "london", name: "London", region: "England", regionCode: "England", country: "United Kingdom", lat: 51.5074, lng: -0.1278, zone: "uk", tag: "ldn", phones: ["20 7946 0"], code: 1006886,
    areas: [["Soho", 51.5136, -0.1365, "W1D"], ["Covent Garden", 51.5117, -0.124, "WC2E"], ["Camden Town", 51.539, -0.1426, "NW1"], ["Islington", 51.5362, -0.103, "N1"], ["Shoreditch", 51.5265, -0.078, "EC2A"], ["Clerkenwell", 51.5246, -0.106, "EC1R"], ["Marylebone", 51.52, -0.155, "W1U"], ["Fitzrovia", 51.519, -0.138, "W1T"], ["Bloomsbury", 51.522, -0.125, "WC1B"], ["South Bank", 51.505, -0.115, "SE1"], ["Bermondsey", 51.498, -0.064, "SE1"], ["Kennington", 51.488, -0.111, "SE11"], ["Pimlico", 51.489, -0.138, "SW1V"], ["Chelsea", 51.4875, -0.1687, "SW3"], ["Kensington", 51.5, -0.192, "W8"], ["Notting Hill", 51.509, -0.196, "W11"], ["Paddington", 51.516, -0.175, "W2"], ["Kentish Town", 51.55, -0.14, "NW5"], ["Hackney", 51.545, -0.055, "E8"], ["Whitechapel", 51.515, -0.065, "E1"], ["Brixton", 51.4613, -0.1156, "SW9"], ["Clapham", 51.462, -0.138, "SW4"], ["Battersea", 51.474, -0.155, "SW11"]],
    flavour: ["Thames", "Kingsway", "Albion", "Regent", "Lamplight", "Hawthorn", "Bramble", "Primrose", "Greenleaf", "Old Mill", "Rosemary", "Foundry"],
  },
  {
    id: "sydney", name: "Sydney", region: "New South Wales", regionCode: "NSW", country: "Australia", lat: -33.8688, lng: 151.2093, zone: "au-east", tag: "syd", phones: ["2 5550 "], code: 1000286,
    areas: [["Sydney CBD", -33.8688, 151.2093, "2000"], ["Surry Hills", -33.8861, 151.2111, "2010"], ["Darlinghurst", -33.879, 151.219, "2010"], ["Paddington", -33.884, 151.23, "2021"], ["Newtown", -33.897, 151.179, "2042"], ["Glebe", -33.88, 151.185, "2037"], ["Pyrmont", -33.87, 151.194, "2009"], ["Redfern", -33.893, 151.204, "2016"], ["Potts Point", -33.87, 151.225, "2011"], ["Bondi Junction", -33.893, 151.25, "2022"], ["Balmain", -33.858, 151.179, "2041"], ["Leichhardt", -33.883, 151.157, "2040"], ["North Sydney", -33.839, 151.207, "2060"], ["Neutral Bay", -33.833, 151.219, "2089"], ["Erskineville", -33.902, 151.186, "2043"], ["Alexandria", -33.905, 151.195, "2015"], ["Randwick", -33.913, 151.241, "2031"], ["Rozelle", -33.862, 151.171, "2039"]],
    flavour: ["Harbour", "Jacaranda", "Southern Cross", "Wattle", "Waratah", "Opal", "Coastal", "Bluegum", "Saltwater", "Sandstone", "Banksia", "Lorikeet"],
  },
  {
    id: "toronto", name: "Toronto", region: "Ontario", regionCode: "ON", country: "Canada", lat: 43.6532, lng: -79.3832, zone: "us-eastern", tag: "to", phones: ["416", "647"], code: 1002451,
    areas: [["Downtown", 43.651, -79.383, "M5H"], ["Kensington Market", 43.6545, -79.4005, "M5T"], ["The Annex", 43.67, -79.407, "M5R"], ["Yorkville", 43.671, -79.394, "M5R"], ["Leslieville", 43.662, -79.329, "M4M"], ["Riverdale", 43.668, -79.352, "M4K"], ["The Danforth", 43.678, -79.349, "M4K"], ["Liberty Village", 43.638, -79.42, "M6K"], ["Queen West", 43.647, -79.41, "M6J"], ["Little Italy", 43.655, -79.417, "M6G"], ["Cabbagetown", 43.667, -79.366, "M4X"], ["Distillery District", 43.6503, -79.3596, "M5A"], ["St. Lawrence", 43.649, -79.371, "M5E"], ["Roncesvalles", 43.647, -79.449, "M6R"], ["High Park", 43.646, -79.464, "M6P"], ["Yonge and Eglinton", 43.706, -79.398, "M4P"], ["Leaside", 43.704, -79.366, "M4G"]],
    flavour: ["Lakeshore", "Don Valley", "Beaches", "Trillium", "Northern Lights", "Harbourfront", "Ravine", "Bluewater", "Red Oak", "Sugar Maple"],
  },
  {
    id: "denver", name: "Denver", region: "Colorado", regionCode: "CO", country: "United States", lat: 39.7392, lng: -104.9903, zone: "us-mountain", tag: "den", phones: ["303", "720"], code: 1014221,
    areas: [["LoDo", 39.753, -105.0, "80202"], ["RiNo", 39.77, -104.981, "80205"], ["Capitol Hill", 39.733, -104.979, "80203"], ["Highlands", 39.762, -105.011, "80211"], ["Cherry Creek", 39.717, -104.953, "80206"], ["Baker", 39.716, -104.992, "80223"], ["Washington Park", 39.7, -104.97, "80209"], ["Five Points", 39.755, -104.978, "80205"], ["City Park", 39.747, -104.95, "80206"], ["Sloan's Lake", 39.75, -105.045, "80212"], ["Platt Park", 39.685, -104.98, "80210"], ["Congress Park", 39.733, -104.945, "80206"]],
    flavour: ["Mile High", "Front Range", "Columbine", "Rocky Mountain", "Larkspur", "Blue Spruce", "Prairie", "Platte River", "Red Rocks", "Foothills"],
  },
  {
    id: "manchester", name: "Manchester", region: "England", regionCode: "England", country: "United Kingdom", lat: 53.4808, lng: -2.2426, zone: "uk", tag: "mcr", phones: ["161 496 0"], code: 1006912,
    areas: [["City Centre", 53.4808, -2.2426, "M2"], ["Northern Quarter", 53.484, -2.235, "M4"], ["Ancoats", 53.485, -2.225, "M4"], ["Spinningfields", 53.48, -2.252, "M3"], ["Castlefield", 53.474, -2.256, "M3"], ["Chorlton", 53.442, -2.277, "M21"], ["Didsbury", 53.417, -2.231, "M20"], ["Fallowfield", 53.443, -2.218, "M14"], ["Withington", 53.433, -2.229, "M20"], ["Levenshulme", 53.444, -2.192, "M19"], ["Salford Quays", 53.471, -2.296, "M50"], ["Hulme", 53.466, -2.25, "M15"], ["Rusholme", 53.456, -2.224, "M14"]],
    flavour: ["Northern", "Cottonmill", "Pennine", "Irwell", "Busy Bee", "Red Brick", "Canal Side", "Millstone", "Foundry", "Moorland"],
  },
  {
    id: "melbourne", name: "Melbourne", region: "Victoria", regionCode: "VIC", country: "Australia", lat: -37.8136, lng: 144.9631, zone: "au-east", tag: "mel", phones: ["3 7010 "], code: 1000567,
    areas: [["Melbourne CBD", -37.8136, 144.9631, "3000"], ["Fitzroy", -37.798, 144.978, "3065"], ["Collingwood", -37.802, 144.988, "3066"], ["Carlton", -37.8, 144.967, "3053"], ["Brunswick", -37.767, 144.96, "3056"], ["Richmond", -37.818, 145.0, "3121"], ["South Yarra", -37.838, 144.993, "3141"], ["St Kilda", -37.867, 144.98, "3182"], ["Prahran", -37.85, 144.993, "3181"], ["Northcote", -37.77, 145.0, "3070"], ["South Melbourne", -37.833, 144.96, "3205"], ["Docklands", -37.815, 144.945, "3008"], ["North Melbourne", -37.799, 144.946, "3051"], ["Abbotsford", -37.804, 144.999, "3067"]],
    flavour: ["Laneway", "Yarra", "Bluestone", "Wattle", "Tram Stop", "Bayside", "Ironbark", "Southern", "Grevillea", "Kookaburra"],
  },
  {
    id: "vancouver", name: "Vancouver", region: "British Columbia", regionCode: "BC", country: "Canada", lat: 49.2827, lng: -123.1207, zone: "us-pacific", tag: "yvr", phones: ["604", "778"], code: 1001970,
    areas: [["Downtown", 49.2827, -123.1207, "V6B"], ["Gastown", 49.284, -123.108, "V6B"], ["Yaletown", 49.275, -123.121, "V6Z"], ["West End", 49.285, -123.135, "V6E"], ["Kitsilano", 49.268, -123.168, "V6K"], ["Mount Pleasant", 49.263, -123.1, "V5T"], ["Commercial Drive", 49.27, -123.069, "V5L"], ["Fairview", 49.264, -123.13, "V5Z"], ["Main Street", 49.25, -123.101, "V5V"], ["Strathcona", 49.277, -123.09, "V6A"], ["Coal Harbour", 49.29, -123.125, "V6G"], ["Point Grey", 49.265, -123.2, "V6R"], ["Kerrisdale", 49.234, -123.155, "V6M"], ["Grandview", 49.273, -123.064, "V5N"]],
    flavour: ["Pacific", "Sea Wall", "Coastline", "Cedar Grove", "Mountainview", "Salt Spring", "Blue Heron", "Driftwood", "Tidewater", "Fir & Fern"],
  },
  // Cities with no neighbourhood list: theirs are made up around the centre.
  { id: "new-york", name: "New York", region: "New York", regionCode: "NY", country: "United States", lat: 40.7128, lng: -74.006, zone: "us-eastern", tag: "nyc", phones: ["212", "646"], zip: "100" },
  { id: "chicago", name: "Chicago", region: "Illinois", regionCode: "IL", country: "United States", lat: 41.8781, lng: -87.6298, zone: "us-central", tag: "chi", phones: ["312", "773"], zip: "606" },
  { id: "los-angeles", name: "Los Angeles", region: "California", regionCode: "CA", country: "United States", lat: 34.0522, lng: -118.2437, zone: "us-pacific", tag: "la", phones: ["213", "323"], zip: "900" },
  { id: "houston", name: "Houston", region: "Texas", regionCode: "TX", country: "United States", lat: 29.7604, lng: -95.3698, zone: "us-central", tag: "htx", phones: ["713", "832"], zip: "770" },
  { id: "dallas", name: "Dallas", region: "Texas", regionCode: "TX", country: "United States", lat: 32.7767, lng: -96.797, zone: "us-central", tag: "dfw", phones: ["214", "469"], zip: "752" },
  { id: "san-antonio", name: "San Antonio", region: "Texas", regionCode: "TX", country: "United States", lat: 29.4241, lng: -98.4936, zone: "us-central", tag: "satx", phones: ["210", "726"], zip: "782" },
  { id: "seattle", name: "Seattle", region: "Washington", regionCode: "WA", country: "United States", lat: 47.6062, lng: -122.3321, zone: "us-pacific", tag: "sea", phones: ["206"], zip: "981" },
  { id: "boston", name: "Boston", region: "Massachusetts", regionCode: "MA", country: "United States", lat: 42.3601, lng: -71.0589, zone: "us-eastern", tag: "bos", phones: ["617", "857"], zip: "021" },
  { id: "miami", name: "Miami", region: "Florida", regionCode: "FL", country: "United States", lat: 25.7617, lng: -80.1918, zone: "us-eastern", tag: "mia", phones: ["305", "786"], zip: "331" },
  { id: "atlanta", name: "Atlanta", region: "Georgia", regionCode: "GA", country: "United States", lat: 33.749, lng: -84.388, zone: "us-eastern", tag: "atl", phones: ["404", "470"], zip: "303" },
  { id: "portland", name: "Portland", region: "Oregon", regionCode: "OR", country: "United States", lat: 45.5152, lng: -122.6784, zone: "us-pacific", tag: "pdx", phones: ["503", "971"], zip: "972" },
  { id: "san-diego", name: "San Diego", region: "California", regionCode: "CA", country: "United States", lat: 32.7157, lng: -117.1611, zone: "us-pacific", tag: "sd", phones: ["619", "858"], zip: "921" },
  { id: "phoenix", name: "Phoenix", region: "Arizona", regionCode: "AZ", country: "United States", lat: 33.4484, lng: -112.074, zone: "us-arizona", tag: "phx", phones: ["602", "480"], zip: "850" },
  { id: "nashville", name: "Nashville", region: "Tennessee", regionCode: "TN", country: "United States", lat: 36.1627, lng: -86.7816, zone: "us-central", tag: "nash", phones: ["615", "629"], zip: "372" },
  { id: "round-rock", name: "Round Rock", region: "Texas", regionCode: "TX", country: "United States", lat: 30.5083, lng: -97.6789, zone: "us-central", tag: "rr", phones: ["512", "737"], zip: "786", suburb: true },
  { id: "cedar-park", name: "Cedar Park", region: "Texas", regionCode: "TX", country: "United States", lat: 30.5052, lng: -97.8203, zone: "us-central", tag: "cp", phones: ["512", "737"], zip: "786", suburb: true },
  { id: "pflugerville", name: "Pflugerville", region: "Texas", regionCode: "TX", country: "United States", lat: 30.4394, lng: -97.62, zone: "us-central", tag: "pf", phones: ["512", "737"], zip: "786", suburb: true },
  { id: "birmingham", name: "Birmingham", region: "England", regionCode: "England", country: "United Kingdom", lat: 52.4862, lng: -1.8904, zone: "uk", tag: "brum", phones: ["121 496 0"], zip: "B" },
  { id: "leeds", name: "Leeds", region: "England", regionCode: "England", country: "United Kingdom", lat: 53.8008, lng: -1.5491, zone: "uk", tag: "leeds", phones: ["113 496 0"], zip: "LS" },
  { id: "glasgow", name: "Glasgow", region: "Scotland", regionCode: "Scotland", country: "United Kingdom", lat: 55.8642, lng: -4.2518, zone: "uk", tag: "gla", phones: ["141 496 0"], zip: "G" },
  { id: "edinburgh", name: "Edinburgh", region: "Scotland", regionCode: "Scotland", country: "United Kingdom", lat: 55.9533, lng: -3.1883, zone: "uk", tag: "edi", phones: ["131 496 0"], zip: "EH" },
  { id: "bristol", name: "Bristol", region: "England", regionCode: "England", country: "United Kingdom", lat: 51.4545, lng: -2.5879, zone: "uk", tag: "bri", phones: ["117 496 0"], zip: "BS" },
  { id: "liverpool", name: "Liverpool", region: "England", regionCode: "England", country: "United Kingdom", lat: 53.4084, lng: -2.9916, zone: "uk", tag: "lpool", phones: ["151 496 0"], zip: "L" },
  { id: "brisbane", name: "Brisbane", region: "Queensland", regionCode: "QLD", country: "Australia", lat: -27.4698, lng: 153.0251, zone: "au-brisbane", tag: "bne", phones: ["7 5550 "], zip: "40" },
  { id: "perth", name: "Perth", region: "Western Australia", regionCode: "WA", country: "Australia", lat: -31.9505, lng: 115.8605, zone: "au-perth", tag: "per", phones: ["8 7010 "], zip: "60" },
  { id: "adelaide", name: "Adelaide", region: "South Australia", regionCode: "SA", country: "Australia", lat: -34.9285, lng: 138.6007, zone: "au-adelaide", tag: "adl", phones: ["8 7010 "], zip: "50" },
  { id: "montreal", name: "Montreal", region: "Quebec", regionCode: "QC", country: "Canada", lat: 45.5019, lng: -73.5674, zone: "us-eastern", tag: "mtl", phones: ["514", "438"], zip: "H2" },
  { id: "calgary", name: "Calgary", region: "Alberta", regionCode: "AB", country: "Canada", lat: 51.0447, lng: -114.0719, zone: "us-mountain", tag: "yyc", phones: ["403", "587"], zip: "T2" },
  { id: "ottawa", name: "Ottawa", region: "Ontario", regionCode: "ON", country: "Canada", lat: 45.4215, lng: -75.6972, zone: "us-eastern", tag: "ott", phones: ["613", "343"], zip: "K1" },
];

const GENERIC_AREAS = ["Downtown", "Midtown", "Old Town", "Riverside", "Northside", "Eastside", "West End", "Southgate", "University District", "Uptown", "Park District", "Market District", "Lakeside", "North End", "South End"];
/** Made-up streets, so no address here is somebody's. */
const STREET_NAMES = ["Marigold", "Foxglove", "Lanternwick", "Quillfeather", "Thistledown", "Copperkettle", "Windlemere", "Bramblewood", "Pebblebrook", "Larkhollow", "Hazelmoor", "Tumbledown", "Silverfern", "Kettlestone", "Moonpenny", "Applecross", "Rookwater", "Honeybell", "Starling Row", "Wrenfield"];
const STREET_ENDS: Record<Country, string[]> = { "United States": ["St", "Ave", "Rd", "Ln"], "United Kingdom": ["Street", "Road", "Lane"], Canada: ["St", "Ave", "Rd"], Australia: ["St", "Rd", "Pde"] };
const streetsIn = (country: Country): string[] => STREET_NAMES.map((name, i) => (name.endsWith("Row") ? name : `${name} ${STREET_ENDS[country][i % STREET_ENDS[country].length]}`));
const GENERIC_FLAVOUR = ["Northgate", "Riverbend", "Oakridge", "Stonebridge", "Parkview", "Lakeshore", "Hillcrest", "Brookside", "Fairview", "Westwood"];

const rad = Math.PI / 180;
/** Kilometres between two points. */
export function km(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** A point `dx` km east and `dy` km north of another. */
export const moved = (p: { lat: number; lng: number }, dx: number, dy: number) => ({ lat: p.lat + dy / 110.574, lng: p.lng + dx / (111.32 * Math.cos(p.lat * rad)) });
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

function cityOf(row: CityRow, index: number, madeUp = false): City {
  const areas: Area[] = row.areas
    ? row.areas.map(([name, lat, lng, zip]) => ({ name, lat, lng, zip }))
    : (row.suburb ? GENERIC_AREAS.slice(0, 5) : GENERIC_AREAS).map((name, i) => {
      // The first is the centre; the rest are spread around it.
      const angle = seeded(`area-angle|${row.id}|${name}`) * 2 * Math.PI, dist = i === 0 ? 0 : (row.suburb ? 1.2 : 1.8) + seeded(`area-dist|${row.id}|${name}`) * (row.suburb ? 2.6 : 5);
      const p = moved(row, Math.cos(angle) * dist, Math.sin(angle) * dist);
      return { name, lat: round(p.lat, 4), lng: round(p.lng, 4), zip: zipOf(row, i) };
    });
  return {
    id: row.id, index, name: row.name, region: row.region, regionCode: row.regionCode, country: row.country, lat: row.lat, lng: row.lng, zone: row.zone, tag: row.tag, phones: row.phones,
    areas, streets: streetsIn(row.country), flavour: row.flavour ?? GENERIC_FLAVOUR, size: row.suburb ? 0.35 : 1, suburb: !!row.suburb, locationCode: row.code ?? null, madeUp,
  };
}

function zipOf(row: CityRow, i: number): string {
  const base = row.zip ?? "";
  switch (row.country) {
    case "United States": return `${base.padEnd(3, "0")}${String(1 + ((i * 7) % 60)).padStart(2, "0")}`;
    case "United Kingdom": return `${base}${1 + (i % 18)}`;
    case "Canada": return `${base}${"ABCEGHJKLMNPRSTVX"[i % 17]}`;
    default: return `${base}${String(i * 3 % 100).padStart(2, "0")}`;
  }
}

const CITIES: City[] = CITY_ROWS.map((row, i) => cityOf(row, i));

/* ───────────────────────────── what's saved: made-up towns and businesses ───────────────────────────── */

interface Saved { towns: CityRow[]; places: { name: string; city: string; category: string; cuisine?: string }[] }
const file = (): string | null => (process.env.SEOFY_DATA_DIR ? path.join(process.env.SEOFY_DATA_DIR, "sample-local-world.json") : null);

function saved(): Saved {
  const g = globalThis as { __rnSampleLocal?: Saved };
  if (!g.__rnSampleLocal) {
    g.__rnSampleLocal = { towns: [], places: [] };
    const f = file();
    if (f) try { const s = JSON.parse(fs.readFileSync(f, "utf8")) as Saved; g.__rnSampleLocal = { towns: s.towns ?? [], places: s.places ?? [] }; } catch { /* nothing saved yet */ }
  }
  return g.__rnSampleLocal;
}

function save(): void {
  const f = file();
  if (!f) return;
  try { const temp = `${f}.tmp`; fs.writeFileSync(temp, JSON.stringify(saved())); fs.renameSync(temp, f); } catch { /* it's still in memory */ }
}

/** Made-up towns start at this index, so their cids never meet a listed city's. */
const TOWN_BASE = 200;
const towns = new Map<string, City>();
function madeUpTowns(): City[] {
  const list = saved().towns;
  for (let i = 0; i < list.length; i += 1) if (!towns.has(list[i].id)) towns.set(list[i].id, cityOf(list[i], TOWN_BASE + i, true));
  return [...towns.values()];
}

export const allCities = (): City[] => [...CITIES, ...madeUpTowns()];
export const cityById = (id: string): City | undefined => allCities().find((c) => c.id === id);
export const isCountry = (name: string): name is Country => name in COUNTRY_CODES;
export const mainCity = (country: Country): City => cityById(MAIN_CITY[country])!;
const squash = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** A city by its name, in a country when one is given. */
export function cityNamed(name: string, country?: Country): City | undefined {
  const want = squash(name);
  return allCities().find((c) => squash(c.name) === want && (!country || c.country === country));
}

const STATES: Record<string, string> = { alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT", delaware: "DE", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY", ontario: "ON", quebec: "QC", "british columbia": "BC", alberta: "AB", manitoba: "MB", saskatchewan: "SK", "nova scotia": "NS", "new brunswick": "NB", "new south wales": "NSW", victoria: "VIC", queensland: "QLD", "western australia": "WA", "south australia": "SA", tasmania: "TAS" };

/** A town the world doesn't have: made up near its country's main city, and kept. */
export function addTown(name: string, region: string, country: Country): City {
  const known = cityNamed(name, country);
  if (known) return known;
  const main = mainCity(country), angle = seeded(`town-angle|${squash(name)}`) * 2 * Math.PI, dist = 60 + seeded(`town-dist|${squash(name)}`) * 140;
  const p = moved(main, Math.cos(angle) * dist, Math.sin(angle) * dist), proper = name.trim().replace(/\s+/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const row: CityRow = {
    id: `town-${squash(name).replace(/ /g, "-")}-${COUNTRY_CODES[country].iso.toLowerCase()}`, name: proper, region: region || main.region, regionCode: region ? (country === "United Kingdom" ? region : STATES[region.toLowerCase()] ?? region.slice(0, 3).toUpperCase()) : main.regionCode,
    country, lat: round(p.lat, 4), lng: round(p.lng, 4), zone: main.zone, tag: squash(name).replace(/ /g, "").slice(0, 6), phones: main.phones, zip: country === "United States" ? "7" + String(Math.floor(seeded(`town-zip|${name}`) * 90 + 10)) : country === "United Kingdom" ? proper.slice(0, 2).toUpperCase().replace(/[^A-Z]/g, "X") : country === "Canada" ? "L4" : "2",
  };
  saved().towns.push(row);
  save();
  return madeUpTowns().find((c) => c.id === row.id)!;
}

/** The city nearest a point, within `within` km. */
export function nearestCity(p: { lat: number; lng: number }, within = 60): City | null {
  let best: City | null = null, bestKm = within;
  for (const c of allCities()) { const d = km(p, c); if (d < bestKm) { best = c; bestKm = d; } }
  return best;
}

/** The hours a city is ahead of UTC at a moment. Daylight saving follows each country's usual rule. */
export function offsetOf(zone: Zone, at: Date): number {
  const y = at.getUTCFullYear(), t = at.getTime(), H = 3_600_000;
  const sunday = (month: number, n: number): number => {
    if (n > 0) { const first = new Date(Date.UTC(y, month, 1)).getUTCDay(); return Date.UTC(y, month, 1 + ((7 - first) % 7) + (n - 1) * 7); }
    const last = new Date(Date.UTC(y, month + 1, 0)); return Date.UTC(y, month, last.getUTCDate() - last.getUTCDay());
  };
  const us = (std: number) => (t >= sunday(2, 2) + (2 - std) * H && t < sunday(10, 1) + (1 - std) * H ? std + 1 : std);
  switch (zone) {
    case "us-eastern": return us(-5);
    case "us-central": return us(-6);
    case "us-mountain": return us(-7);
    case "us-pacific": return us(-8);
    case "us-arizona": return -7;
    case "uk": return t >= sunday(2, -1) + H && t < sunday(9, -1) + H ? 1 : 0;
    case "au-east": return t >= sunday(3, 1) - 16 * H && t < sunday(9, 1) - 16 * H ? 10 : 11;
    case "au-adelaide": return t >= sunday(3, 1) - 15.5 * H && t < sunday(9, 1) - 15.5 * H ? 9.5 : 10.5;
    case "au-brisbane": return 10;
    case "au-perth": return 8;
  }
}

/* ───────────────────────────── categories ───────────────────────────── */

export type HoursKind = "dentist" | "office" | "trade" | "coffee" | "bakery" | "restaurant" | "salon" | "gym" | "shop" | "auto" | "vet" | "carwash";
export interface Cuisine { id: string; name: string; terms: string[]; patterns: string[]; words?: string[] }
export interface Category {
  id: string; index: number; name: string; ukName?: string; plural: string; terms: string[]; extra: string[]; services: string[];
  nouns: string[]; patterns: string[]; words?: string[]; count: number; reviews: [median: number, max: number]; hours: HoursKind;
  price?: [inexpensive: number, moderate: number, expensive: number]; emergency?: number; open24?: number; kids?: string;
  topics: string[]; cuisines?: Cuisine[]; related?: Record<string, number>;
}

const CREATIVE = ["Fox & Fern", "Little Wren", "Paper Crane", "Kiln", "Copper Kettle", "Common Ground", "Two Birds", "Stone Fruit", "Blue Hour", "Low Tide", "North Star", "Ember", "Saltbox", "Wild Rye", "Orchard", "Lantern", "Bellwether", "Golden Hour", "Fieldnote", "Honeycomb", "Driftwood", "Juniper", "Marigold", "Wildflower", "Thistle", "Larkspur", "Magpie", "Sparrow", "Clover", "Bramblewood"];
const FOODWORDS = ["Olive", "Basil", "Saffron", "Juniper", "Cedar", "Ember", "Lucky", "Golden", "Little", "Copper", "Rosa", "Lemon", "Fig", "Marigold", "Blue Door", "Old Mill", "Wildflower", "Silver Fork", "Two Sisters", "Lotus", "Orchid", "Bamboo", "Sol", "Luna", "Fuego", "Maize", "Agave", "Kiku", "Hana", "Koi", "Banyan", "Mango", "Tamarind", "Pepper", "Clay Pot", "Brass Tap"];

/** Index order is part of each cid: add new categories at the end. */
const CATEGORY_ROWS: Omit<Category, "index">[] = [
  {
    id: "dentist", name: "Dentist", plural: "dentists", terms: ["dentist", "dentists", "dental", "dentistry", "orthodontist", "orthodontists", "teeth", "tooth", "invisalign", "dental implants", "teeth whitening", "root canal", "cosmetic dentist", "dental clinic", "dental office", "dental care"],
    extra: ["Cosmetic dentist", "Emergency dental service", "Pediatric dentist", "Orthodontist", "Teeth whitening service", "Dental clinic", "Dental implants periodontist"],
    services: ["teeth whitening", "dental implants", "invisalign", "root canal", "dental cleaning", "crowns", "veneers", "emergency dentist", "wisdom teeth removal", "dentures"],
    nouns: ["Dental", "Dentistry", "Dental Care", "Family Dentistry", "Dental Studio", "Dental Group", "Dental Arts", "Dental Center"],
    patterns: ["{area} {noun}", "{adj} {noun}", "{surname} {noun}", "{adj} Smile Dental", "{flavour} {noun}", "{surname} Orthodontics", "{area} Smiles"],
    count: 44, reviews: [170, 1500], hours: "dentist", emergency: 0.35, kids: "Pediatric dentist", topics: ["staff", "dentist", "hygienist", "wait", "price", "insurance", "clean", "parking", "booking", "pain", "service"],
  },
  {
    id: "plumber", name: "Plumber", plural: "plumbers", terms: ["plumber", "plumbers", "plumbing", "drain cleaning", "water heater", "leak", "sewer", "clogged drain", "pipe repair", "burst pipe"],
    extra: ["Drainage service", "Water heater installation service", "Septic system service", "Gas installation service", "Bathroom remodeler"],
    services: ["drain cleaning", "water heater repair", "leak detection", "sewer line repair", "toilet repair", "burst pipes", "gas line repair", "tankless water heater", "emergency plumbing"],
    nouns: ["Plumbing", "Plumbing & Drain", "Plumbing Co.", "Plumbers", "Pipe & Drain", "Plumbing Services"],
    patterns: ["{surname} {noun}", "{adj} {noun}", "{area} {noun}", "{first}'s Plumbing", "{surname} & Sons Plumbing", "{flavour} {noun}"],
    count: 26, reviews: [130, 1200], hours: "trade", emergency: 0.5, open24: 0.25, topics: ["tech", "arrival", "price", "clean", "communication", "fix", "service"],
  },
  {
    id: "electrician", name: "Electrician", plural: "electricians", terms: ["electrician", "electricians", "electrical", "electrical contractor", "ev charger", "panel upgrade", "rewiring"],
    extra: ["Electrical installation service", "Lighting contractor", "Electric vehicle charging station contractor", "Generator shop"],
    services: ["panel upgrades", "ev charger installation", "lighting installation", "rewiring", "outlet repair", "ceiling fan installation", "generator installation"],
    nouns: ["Electric", "Electrical", "Electrical Services", "Electricians", "Electric Co."], patterns: ["{surname} {noun}", "{adj} {noun}", "{area} {noun}", "{flavour} {noun}", "{first}'s Electric"],
    count: 18, reviews: [80, 700], hours: "trade", emergency: 0.4, open24: 0.15, topics: ["tech", "arrival", "price", "clean", "communication", "fix", "service"],
  },
  {
    id: "hvac", name: "HVAC contractor", plural: "HVAC companies", terms: ["hvac", "air conditioning", "ac repair", "a/c repair", "ac installation", "heating", "furnace", "heat pump", "boiler repair", "air conditioner"],
    extra: ["Air conditioning repair service", "Furnace repair service", "Heating contractor", "Air duct cleaning service"],
    services: ["ac repair", "furnace repair", "heat pump installation", "duct cleaning", "ac installation", "boiler repair", "maintenance plans"],
    nouns: ["Heating & Air", "Heating & Cooling", "Air Conditioning", "HVAC", "Climate Control", "Comfort Systems"], patterns: ["{surname} {noun}", "{adj} {noun}", "{area} {noun}", "{flavour} {noun}"],
    count: 18, reviews: [150, 1800], hours: "trade", emergency: 0.5, open24: 0.2, topics: ["tech", "arrival", "price", "communication", "fix", "service"],
  },
  {
    id: "locksmith", name: "Locksmith", plural: "locksmiths", terms: ["locksmith", "locksmiths", "locked out", "lockout", "rekey", "car key", "key cutting"],
    extra: ["Key duplication service", "Lock store", "Safe & vault shop"], services: ["lockout service", "lock rekeying", "car key replacement", "smart lock installation", "safe opening", "key cutting"],
    nouns: ["Lock & Key", "Locksmith", "Locksmiths", "Lock Co.", "Security & Locks"], patterns: ["{adj} {noun}", "{surname} {noun}", "{area} {noun}", "{flavour} {noun}"],
    count: 14, reviews: [110, 900], hours: "trade", emergency: 0.7, open24: 0.5, topics: ["tech", "arrival", "price", "communication", "fix"],
  },
  {
    id: "roofing", name: "Roofing contractor", plural: "roofers", terms: ["roofer", "roofers", "roofing", "roof repair", "roof replacement", "roof inspection", "gutters"],
    extra: ["Gutter cleaning service", "Siding contractor", "Skylight contractor"], services: ["roof repair", "roof replacement", "roof inspection", "gutter installation", "storm damage repair", "flat roof repair"],
    nouns: ["Roofing", "Roofing Co.", "Roofing & Exteriors", "Roofers"], patterns: ["{surname} {noun}", "{adj} {noun}", "{area} {noun}", "{flavour} {noun}"],
    count: 14, reviews: [100, 900], hours: "trade", topics: ["crew", "price", "clean", "communication", "fix", "service"],
  },
  {
    id: "cleaning", name: "House cleaning service", plural: "cleaning services", terms: ["cleaning service", "cleaning services", "house cleaning", "house cleaner", "house cleaners", "cleaners", "maid service", "maids", "deep cleaning", "carpet cleaning", "office cleaning", "end of tenancy cleaning"],
    extra: ["Janitorial service", "Carpet cleaning service", "Window cleaning service"], services: ["deep cleaning", "move out cleaning", "recurring cleaning", "carpet cleaning", "office cleaning", "window cleaning"],
    nouns: ["Cleaning Co.", "Cleaning Services", "Maids", "Home Cleaning", "Clean Team"], patterns: ["{adj} {noun}", "{area} {noun}", "{first}'s {noun}", "{flavour} {noun}"],
    count: 16, reviews: [140, 1400], hours: "trade", topics: ["crew", "price", "clean", "communication", "booking"],
  },
  {
    id: "coffee", name: "Coffee shop", plural: "coffee shops", terms: ["coffee", "coffee shop", "coffee shops", "cafe", "café", "cafes", "espresso", "latte", "cold brew", "coffee house", "coffee roasters", "place to work"],
    extra: ["Cafe", "Espresso bar", "Bakery", "Breakfast restaurant", "Coffee roasters", "Tea house"], services: ["cold brew", "oat milk latte", "pour over", "pastries", "breakfast", "matcha latte", "flat white", "wifi"],
    nouns: ["Coffee", "Coffee Co.", "Coffee House", "Coffee Roasters", "Café", "Espresso Bar"], patterns: ["{word} {noun}", "{adj} {noun}", "{area} {noun}", "The {word} Cup", "Café {word}", "{flavour} {noun}"], words: CREATIVE,
    count: 32, reviews: [420, 3200], hours: "coffee", price: [0.72, 0.28, 0], topics: ["barista", "coffee", "food", "wait", "price", "vibe", "wifi", "seating", "parking"],
    related: { bakery: 0.35 },
  },
  {
    id: "bakery", name: "Bakery", plural: "bakeries", terms: ["bakery", "bakeries", "bread", "pastries", "pastry", "croissant", "croissants", "sourdough", "cupcakes", "cake shop", "patisserie", "custom cakes", "kolaches", "donuts"],
    extra: ["Cake shop", "Pastry shop", "Dessert shop", "Cafe"], services: ["sourdough", "croissants", "custom cakes", "gluten free", "cupcakes", "birthday cakes"],
    nouns: ["Bakery", "Bakehouse", "Bread Co.", "Bakeshop", "Patisserie"], patterns: ["{word} {noun}", "{adj} {noun}", "{area} {noun}", "{first}'s Bakeshop", "{flavour} {noun}"], words: CREATIVE,
    count: 16, reviews: [380, 2600], hours: "bakery", price: [0.6, 0.4, 0], topics: ["staff", "food", "wait", "price", "vibe"], related: { coffee: 0.3 },
  },
  {
    id: "restaurant", name: "Restaurant", plural: "restaurants", terms: ["restaurant", "restaurants", "food", "dinner", "lunch", "places to eat", "date night", "eat", "eats", "dining"],
    extra: ["Bar", "Takeout restaurant", "Cocktail bar", "Wine bar", "Brunch restaurant", "Family restaurant"], services: ["outdoor seating", "takeout", "delivery", "reservations", "happy hour", "brunch", "vegetarian options", "private dining"],
    nouns: [], patterns: [], words: FOODWORDS,
    count: 40, reviews: [620, 5200], hours: "restaurant", price: [0.3, 0.55, 0.15], topics: ["server", "food", "wait", "price", "vibe", "parking", "service"],
    cuisines: [
      { id: "italian", name: "Italian restaurant", terms: ["italian", "pasta", "trattoria"], patterns: ["Trattoria {word}", "{surname}'s Kitchen", "Osteria {word}", "{word} Pasta Bar"], words: ["Olive", "Basilico", "Fico", "Rosa", "Limone", "Luna", "Nonna", "Vigna", "Forno", "Stella"] },
      { id: "mexican", name: "Mexican restaurant", terms: ["mexican", "tacos", "taco", "tex mex", "enchiladas", "taqueria"], patterns: ["Taqueria {word}", "{word} Cantina", "La Cocina de {first}", "{word} Tacos"], words: ["Agave", "Maize", "Fuego", "Sol", "Luna", "Nopal", "Paloma", "Cielo", "Elote", "Colibri"] },
      { id: "thai", name: "Thai restaurant", terms: ["thai", "pad thai"], patterns: ["{word} Thai Kitchen", "Baan {word}", "Thai {word}"], words: ["Lotus", "Orchid", "Bamboo", "Basil", "Mango", "Tamarind", "Lemongrass", "Jasmine"] },
      { id: "japanese", name: "Japanese restaurant", terms: ["japanese", "sushi", "ramen", "izakaya"], patterns: ["{word} Sushi", "Ramen {word}", "{word} Izakaya"], words: ["Kiku", "Hana", "Koi", "Momo", "Yuzu", "Kaze", "Umi", "Tsuki", "Kumo"] },
      { id: "pizza", name: "Pizza restaurant", terms: ["pizza", "pizzeria", "pizza place"], patterns: ["{word} Pizza Co.", "{area} Pizzeria", "{surname}'s Pizza"], words: ["Lucky", "Golden", "Ember", "Brass Tap", "Copper", "Luna", "Old Mill", "Wood Fire"] },
      { id: "american", name: "American restaurant", terms: ["american", "burger", "burgers", "diner"], patterns: ["The {word} Grill", "{word} Diner", "{area} Burger Co."], words: ["Copper", "Golden", "Lucky", "Brass Tap", "Silver Fork", "Blue Door", "Old Mill", "Union"] },
      { id: "indian", name: "Indian restaurant", terms: ["indian", "curry", "tandoori"], patterns: ["{word} Tandoor", "{word} Curry House", "Spice {word}"], words: ["Saffron", "Tamarind", "Banyan", "Mango", "Pepper", "Clay Pot", "Masala", "Cardamom"] },
      { id: "breakfast", name: "Breakfast restaurant", terms: ["breakfast", "brunch", "pancakes"], patterns: ["The {word} Brunch House", "{word} Pancake Co.", "{word} Breakfast Club"], words: ["Sunny", "Golden", "Lucky", "Marigold", "Wildflower", "Two Sisters", "Honeycomb", "Early Bird"] },
      { id: "vietnamese", name: "Vietnamese restaurant", terms: ["vietnamese", "pho", "banh mi"], patterns: ["Pho {word}", "{word} Banh Mi", "{word} Noodle Bar"], words: ["Lotus", "Bamboo", "Lemongrass", "Golden", "Jade", "Star Anise"] },
      { id: "mediterranean", name: "Mediterranean restaurant", terms: ["mediterranean", "greek", "falafel", "lebanese"], patterns: ["{word} Mezze", "Olive & {word}", "{word} Taverna"], words: ["Olive", "Fig", "Cedar", "Lemon", "Saffron", "Pomegranate", "Sumac"] },
      { id: "barbecue", name: "Barbecue restaurant", terms: ["bbq", "barbecue", "brisket", "smokehouse"], patterns: ["{surname}'s BBQ", "{word} Smokehouse", "{area} Barbecue"], words: ["Ember", "Pepper", "Post Oak", "Copper", "Lucky", "Old Mill", "Pit Stop"] },
      { id: "seafood", name: "Seafood restaurant", terms: ["seafood", "oysters", "fish and chips"], patterns: ["{word} Oyster Bar", "The {word} Fish House", "{word} Seafood"], words: ["Harbor", "Low Tide", "Saltbox", "Driftwood", "Blue Door", "Anchor", "Pearl"] },
      { id: "vegan", name: "Vegan restaurant", terms: ["vegan", "vegetarian", "plant based"], patterns: ["{word} Plant Kitchen", "Green {word}", "{word} Vegan Cafe"], words: ["Fig", "Juniper", "Wildflower", "Lotus", "Clover", "Sprout", "Fern"] },
    ],
  },
  {
    id: "hair-salon", name: "Hair salon", plural: "hair salons", terms: ["hair salon", "hair salons", "salon", "salons", "hairdresser", "hairdressers", "haircut", "balayage", "hair color", "hair colour", "highlights", "blowout", "hair stylist", "keratin"],
    extra: ["Beauty salon", "Hairdresser", "Hair extension technician", "Eyebrow bar"], services: ["balayage", "haircut", "hair color", "keratin treatment", "blowout", "highlights", "hair extensions", "curly haircut"],
    nouns: ["Hair Studio", "Salon", "Hair Co.", "Hair Lounge", "Hair Bar", "Hair Collective"], patterns: ["{adj} {noun}", "Salon {word}", "{area} {noun}", "The {word} Room", "{word} {noun}", "{flavour} {noun}"], words: CREATIVE,
    count: 30, reviews: [210, 1600], hours: "salon", price: [0.2, 0.6, 0.2], topics: ["stylist", "result", "wait", "price", "vibe", "booking", "parking"], related: { barber: 0.3 },
  },
  {
    id: "barber", name: "Barber shop", plural: "barber shops", terms: ["barber", "barbers", "barbershop", "barber shop", "fade", "skin fade", "beard trim", "mens haircut", "men's haircut", "hot towel shave"],
    extra: ["Hair salon", "Men's hair salon"], services: ["skin fade", "beard trim", "hot towel shave", "kids haircut", "buzz cut", "scissor cut"],
    nouns: ["Barber Co.", "Barbershop", "Barbers", "Barber Shop", "Grooming Co."], patterns: ["{adj} {noun}", "{first}'s Barbershop", "{area} {noun}", "The {word} Barber", "{flavour} {noun}"], words: CREATIVE,
    count: 16, reviews: [250, 1800], hours: "salon", price: [0.6, 0.4, 0], topics: ["barber", "result", "wait", "price", "vibe", "booking"], related: { "hair-salon": 0.3 },
  },
  {
    id: "nail-salon", name: "Nail salon", plural: "nail salons", terms: ["nail salon", "nail salons", "nails", "manicure", "pedicure", "gel nails", "acrylic nails", "nail bar", "nail art"],
    extra: ["Beauty salon", "Waxing hair removal service", "Day spa"], services: ["gel manicure", "pedicure", "acrylic nails", "dip powder", "nail art", "waxing"],
    nouns: ["Nails", "Nail Bar", "Nail Studio", "Nail Lounge", "Nail Spa"], patterns: ["{adj} {noun}", "{word} {noun}", "{area} {noun}", "{flavour} {noun}"], words: CREATIVE,
    count: 16, reviews: [190, 1300], hours: "salon", price: [0.5, 0.5, 0], topics: ["tech", "result", "wait", "price", "clean", "booking"],
  },
  {
    id: "gym", name: "Gym", plural: "gyms", terms: ["gym", "gyms", "fitness", "fitness center", "fitness centre", "workout", "personal trainer", "personal training", "boxing gym", "yoga", "yoga studio", "pilates", "strength training", "24 hour gym"],
    extra: ["Fitness center", "Personal trainer", "Yoga studio", "Boxing gym", "Pilates studio", "Health club"], services: ["personal training", "group classes", "day pass", "strength training", "spin classes", "yoga classes", "boxing classes", "sauna"],
    nouns: ["Fitness", "Strength Co.", "Athletic Club", "Gym", "Training Studio", "Fitness Club", "Performance"], patterns: ["{adj} {noun}", "{area} {noun}", "Iron {word} Gym", "{word} Boxing Club", "{word} Yoga & Fitness", "{surname} Strength", "{flavour} {noun}"], words: CREATIVE,
    count: 26, reviews: [250, 2200], hours: "gym", open24: 0.25, price: [0.3, 0.55, 0.15], topics: ["trainer", "staff", "equipment", "clean", "price", "vibe", "parking", "crowd"],
  },
  {
    id: "florist", name: "Florist", plural: "florists", terms: ["florist", "florists", "flowers", "flower shop", "flower delivery", "bouquet", "bouquets", "wedding flowers", "funeral flowers", "flower arrangements"],
    extra: ["Flower delivery", "Gift shop", "Flower designer", "Plant nursery"], services: ["same day flower delivery", "wedding flowers", "funeral flowers", "bouquets", "flower subscription", "event florals"],
    nouns: ["Florist", "Flowers", "Flower Co.", "Floral Studio", "Blooms", "Floral Design"], patterns: ["{adj} {noun}", "{word} {noun}", "{area} {noun}", "Petals & {word}", "The {word} Stem", "{first}'s Flowers"], words: CREATIVE,
    count: 16, reviews: [140, 1100], hours: "shop", price: [0.2, 0.65, 0.15], topics: ["staff", "flowers", "delivery", "price", "communication"],
  },
  {
    id: "lawyer", name: "Law firm", ukName: "Solicitor", plural: "lawyers", terms: ["lawyer", "lawyers", "attorney", "attorneys", "law firm", "law firms", "solicitor", "solicitors", "legal advice"],
    extra: ["Legal services", "Notary public", "Mediation service"], services: ["free consultation", "personal injury", "divorce", "estate planning", "criminal defense", "immigration", "employment law", "wills"],
    nouns: ["Law", "Law Firm", "Law Group", "Legal", "Law Office"], patterns: ["{surname} & {surname2} Law", "{surname} Law Firm", "{surname} Law Group", "{surname} Legal"],
    count: 28, reviews: [60, 900], hours: "office", topics: ["lawyer", "communication", "result", "price", "staff"],
    cuisines: [
      { id: "personal-injury", name: "Personal injury attorney", terms: ["personal injury", "car accident", "accident lawyer", "accident attorney", "injury lawyer", "injury attorney", "slip and fall"], patterns: ["{surname} Injury Lawyers", "{surname} & {surname2} Injury Law"] },
      { id: "family", name: "Family law attorney", terms: ["family law", "divorce", "custody", "child support", "family lawyer"], patterns: ["{area} Family Law", "{surname} Family Law"] },
      { id: "criminal", name: "Criminal justice attorney", terms: ["criminal defense", "criminal defence", "criminal lawyer", "criminal attorney", "dui", "dwi", "drink driving"], patterns: ["{surname} Defense", "{surname} & {surname2} Criminal Law"] },
      { id: "estate", name: "Estate planning attorney", terms: ["estate planning", "wills", "will", "probate", "trusts"], patterns: ["{surname} Estate Law", "{surname} Wills & Probate"] },
      { id: "immigration", name: "Immigration attorney", terms: ["immigration", "visa", "green card", "citizenship"], patterns: ["{surname} Immigration Law", "{surname} & {surname2} Immigration"] },
      { id: "employment", name: "Employment attorney", terms: ["employment lawyer", "employment attorney", "employment law", "wrongful termination", "unfair dismissal"], patterns: ["{surname} Employment Law", "{surname} Workplace Law"] },
    ],
  },
  {
    id: "real-estate", name: "Real estate agency", ukName: "Estate agent", plural: "real estate agents", terms: ["real estate", "real estate agent", "real estate agents", "realtor", "realtors", "estate agent", "estate agents", "real estate agency", "homes for sale", "property management", "letting agent", "letting agents"],
    extra: ["Real estate agent", "Property management company", "Real estate consultant"], services: ["home buying", "listing your home", "property management", "relocation", "first time buyers", "home valuation", "lettings"],
    nouns: ["Realty", "Real Estate Group", "Homes", "Properties", "Real Estate Co."], patterns: ["{surname} {noun}", "{adj} {noun}", "{area} {noun}", "{flavour} {noun}"],
    count: 18, reviews: [80, 700], hours: "office", topics: ["agent", "communication", "result", "price"],
  },
  {
    id: "auto-repair", name: "Auto repair shop", ukName: "Car repair and maintenance service", plural: "auto repair shops", terms: ["auto repair", "car repair", "mechanic", "mechanics", "auto shop", "garage", "brake repair", "oil change", "car service", "mot", "transmission repair", "check engine light", "auto mechanic"],
    extra: ["Brake shop", "Oil change service", "Tire shop", "Auto body shop", "Transmission shop", "Car inspection station"], services: ["oil change", "brake repair", "check engine light", "transmission repair", "tire rotation", "ac repair", "inspection", "diagnostics"],
    nouns: ["Auto Repair", "Auto Care", "Automotive", "Garage", "Motors", "Auto Service"], patterns: ["{surname} {noun}", "{area} {noun}", "{adj} {noun}", "{first}'s Garage", "{flavour} {noun}"],
    count: 24, reviews: [200, 1600], hours: "auto", topics: ["mechanic", "price", "honest", "wait", "communication", "fix"],
  },
  {
    id: "car-wash", name: "Car wash", plural: "car washes", terms: ["car wash", "car washes", "car detailing", "detailing", "hand car wash", "auto detailing"],
    extra: ["Car detailing service", "Car wash supply store"], services: ["full service wash", "detailing", "hand wash", "ceramic coating", "interior cleaning", "monthly wash club"],
    nouns: ["Car Wash", "Auto Spa", "Hand Car Wash", "Detailing"], patterns: ["{adj} {noun}", "{area} {noun}", "{flavour} {noun}", "{word} {noun}"], words: CREATIVE,
    count: 12, reviews: [300, 2600], hours: "carwash", price: [0.6, 0.4, 0], topics: ["staff", "result", "wait", "price"],
  },
  {
    id: "vet", name: "Veterinarian", plural: "vets", terms: ["vet", "vets", "veterinarian", "veterinarians", "veterinary", "animal hospital", "emergency vet", "pet hospital", "animal clinic", "cat vet", "vet clinic"],
    extra: ["Animal hospital", "Emergency veterinarian service", "Pet groomer", "Pet boarding service", "Cat hospital"], services: ["vaccinations", "spay and neuter", "pet dental cleaning", "wellness exams", "emergency vet", "microchipping", "senior pet care"],
    nouns: ["Animal Hospital", "Veterinary Clinic", "Pet Hospital", "Vets", "Veterinary Care", "Animal Clinic"], patterns: ["{area} {noun}", "{adj} {noun}", "{surname} {noun}", "{flavour} {noun}"],
    count: 16, reviews: [280, 2000], hours: "vet", emergency: 0.3, open24: 0.15, topics: ["vet", "staff", "wait", "price", "communication", "pet"],
  },
  {
    id: "pet-groomer", name: "Pet groomer", plural: "pet groomers", terms: ["pet groomer", "pet grooming", "dog groomer", "dog groomers", "dog grooming", "cat grooming", "groomer", "groomers", "mobile grooming"],
    extra: ["Pet supply store", "Dog day care center", "Pet boarding service", "Dog trainer"], services: ["dog grooming", "cat grooming", "nail trims", "de-shedding", "puppy grooming", "mobile grooming"],
    nouns: ["Pet Grooming", "Dog Spa", "Grooming Co.", "Pet Salon"], patterns: ["{adj} Paws Grooming", "{word} {noun}", "{area} {noun}", "{flavour} {noun}"], words: CREATIVE,
    count: 12, reviews: [160, 1100], hours: "shop", topics: ["groomer", "pet", "result", "price", "booking"], related: { vet: 0.2 },
  },
  {
    id: "chiropractor", name: "Chiropractor", plural: "chiropractors", terms: ["chiropractor", "chiropractors", "chiropractic", "spinal adjustment", "back pain", "neck pain", "sciatica"],
    extra: ["Massage therapist", "Physical therapist", "Sports medicine clinic", "Acupuncturist"], services: ["spinal adjustment", "back pain", "neck pain", "sports injury", "massage therapy", "sciatica", "posture correction"],
    nouns: ["Chiropractic", "Spine & Wellness", "Chiropractic Clinic", "Chiropractic & Wellness", "Spine Center"], patterns: ["{area} {noun}", "{adj} {noun}", "{surname} {noun}", "{flavour} {noun}"],
    count: 16, reviews: [170, 1200], hours: "office", topics: ["doctor", "staff", "wait", "price", "result", "booking"],
  },
  // Example Outdoors' store in Austin is one of these. Its website is example.com, the made-up site everything else describes.
  {
    id: "outdoor-store", name: "Outdoor sports store", plural: "outdoor stores", terms: ["outdoor store", "outdoor stores", "outdoor sports store", "camping store", "camping stores", "hiking store", "sporting goods store", "outdoor outfitter", "gear rental", "tent rental", "boot fitting"],
    extra: ["Camping store", "Sporting goods store"], services: ["gear rental", "tent rental", "boot fitting", "stove repair", "bike racks"],
    nouns: ["Camp & Trail", "Gear Room", "Trail Supply", "Trail Post", "Pack & Peg"], patterns: ["{area} {noun}", "{flavour} {noun}", "{adj} {noun}", "{surname}'s {noun}"],
    count: 9, reviews: [260, 2400], hours: "shop", price: [0.2, 0.65, 0.15], topics: ["staff", "price", "service", "parking"],
  },
];

export const CATEGORIES: Category[] = CATEGORY_ROWS.map((c, index) => ({ ...c, index }));
export const categoryById = (id: string): Category | undefined => CATEGORIES.find((c) => c.id === id);

/* ───────────────────────────── businesses ───────────────────────────── */

export interface Hours { days: ([open: number, close: number] | null)[]; allDay: boolean }
export interface Curve { start: number; n: number; gamma: number; mean: number; trend: number }
export interface Biz {
  cid: string; placeId: string; featureId: string; name: string; category: Category; cuisine: Cuisine | null; primary: string; extra: string[]; ids: string[];
  city: City; area: Area; lat: number; lng: number; line: string; address: string; zip: string; phone: string; domain: string | null; url: string | null;
  services: string[]; claimed: boolean; photos: number; price: string | null; hours: Hours; emergency: boolean; kids: boolean;
  curve: Curve;
  /** The share of reviews the owner answers, and when they started. */
  answers: { rate: number; since: number };
  /** How strong its website is in Google, 0–1; and how much AI assistants like it. */
  seo: number; ai: number; madeUp: boolean; description: string; owner: string; staff: string[];
}

const FIRST = ["Ava", "Liam", "Maya", "Noah", "Sofia", "Ethan", "Priya", "Mateo", "Hannah", "Omar", "Grace", "Lucas", "Aisha", "Daniel", "Chloe", "Diego", "Emma", "Hiro", "Isla", "Jamal", "Kai", "Lena", "Marcus", "Nina", "Oscar", "Paige", "Rafael", "Sana", "Theo", "Uma", "Victor", "Wren", "Yara", "Zane", "Amara", "Ben", "Carmen", "Dev", "Elena", "Felix", "Gabriel", "Harper", "Ivan", "Jade", "Kofi", "Leah", "Mason", "Nora", "Olivia", "Pablo", "Quinn", "Rosa", "Sam", "Tara", "Vera", "Will", "Ximena", "Yusuf", "Zoe", "Alana", "Brooke", "Caleb", "Dana", "Eli", "Farah", "Gwen", "Hassan", "Iris", "Jonah", "Kira", "Luis", "Mia", "Nate", "Pete", "Rhea", "Sean", "Tess", "Val", "Wes", "Yuki", "Zara", "Anika", "Bianca", "Cole", "Derek", "Esme", "Finn", "Gia", "Hugo", "Ines", "Joel", "Kate", "Leo", "Mara", "Neil", "Ollie", "Pia", "Reed", "Sage", "Toby", "Vince", "Wyatt"];
export const SURNAMES = ["Alvarez", "Okafor", "Nguyen", "Patel", "Reyes", "Kowalski", "Hartley", "Lindqvist", "Moreau", "Castillo", "Brennan", "Ferreira", "Haddad", "Kaur", "Larsen", "Mensah", "Novak", "O'Connell", "Petrov", "Quinlan", "Rossi", "Sato", "Tanaka", "Underwood", "Vargas", "Whitfield", "Yilmaz", "Zielinski", "Abbott", "Barrington", "Calloway", "Delgado", "Ellison", "Fairbanks", "Garrison", "Holloway", "Ingram", "Jaramillo", "Kimura", "Lockhart", "Maddox", "Nakamura", "Osei", "Pemberton", "Rahman", "Salazar", "Thornton", "Valdez", "Wexler", "Ashford", "Bancroft", "Donnelly", "Easton", "Fletcher", "Gallagher", "Hensley", "Iverson", "Keane", "Langley", "Merritt", "Oakes", "Prescott", "Redmond", "Talbot", "Winslow", "Achebe", "Bose", "Chen", "Dubois", "Eriksen", "Fong", "Gupta", "Hoang", "Ito", "Jensen", "Khan", "Lim", "Mehta", "Ortiz", "Park", "Qureshi", "Rao", "Sandoval", "Tran", "Volkov", "Wong", "Xu"];
const ADJ = ["Bright", "Golden", "Evergreen", "Sunrise", "Northside", "Urban", "Gentle", "Clear", "True", "Summit", "Riverside", "Copper", "Silver", "Modern", "Simple", "Little", "Honest", "Main Street", "Corner", "Parkside", "Cornerstone", "North Star", "Fern", "Juniper", "Willow", "Sage", "Wren", "Marigold", "Linden", "Birch", "Cedar", "Harbor", "Highland", "Oakwood", "Bluebird", "Kindred", "Wildflower", "Heritage", "Southpoint", "Westside", "Eastside", "Lakeview", "Hillside", "Sterling", "Keystone", "Crescent", "Meridian", "Pioneer", "Pinnacle", "Precision", "Reliable", "Trusty", "Fresh", "Neighborhood", "Vital", "Radiant", "Elevate", "Thrive", "Kind", "Brightwater", "Stonegate", "Ironwood"];
/** Names the world keeps for itself, so a made-up one never copies them. */
const PINNED_NAMES = new Set(["bright smile dental", "example outdoors"]);
/** Words that would make a made-up name look like a real chain. */
const AVOID = /\b(anytime|planet fitness|gold's|equinox|crunch|orangetheory|f45|puregym|fitness first|goodlife|good life|roto|rooter|aspen dental|bright now|great clips|supercuts|starbucks|peet|costa|pret|nando|interflora|teleflora|1-800|bloom & wild|banfield|vca|medivet|keller|re\/max|remax|century 21|coldwell|foxtons|jiffy|midas|meineke|firestone|mister car|quick quack|tommy's express)\b/i;

const pick = <T,>(list: readonly T[], r: number): T => list[Math.floor(r * list.length) % list.length];
const spell = (country: Country, text: string): string => (country === "United States" ? text : text.replace(/\bCenter\b/g, "Centre").replace(/\bHarbor\b/g, "Harbour").replace(/\bNeighborhood\b/g, "Neighbourhood").replace(/\bColor\b/g, "Colour").replace(/\bDefense\b/g, "Defence"));
const gauss = (a: number, b: number): number => Math.sqrt(-2 * Math.log(Math.max(1e-9, a))) * Math.cos(2 * Math.PI * b);

/** A 64-bit cid whose low 24 bits say where it lives (city, category, place in the list), so any cid can be found again. */
function cidOf(city: City, cat: number, i: number, salt: string): string {
  const low = BigInt(((city.index & 0x3ff) << 14) | ((cat & 0x3f) << 8) | (i & 0xff));
  const high = (1n << 39n) | BigInt(Math.floor(seeded(`cid-hi|${salt}`) * 2 ** 31)) << 8n | BigInt(Math.floor(seeded(`cid-mid|${salt}`) * 256));
  return ((high << 24n) | low).toString();
}
/** Where a cid lives, or null for one this world didn't make. */
export function whereCid(cid: string): { city: number; cat: number; i: number } | null {
  if (!/^\d{15,20}$/.test(cid)) return null;
  const low = Number(BigInt(cid) & 0xffffffn);
  return { city: low >> 14, cat: (low >> 8) & 0x3f, i: low & 0xff };
}
const MADE_UP_CAT = 63;
const b64 = (bytes: Buffer) => bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** Google's place ids start with "ChIJ"; this one holds the cid, so it can be read back. */
function placeIdOf(cid: string): string {
  const big = BigInt(cid), bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(big);
  return `ChIJ${b64(Buffer.concat([bytes, createHash("sha1").update(cid).digest().subarray(0, 9)]))}`;
}
export function cidOfPlaceId(placeId: string): string | null {
  if (!/^ChIJ[A-Za-z0-9_-]{20,}$/.test(placeId)) return null;
  try { return Buffer.from(placeId.slice(4).replace(/-/g, "+").replace(/_/g, "/"), "base64").readBigUInt64BE(0).toString(); } catch { return null; }
}
const featureIdOf = (cid: string): string => `0x${(BigInt(Math.floor(seeded(`feature|${cid}`) * 2 ** 32)) << 24n | 0x86b5n).toString(16)}:0x${BigInt(cid).toString(16)}`;

function phoneOf(city: City, n: number): string {
  const prefix = city.phones[Math.floor(n / (city.country === "United Kingdom" ? 1000 : city.country === "Australia" ? 10000 : 100)) % city.phones.length];
  switch (city.country) {
    case "United Kingdom": return `+44 ${prefix}${String(n % 1000).padStart(3, "0")}`;
    case "Australia": return `+61 ${prefix}${String(n % 10000).padStart(4, "0")}`;
    default: return `+1 ${prefix}-555-01${String(n % 100).padStart(2, "0")}`;
  }
}

const LETTERS_UK = "ABDEFGHJLNPQRSTUWXYZ", LETTERS_CA = "ABCEGHJKLMNPRSTVWXYZ";
function postcode(city: City, area: Area, r: (n: string) => number): string {
  switch (city.country) {
    case "United Kingdom": return `${area.zip} ${1 + Math.floor(r("pc1") * 9)}${pick(LETTERS_UK.split(""), r("pc2"))}${pick(LETTERS_UK.split(""), r("pc3"))}`;
    case "Canada": return `${area.zip} ${Math.floor(r("pc1") * 10)}${pick(LETTERS_CA.split(""), r("pc2"))}${Math.floor(r("pc3") * 10)}`;
    default: return area.zip;
  }
}

/** Opening hours by kind, Sunday first, in minutes after midnight. */
function hoursOf(kind: HoursKind, r: (n: string) => number, allDay: boolean): Hours {
  if (allDay) return { days: Array.from({ length: 7 }, () => [0, 1440] as [number, number]), allDay: true };
  const h = (a: number, b: number): [number, number] => [Math.round(a * 60), Math.round(b * 60)];
  const early = r("early") < 0.5 ? 0.5 : 0, sat = r("sat"), sun = r("sun");
  const week = (open: [number, number] | null, saturday: [number, number] | null, sunday: [number, number] | null, closedMonday = false) =>
    [sunday, closedMonday ? null : open, open, open, open, open, saturday];
  switch (kind) {
    case "dentist": return { days: [null, h(8 - early, 17), h(8 - early, 17), h(8 - early, 17), h(8 - early, 18), r("fri") < 0.5 ? h(8, 14) : h(8, 17), sat < 0.3 ? h(9, 13) : null], allDay: false };
    case "office": return { days: week(h(9 - early, 17.5), sat < 0.2 ? h(10, 14) : null, null), allDay: false };
    case "trade": return { days: week(h(7 + early, 18), sat < 0.6 ? h(8, 14) : null, sun < 0.15 ? h(10, 14) : null), allDay: false };
    case "coffee": return { days: week(h(6.5 + early, 18 + (r("late") < 0.3 ? 3 : 0)), h(7, 18), h(7.5, 17)), allDay: false };
    case "bakery": return { days: week(h(7, 15 + early * 2), h(7, 15), sun < 0.5 ? h(8, 14) : null, r("mon") < 0.5), allDay: false };
    case "restaurant": {
      const open = r("lunch") < 0.6 ? 11 : 17, close = 21.5 + Math.floor(r("close") * 3) * 0.5;
      return { days: [h(open, close - 0.5), r("mon") < 0.35 ? null : h(open, close), h(open, close), h(open, close), h(open, close), h(open, close + 1), h(open === 17 ? 17 : 10, close + 1)], allDay: false };
    }
    case "salon": return { days: [sun < 0.3 ? h(11, 17) : null, r("mon") < 0.5 ? null : h(10, 19), h(9 + early, 19), h(9 + early, 19), h(9 + early, 20), h(9 + early, 19), h(9, 17)], allDay: false };
    case "gym": return { days: week(h(5, 22), h(7, 20), h(7, 19)), allDay: false };
    case "shop": return { days: week(h(9, 18), h(9, 17), sun < 0.4 ? h(10, 15) : null), allDay: false };
    case "auto": return { days: week(h(7.5, 18), sat < 0.6 ? h(8, 13) : null, null), allDay: false };
    case "vet": return { days: week(h(7.5, 18 + early * 2), h(8, 12 + (sat < 0.4 ? 4 : 0)), null), allDay: false };
    case "carwash": return { days: week(h(7, 20), h(7, 20), h(8, 19)), allDay: false };
  }
}

/** The neighbourhood business i of a category is in: they're spread over all of them evenly. */
function areaFor(city: City, cat: Category, i: number): Area {
  const order = city.areas.map((_, k) => k).sort((a, b) => seeded(`area-order|${city.id}|${cat.id}|${a}`) - seeded(`area-order|${city.id}|${cat.id}|${b}`));
  return city.areas[order[i % order.length]];
}

function nameFor(city: City, cat: Category, cuisine: Cuisine | null, i: number, attempt: number): string {
  const r = (n: string) => seeded(`name|${city.id}|${cat.id}|${i}|${attempt}|${n}`);
  const patterns = cuisine?.patterns.length ? [...cuisine.patterns, ...(cat.patterns.length ? cat.patterns : [])] : cat.patterns;
  const words = cuisine?.words ?? cat.words ?? CREATIVE;
  const first = pick(FIRST, r("first")), surname = pick(SURNAMES, r("surname"));
  let surname2 = pick(SURNAMES, r("surname2"));
  if (surname2 === surname) surname2 = SURNAMES[(SURNAMES.indexOf(surname) + 7) % SURNAMES.length];
  // Named after its own neighbourhood, or now and then a nearby one.
  const area = (r("area") < 0.8 ? areaFor(city, cat, i) : pick(city.areas, r("area2"))).name.replace(/^(Sydney|Melbourne) CBD$/, "City");
  const noun = cat.nouns.length ? pick(cat.nouns, r("noun")) : "";
  let pattern = pick(patterns, r("pattern"));
  // Only US dentists sign as "DDS", and only the US says "Center".
  if (pattern.includes("{area}") && /Downtown|City Centre|Midtown/.test(area) && r("down") < 0.5) pattern = pattern.replace("{area}", "{flavour}");
  const name = pattern.replace("{area}", area).replace("{adj}", pick(ADJ, r("adj"))).replace("{surname2}", surname2).replace("{surname}", surname).replace("{first}", first)
    .replace("{noun}", noun).replace("{word}", pick(words, r("word"))).replace("{flavour}", pick(city.flavour, r("flavour"))).replace(/\s+/g, " ").trim();
  return spell(city.country, name);
}

const slugOf = (name: string): string => name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/&/g, "and").replace(/'s\b/g, "s").replace(/[^a-z0-9]+/g, "");
const domainOf = (name: string, city: City): string => `${slugOf(name).slice(0, 40)}${city.tag}.example`;

interface Pin { city: string; category: string; name: string; lat: number; lng: number; area: string; line: string; zip: string; domain: string; extra: string[]; services: string[]; curve: Omit<Curve, "start"> & { start: string }; answers: { rate: number; since: string }; seo: number; ai: number; photos: number; description: string; owner: string; staff: string[]; saturday: boolean }
/** The businesses written out by hand. Tests and the demo's own data use both. */
const PINS: Pin[] = [{
  city: "austin", category: "dentist", name: "Bright Smile Dental", lat: 30.3075, lng: -97.7335, area: "Hyde Park", line: "4301 Marigold Ln Suite 120", zip: "78751", domain: "brightsmiledentalatx.example",
  extra: ["Cosmetic dentist", "Emergency dental service", "Teeth whitening service"], services: ["teeth whitening", "dental implants", "invisalign", "dental cleaning", "crowns", "emergency dentist", "veneers"],
  curve: { start: "2017-04-10", n: 300, gamma: 1.6, mean: 4.7, trend: 0.15 }, answers: { rate: 0.72, since: "2021-03-01" }, seo: 0.55, ai: 1.2, photos: 86, owner: "Dr. Elena Castillo", staff: ["Dr. Castillo", "Dr. Okafor", "Jessica", "Marcus"], saturday: true,
  description: "Family and cosmetic dentistry in Hyde Park, Austin. Gentle cleanings, teeth whitening, Invisalign, dental implants and same-day emergency visits.",
}, {
  // The store of example.com's Example Outdoors (its /stores page), so a business can match the user's own site.
  city: "austin", category: "outdoor-store", name: "Example Outdoors", lat: 30.2491, lng: -97.7686, area: "Zilker", line: "1801 Trailhead Rd", zip: "78704", domain: "example.com",
  extra: ["Camping store", "Sporting goods store"], services: ["gear rental", "boot fitting"],
  curve: { start: "2019-03-02", n: 410, gamma: 1.4, mean: 4.6, trend: 0.1 }, answers: { rate: 0.58, since: "2020-06-01" }, seo: 0.8, ai: 1, photos: 132, owner: "Jordan Ellis", staff: ["Jordan", "Priya", "Marcus", "Lena"], saturday: false,
  description: "Example Outdoors' Austin store in Zilker: tents, packs, boots and trail running shoes, with boot fitting and gear rental.",
}];

function makeBiz(city: City, cat: Category, i: number, name: string, cuisine: Cuisine | null, madeUp: boolean, catSlot = cat.index): Biz {
  const salt = `${city.id}|${cat.id}|${madeUp ? name.toLowerCase() : i}`, r = (n: string) => seeded(`biz|${salt}|${n}`);
  const pin = madeUp ? undefined : PINS.find((p) => p.city === city.id && p.category === cat.id && p.name === name);
  const cid = cidOf(city, catSlot, i, salt);
  // Spread over the neighbourhoods evenly, a little away from each one's centre.
  const area = pin ? (city.areas.find((a) => a.name === pin.area) ?? city.areas[0]) : madeUp ? pick(city.areas, r("area")) : areaFor(city, cat, i);
  const angle = r("angle") * 2 * Math.PI, dist = 0.12 + Math.sqrt(r("dist")) * (city.suburb ? 1.2 : 0.85);
  const at = pin ?? moved(area, Math.cos(angle) * dist, Math.sin(angle) * dist);
  const office = ["dentist", "lawyer", "chiropractor", "real-estate"].includes(cat.id);
  const number = city.country === "United States" ? 100 + Math.floor(r("num") ** 1.4 * 5800) : city.country === "Canada" ? 10 + Math.floor(r("num") ** 1.4 * 2400) : 1 + Math.floor(r("num") ** 1.6 * 320);
  const suite = office && city.country === "United States" && r("suite") < 0.35 ? ` Suite ${100 + Math.floor(r("suite-n") * 4) * 100 + Math.floor(r("suite-u") * 30)}` : "";
  const line = pin?.line ?? `${number} ${pick(city.streets, r("street"))}${suite}`;
  const zip = pin?.zip ?? postcode(city, area, r);
  const address = city.country === "United States" || city.country === "Canada" ? `${line}, ${city.name}, ${city.regionCode} ${zip}` : city.country === "Australia" ? `${line}, ${area.name.replace(/ CBD$/, "")} ${city.regionCode} ${zip}` : `${line}, ${city.name} ${zip}`;
  const uk = city.country === "United Kingdom" || city.country === "Australia";
  const primary = spell(city.country, cuisine?.name && cat.id === "lawyer" ? (uk ? (cat.ukName ?? cat.name) : city.country === "Canada" ? cuisine.name.replace("attorney", "lawyer") : cuisine.name) : cuisine?.name ?? (uk && cat.ukName ? cat.ukName : cat.name));
  const emergency = pin ? pin.extra.some((e) => /emergency/i.test(e)) : r("emergency") < (cat.emergency ?? 0);
  const allDay = !pin && r("24h") < (cat.open24 ?? 0);
  const kids = !!cat.kids && r("kids") < 0.25;
  const extra = pin?.extra ?? [...new Set([...cat.extra.filter((e) => !/emergency/i.test(e) && !(cat.kids && e === cat.kids)).filter((_, k) => seeded(`extra|${salt}|${k}`) < 0.3), ...(emergency ? cat.extra.filter((e) => /emergency/i.test(e)) : []), ...(kids && cat.kids ? [cat.kids] : [])])].slice(0, 4).map((e) => spell(city.country, e));
  const services = pin?.services ?? cat.services.filter((_, k) => seeded(`service|${salt}|${k}`) < 0.7);
  const hasSite = !!pin || r("site") < (cat.id === "restaurant" ? 0.82 : cat.id === "plumber" || cat.id === "cleaning" ? 0.78 : 0.88);
  const domain = pin?.domain ?? (hasSite ? domainOf(name, city) : null);
  const ratingMean = Math.min(4.95, Math.max(3.1, 4.45 + gauss(r("g1"), r("g2")) * 0.32));
  const [median, max] = cat.reviews, size = city.suburb ? 0.6 : 1;
  const n = Math.max(4, Math.min(max, Math.round(median * size * Math.exp(gauss(r("n1"), r("n2")) * 0.75))));
  const years = 1.5 + r("years") * 10;
  const start = pin ? Date.parse(pin.curve.start) : REF - Math.round(years * 365.25 * 86_400_000);
  const claimed = pin ? true : r("claimed") < 0.86;
  const rate = !claimed ? 0 : pin?.answers.rate ?? (r("answers") < 0.25 ? 0 : 0.15 + r("rate") * 0.8);
  const since = pin ? Date.parse(pin.answers.since) : start + (REF - start) * r("since") * 0.8;
  const first = pick(FIRST, r("owner")), surname = pick(SURNAMES, r("owner-s"));
  const doctor = ["dentist", "chiropractor", "vet"].includes(cat.id);
  const staff = pin?.staff ?? [doctor ? `Dr. ${surname}` : first, pick(FIRST, r("staff1")), pick(FIRST, r("staff2")), ...(r("staff3") < 0.5 ? [doctor ? `Dr. ${pick(SURNAMES, r("staff4"))}` : pick(FIRST, r("staff5"))] : [])];
  const hours = hoursOf(cat.hours, r, allDay);
  if (pin?.saturday) hours.days[6] = [9 * 60, 13 * 60];
  const prices = cat.price, price = !prices ? null : (() => { const x = r("price"); return x < prices[0] ? "inexpensive" : x < prices[0] + prices[1] ? "moderate" : "expensive"; })();
  const place = cuisine && cat.id !== "lawyer" ? cuisine.name : primary.replace(/^[A-Z](?=[a-z])/, (m) => m.toLowerCase());
  const description = pin?.description ?? `${name} is ${/^(?:[aeiou]|hvac)/i.test(place) ? "an" : "a"} ${place} in ${area.name.replace(/ CBD$/, "")}, ${city.name}${services.length ? `, known for ${services.slice(0, 3).join(", ").replace(/, ([^,]*)$/, " and $1")}` : ""}.`;
  return {
    cid, placeId: placeIdOf(cid), featureId: featureIdOf(cid), name, category: cat, cuisine, primary, extra, ids: [...new Set([primary, ...extra].map((c) => c.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")))],
    city, area, lat: round(at.lat, 7), lng: round(at.lng, 7), line, address, zip, phone: phoneOf(city, cat.index * 48 + i), domain, url: domain ? `https://${r("www") < 0.6 || pin ? "www." : ""}${domain}/` : null,
    services, claimed, photos: pin?.photos ?? Math.round(3 + r("photos") * 40 + n * (0.1 + r("photo-share") * 0.4)), price, hours, emergency, kids,
    curve: pin ? { ...pin.curve, start } : { start, n, gamma: 1.25 + r("gamma") * 1.1, mean: ratingMean, trend: (r("trend") - 0.55) * 0.7 },
    answers: { rate, since }, seo: pin?.seo ?? 0.15 + r("seo") * 0.8, ai: pin?.ai ?? 0.6 + r("ai") * 0.8, madeUp, description, owner: pin?.owner ?? `${first} ${surname}`, staff,
  };
}

/** The day the review curves are set at: each business has `curve.n` reviews then, and they keep coming after it. */
export const REF = Date.UTC(2026, 11, 1);

const blocks = new Map<string, Biz[]>();
/** Every business of one category in one city, always the same. Made-up ones are added at the end. */
export function businesses(city: City, cat: Category): Biz[] {
  const key = `${city.id}|${cat.id}`;
  let list = blocks.get(key);
  if (!list) {
    list = [];
    const names = new Set<string>(), count = cat.count ? Math.max(3, Math.round(cat.count * city.size)) : 0;
    for (const pin of PINS.filter((p) => p.city === city.id && p.category === cat.id)) { list.push(makeBiz(city, cat, list.length, pin.name, null, false)); names.add(pin.name.toLowerCase()); }
    for (let i = list.length; i < count; i += 1) {
      const cuisine = cat.cuisines ? cat.cuisines[(i + Math.floor(seeded(`cuisine|${key}`) * cat.cuisines.length)) % cat.cuisines.length] : null;
      let name = "";
      for (let attempt = 0; attempt < 40; attempt += 1) {
        name = nameFor(city, cat, cuisine, i, attempt);
        // No name that's the start of another one in the same list ("Clarksville Dental" and "Clarksville Dental Arts").
        const lower = name.toLowerCase(), clash = [...names].some((n) => n === lower || n.startsWith(`${lower} `) || lower.startsWith(`${n} `));
        if (!clash && !PINNED_NAMES.has(lower) && !AVOID.test(name)) break;
      }
      names.add(name.toLowerCase());
      list.push(makeBiz(city, cat, i, name, cuisine, false));
    }
    blocks.set(key, list);
  }
  const extra = madeUpIn(city, cat);
  return extra.length ? [...list, ...extra] : list;
}

const madeUpCache = new Map<string, Biz>();
function madeUpIn(city: City, cat: Category): Biz[] {
  const all = saved().places;
  const out: Biz[] = [];
  all.forEach((p, k) => {
    if (p.city !== city.id || p.category !== cat.id) return;
    const key = `${p.city}|${p.name.toLowerCase()}`;
    let b = madeUpCache.get(key);
    if (!b) { b = makeBiz(city, cat, k % 256, p.name, cat.cuisines?.find((c) => c.id === p.cuisine) ?? null, true, MADE_UP_CAT); madeUpCache.set(key, b); }
    out.push(b);
  });
  return out;
}

/** Adds a business of this name to a town (or finds the one already there). Its category comes from its name. */
export function addBusiness(name: string, city: City, hint?: Category | null): Biz {
  const clean = name.replace(/\s+/g, " ").trim();
  for (const cat of CATEGORIES) { const found = businesses(city, cat).find((b) => b.name.toLowerCase() === clean.toLowerCase()); if (found) return found; }
  const words = readCategory(tokensOf(clean));
  const pool = CATEGORIES.filter((c) => c.count > 0);
  const cat = hint ?? words.category ?? pool[Math.floor(seeded(`made-up-category|${clean.toLowerCase()}`) * pool.length)];
  const cuisine = words.cuisine ?? (cat.cuisines ? cat.cuisines[Math.floor(seeded(`made-up-cuisine|${clean.toLowerCase()}`) * cat.cuisines.length)] : null);
  saved().places.push({ name: clean, city: city.id, category: cat.id, ...(cuisine ? { cuisine: cuisine.id } : {}) });
  save();
  return businesses(city, cat).find((b) => b.name === clean)!;
}

/** A business by its cid, or undefined. */
export function byCid(cid: string): Biz | undefined {
  const at = whereCid(cid);
  if (!at) return undefined;
  const city = allCities().find((c) => c.index === at.city);
  if (!city) return undefined;
  if (at.cat === MADE_UP_CAT) {
    for (const cat of CATEGORIES) { const b = madeUpIn(city, cat).find((x) => x.cid === cid); if (b) return b; }
    return undefined;
  }
  const cat = CATEGORIES[at.cat];
  return cat ? businesses(city, cat).find((b) => b.cid === cid) : undefined;
}

/** A business by its website. Domains end with their city's tag, so only that city is looked through. */
export function byDomain(domain: string): Biz | undefined {
  const d = domain.toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "").replace(/^www\./, "");
  for (const city of allCities()) {
    if (!d.endsWith(`${city.tag}.example`)) continue;
    for (const cat of CATEGORIES) { const b = businesses(city, cat).find((x) => x.domain === d); if (b) return b; }
  }
  return undefined;
}

/* ───────────────────────────── reviews and ratings ───────────────────────────── */

/** How many reviews a business has at a moment. */
export function reviewCount(b: Biz, at = sampleNow().getTime()): number {
  const { start, n, gamma } = b.curve;
  return at <= start ? 0 : Math.floor(n * ((at - start) / (REF - start)) ** gamma);
}
const base = (b: Biz, k: number): number => b.curve.start + (REF - b.curve.start) * (Math.max(0, k) / b.curve.n) ** (1 / b.curve.gamma);
/** When review k (1 is the oldest) was posted, in ms. It's always before the moment it's first counted. */
export function reviewTime(b: Biz, k: number): number {
  const t = base(b, k), prev = base(b, k - 1);
  return Math.round(t - seeded(`review-time|${b.cid}|${k}`) * (t - prev) * 0.9);
}

/** The stars of review k: mostly fives, a few ones, around the business's average, which drifts a little over the years. */
export function reviewStars(b: Biz, k: number): number {
  const mean = Math.min(4.95, Math.max(1.3, b.curve.mean + b.curve.trend * (k / b.curve.n - 0.5)));
  const w = Math.min(1, Math.max(0, (mean - 1.4) / 3.485));
  const p = [0.7 * (1 - w), 0.2 * (1 - w) + 0.005 * w, 0.1 * (1 - w) + 0.015 * w, 0.07 * w, 0.91 * w];
  let x = seeded(`stars|${b.cid}|${k}`);
  for (let s = 0; s < 5; s += 1) { x -= p[s]; if (x < 0) return s + 1; }
  return 5;
}

const starCache = new Map<string, number[]>();
/** Its rating as Google shows it: the average of every review so far, how many there are and how they split. */
export function ratingOf(b: Biz, at = sampleNow().getTime()): { value: number; votes: number; distribution: Record<"1" | "2" | "3" | "4" | "5", number> } {
  const count = reviewCount(b, at);
  let stars = starCache.get(b.cid);
  if (!stars) { stars = []; if (starCache.size > 5000) starCache.clear(); starCache.set(b.cid, stars); }
  for (let k = stars.length + 1; k <= count; k += 1) stars.push(reviewStars(b, k));
  const distribution = { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 };
  let sum = 0;
  for (let k = 0; k < count; k += 1) { sum += stars[k]; distribution[String(stars[k]) as "1"] += 1; }
  return { value: count ? Math.round((sum / count) * 10) / 10 : 0, votes: count, distribution };
}

/* ───────────────────────────── reading a search ───────────────────────────── */

export const tokensOf = (text: string): string[] => text.toLowerCase().replace(/[’`]/g, "'").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9'&/ ]+/g, " ").split(/\s+/).map((t) => t.replace(/^'+|'+$/g, "")).filter(Boolean);
const norm = (t: string): string => t.replace(/'s$/, "").replace(/'/g, "");
const phrase = (text: string): string[] => tokensOf(text);
function findAt(tokens: string[], words: string[], used: Set<number>): number {
  outer: for (let i = 0; i + words.length <= tokens.length; i += 1) {
    for (let j = 0; j < words.length; j += 1) if (used.has(i + j) || norm(tokens[i + j]) !== norm(words[j])) continue outer;
    return i;
  }
  return -1;
}

/** The category (and cuisine, for restaurants and law firms) a search names. The longest matching term wins. */
export function readCategory(tokens: string[], used = new Set<number>()): { category: Category | null; cuisine: Cuisine | null; service: string | null; at: number[] } {
  let best: { category: Category; cuisine: Cuisine | null; length: number; at: number } | null = null;
  const consider = (category: Category, cuisine: Cuisine | null, term: string) => {
    const words = phrase(term), at = findAt(tokens, words, used);
    if (at >= 0 && (!best || words.length > best.length)) best = { category, cuisine, length: words.length, at };
  };
  for (const c of CATEGORIES) {
    for (const t of c.terms) consider(c, null, t);
    for (const cu of c.cuisines ?? []) for (const t of cu.terms) consider(c, cu, t);
  }
  if (!best) return { category: null, cuisine: null, service: null, at: [] };
  const b = best as { category: Category; cuisine: Cuisine | null; length: number; at: number };
  const at = Array.from({ length: b.length }, (_, i) => b.at + i);
  // A cuisine named elsewhere in the search ("pizza restaurant").
  let cuisine = b.cuisine;
  if (!cuisine) for (const cu of b.category.cuisines ?? []) for (const t of cu.terms) { const i = findAt(tokens, phrase(t), new Set([...used, ...at])); if (i >= 0) { cuisine = cu; at.push(...phrase(t).map((_, k) => i + k)); } }
  const service = b.category.services.find((s) => findAt(tokens, phrase(s), used) >= 0) ?? null;
  // The category's other words in the search ("dentist invisalign") are part of it too.
  for (const t of [...b.category.terms, ...b.category.services]) {
    const words = phrase(t), i = findAt(tokens, words, new Set([...used, ...at]));
    if (i >= 0) at.push(...words.map((_, k) => i + k));
  }
  return { category: b.category, cuisine, service, at };
}

let categoryWords: Set<string> | null = null;
/** Every word the categories use, so a search's extra category words are never taken for a business's name. */
const isCategoryWord = (t: string): boolean => (categoryWords ??= new Set(CATEGORIES.flatMap((c) => [...c.terms, ...c.services, ...c.extra, ...c.nouns, c.name, c.plural, ...(c.cuisines ?? []).flatMap((cu) => [cu.name, ...cu.terms])])
  .flatMap((t) => tokensOf(t)).map(norm).filter((t) => t.length > 2))).has(t);

const MODIFIERS = new Set(["best", "top", "rated", "highest", "highly", "recommended", "good", "great", "cheap", "cheapest", "affordable", "budget", "low", "cost", "emergency", "urgent", "24", "24/7", "24hr", "hour", "hours", "open", "now", "late", "near", "me", "nearby", "closest", "close", "around", "local", "the", "a", "an", "in", "at", "on", "for", "my", "to", "of", "and", "&", "with", "same", "day", "walk", "ins", "kids", "children", "child", "pediatric", "paediatric", "family", "new", "patients", "accepting", "insurance", "that", "takes", "saturday", "sunday", "weekend", "service", "services", "company", "companies", "shop", "shops", "store", "office", "clinic", "near", "area", "reviews", "review", "price", "prices", "phone", "number", "directions", "appointment", "today", "tonight", "what", "who", "where", "is", "are", "which", "find", "recommend", "please"]);
const NAME_STOP = new Set(["&", "and", "the", "co", "llc", "pllc", "llp", "inc", "ltd", "dds", "dr", "of", "a", "pty"]);

export interface Flags { emergency: boolean; allDay: boolean; cheap: boolean; best: boolean; kids: boolean; near: boolean }
export interface Query {
  raw: string; tokens: string[]; category: Category | null; cuisine: Cuisine | null; service: string | null; flags: Flags;
  /** A town or neighbourhood the search names. */
  town: City | null; area: Area | null;
  /** Words that aren't a place, a category or a usual extra word: a business's name. */
  leftover: string[];
  /** What a made-up business would be called: the search as typed, without its town. */
  asName: string;
}

const REGION_WORDS = (c: City) => [c.region, c.regionCode, c.country, c.country === "United States" ? "usa" : c.country === "United Kingdom" ? "uk" : c.country === "Australia" ? "au" : "ca"].map((x) => x.toLowerCase());

/** Reads a search: its category, town, extra words and any business name. `near` is the city the search is made from. */
export function readQuery(raw: string, near: City | null, country: Country | null): Query {
  const tokens = tokensOf(raw), used = new Set<number>(), cut = new Set<number>();
  const mark = (at: number, length: number, toCut = true) => { for (let k = 0; k < length; k += 1) { used.add(at + k); if (toCut) cut.add(at + k); } };
  // A town: a listed city's name (in the right country, if one is known). People type the town last ("Phoenix
  // Fitness Austin"), so the last one named wins, and the longest when two end at the same word.
  let town: City | null = null, townAt = -1, townLength = 0;
  for (const c of allCities().filter((x) => !country || x.country === country)) {
    const words = phrase(c.name), at = findAt(tokens, words, used);
    if (at >= 0 && (at + words.length > townAt + townLength || (at + words.length === townAt + townLength && words.length > townLength))) { town = c; townAt = at; townLength = words.length; }
  }
  if (town) mark(townAt, townLength);
  // "Austin, TX" and "Austin Texas": the region after a town is part of the place.
  const home = town ?? near;
  if (home) for (const w of REGION_WORDS(home)) { const words = phrase(w), at = findAt(tokens, words, used); if (at >= 0 && (town || at + words.length === tokens.length)) mark(at, words.length); }
  // A neighbourhood, or a ZIP or postcode area.
  let area: Area | null = null;
  const lookIn = town ? [town] : near ? [near] : [];
  for (const c of lookIn) for (const a of [...c.areas].sort((x, y) => y.name.length - x.name.length)) {
    if (area) break;
    // A neighbourhood is often part of a business's own name, so it stays in the name.
    const words = phrase(a.name), at = findAt(tokens, words, used);
    if (at >= 0) { area = a; mark(at, words.length, false); if (!town) town = c; }
  }
  for (let i = 0; i < tokens.length && !area; i += 1) {
    if (used.has(i)) continue;
    for (const c of lookIn) { const a = c.areas.find((x) => x.zip.toLowerCase() === tokens[i]); if (a) { area = a; mark(i, 1); if (!town) town = c; break; } }
  }
  const words = readCategory(tokens, used);
  for (const i of words.at) used.add(i);
  const has = (...w: string[]) => w.some((x) => tokens.includes(x));
  const flags: Flags = {
    emergency: has("emergency", "urgent") || /same day/.test(raw.toLowerCase()), allDay: has("24", "24/7", "24hr") || /open late|all night/.test(raw.toLowerCase()),
    cheap: has("cheap", "cheapest", "affordable", "budget") || /low cost/.test(raw.toLowerCase()), best: has("best", "top", "rated", "highest", "recommended"),
    kids: has("kids", "children", "child", "pediatric", "paediatric"), near: /\bnear me\b|\bnearby\b|\bclosest\b|close to me|around me|near by/.test(raw.toLowerCase()),
  };
  const leftover = tokens.filter((t, i) => !used.has(i) && !MODIFIERS.has(t) && !/^\d{4,5}$/.test(t) && !isCategoryWord(norm(t))).map(norm);
  // The name as typed, without the town and anything after "near" or "in".
  const typed = raw.replace(/\s+/g, " ").trim().split(/(?<=\S)\s+/), kept: string[] = [];
  let k = 0;
  for (const word of typed) {
    const n = tokensOf(word).length;
    const covered = Array.from({ length: n }, (_, j) => k + j).every((x) => cut.has(x));
    if (!covered || n === 0) kept.push(word);
    k += n;
  }
  const asName = kept.join(" ").replace(/\s+(in|near|at)\s*$/i, "").replace(/^[,\s]+|[,\s]+$/g, "").replace(/\s+,/g, ",");
  return { raw, tokens, category: words.category, cuisine: words.cuisine, service: words.service, flags, town, area, leftover, asName };
}

/** How well a business's name matches a search: 2 for every word, 1 for most of them, 0 for not at all. */
export function nameMatch(b: Biz, q: Query): number {
  const name = tokensOf(b.name).filter((t) => !NAME_STOP.has(t)).map(norm), have = new Set(q.tokens.map(norm));
  if (!name.length) return 0;
  const inName = new Set(name);
  // Every word of the search that isn't a place or an extra word has to be in the name.
  if (q.leftover.some((t) => !inName.has(t))) return 0;
  const hits = name.filter((t) => have.has(t)).length;
  // A search with no name in it ("dental care") only matches a business called exactly that.
  if (!q.leftover.length) {
    const town = q.town ? tokensOf(q.town.name) : [];
    return hits === name.length && q.tokens.filter((t) => !NAME_STOP.has(t)).map(norm).every((t) => inName.has(t) || MODIFIERS.has(t) || town.includes(t)) ? 2 : 0;
  }
  if (hits === name.length) return 2;
  return hits >= 2 && hits / name.length >= 0.6 ? 1 : 0;
}

/* ───────────────────────────── ranking ───────────────────────────── */

export function relevance(b: Biz, q: Query): number {
  const cat = q.category;
  if (!cat) return 0;
  let r = b.category.id === cat.id ? 1 : (cat.related?.[b.category.id] ?? 0);
  if (!r) return 0;
  if (q.cuisine) r *= b.cuisine?.id === q.cuisine.id ? 1 : 0.18;
  if (q.service) r *= b.services.includes(q.service) ? 1.2 : 0.55;
  if (q.flags.emergency) r *= b.emergency || b.hours.allDay ? 1.6 : 0.6;
  if (q.flags.allDay) r *= b.hours.allDay ? 1.8 : 0.5;
  if (q.flags.cheap) r *= b.price === "inexpensive" ? 1.3 : b.price === "expensive" ? 0.7 : 1;
  if (q.flags.kids) r *= b.kids ? 1.6 : 0.75;
  return r;
}

/** How well known it is: its rating, how many reviews it has, a claimed profile and a website. */
export function prominence(b: Biz, best = false): number {
  const { value, votes } = ratingOf(b), stars = Math.min(1, Math.max(0, (value - 3.2) / 1.7));
  const p = (0.35 + 0.65 * stars) * (0.55 + Math.log10(1 + votes) / 3.2) * (b.claimed ? 1 : 0.82) * (b.domain ? 1 : 0.9) * (0.85 + 0.3 * b.seo);
  return best ? p ** 1.5 : p;
}

/** The scale distance is measured on: about 1.6 km at 14z, wider when zoomed out. */
export const reachKm = (zoom: number): number => 1.6 * 2 ** ((14 - Math.min(18, Math.max(9, zoom))) / 2);

/** A business's score for a search from a point: relevance × prominence ÷ distance, and a little noise that changes every few hundred metres. */
export function scoreAt(b: Biz, q: Query, at: { lat: number; lng: number }, zoom: number): number {
  const d = km(at, b), reach = reachKm(zoom);
  const cell = `${Math.floor((at.lat * 110.574) / 0.6)}|${Math.floor((at.lng * 111.32 * Math.cos(b.city.lat * rad)) / 0.6)}`;
  // Places move a little from day to day, so a grid run again next week isn't identical.
  const noise = Math.exp(0.3 * (seeded(`maps|${b.cid}|${q.category?.id ?? ""}|${q.cuisine?.id ?? ""}|${cell}`) - 0.5) + 0.07 * wave(`maps-day|${b.cid}`, today(), 9));
  return (relevance(b, q) * prominence(b, q.flags.best) * noise) / (1 + (d / reach) ** 2);
}

/** Every business near a point that could answer a search: the cities within reach, in the categories that count. */
export function candidates(q: Query, at: { lat: number; lng: number }, withinKm = 45): Biz[] {
  const cats = q.category ? CATEGORIES.filter((c) => c.id === q.category!.id || (q.category!.related?.[c.id] ?? 0) > 0) : CATEGORIES;
  return allCities().filter((c) => km(at, c) < withinKm + 15).flatMap((c) => cats.flatMap((cat) => businesses(c, cat))).filter((b) => km(at, b) < withinKm);
}
