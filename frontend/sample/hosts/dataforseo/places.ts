/** The countries and languages DataForSEO offers. */

/** Name, location code, country code and main languages. */
const COUNTRIES: [name: string, code: number, iso: string, languages: string][] = [
  ["Argentina", 2032, "AR", "es"], ["Australia", 2036, "AU", "en"], ["Austria", 2040, "AT", "de"], ["Bangladesh", 2050, "BD", "bn"], ["Belgium", 2056, "BE", "nl,fr,de"], ["Brazil", 2076, "BR", "pt"],
  ["Bulgaria", 2100, "BG", "bg"], ["Canada", 2124, "CA", "en,fr"], ["Chile", 2152, "CL", "es"], ["China", 2156, "CN", "zh-CN"], ["Colombia", 2170, "CO", "es"], ["Croatia", 2191, "HR", "hr"], ["Czechia", 2203, "CZ", "cs"],
  ["Denmark", 2208, "DK", "da"], ["Egypt", 2818, "EG", "ar,en"], ["Finland", 2246, "FI", "fi"], ["France", 2250, "FR", "fr"], ["Germany", 2276, "DE", "de"], ["Greece", 2300, "GR", "el"], ["Hong Kong", 2344, "HK", "zh-TW,en"],
  ["Hungary", 2348, "HU", "hu"], ["India", 2356, "IN", "en,hi"], ["Indonesia", 2360, "ID", "id,en"], ["Ireland", 2372, "IE", "en"], ["Israel", 2376, "IL", "he,ar"], ["Italy", 2380, "IT", "it"], ["Japan", 2392, "JP", "ja"],
  ["Kenya", 2404, "KE", "en"], ["Malaysia", 2458, "MY", "en,ms"], ["Mexico", 2484, "MX", "es"], ["Netherlands", 2528, "NL", "nl"], ["New Zealand", 2554, "NZ", "en"], ["Nigeria", 2566, "NG", "en"], ["Norway", 2578, "NO", "nb"],
  ["Pakistan", 2586, "PK", "en,ur"], ["Peru", 2604, "PE", "es"], ["Philippines", 2608, "PH", "en,tl"], ["Poland", 2616, "PL", "pl"], ["Portugal", 2620, "PT", "pt"], ["Romania", 2642, "RO", "ro"], ["Saudi Arabia", 2682, "SA", "ar"],
  ["Serbia", 2688, "RS", "sr"], ["Singapore", 2702, "SG", "en,zh-CN"], ["Slovakia", 2703, "SK", "sk"], ["South Africa", 2710, "ZA", "en"], ["South Korea", 2410, "KR", "ko"], ["Spain", 2724, "ES", "es"], ["Sweden", 2752, "SE", "sv"],
  ["Switzerland", 2756, "CH", "de,fr,it"], ["Taiwan", 2158, "TW", "zh-TW"], ["Thailand", 2764, "TH", "th"], ["Turkiye", 2792, "TR", "tr"], ["Ukraine", 2804, "UA", "uk"], ["United Arab Emirates", 2784, "AE", "ar,en"],
  ["United Kingdom", 2826, "GB", "en"], ["United States", 2840, "US", "en,es"], ["Vietnam", 2704, "VN", "vi,en"],
];

export const LANGUAGES: [name: string, code: string][] = [
  ["Arabic", "ar"], ["Bengali", "bn"], ["Bulgarian", "bg"], ["Chinese (Simplified)", "zh-CN"], ["Chinese (Traditional)", "zh-TW"], ["Croatian", "hr"], ["Czech", "cs"], ["Danish", "da"], ["Dutch", "nl"], ["English", "en"],
  ["Finnish", "fi"], ["French", "fr"], ["German", "de"], ["Greek", "el"], ["Hebrew", "he"], ["Hindi", "hi"], ["Hungarian", "hu"], ["Indonesian", "id"], ["Italian", "it"], ["Japanese", "ja"], ["Korean", "ko"], ["Malay", "ms"],
  ["Norwegian (Bokmål)", "nb"], ["Polish", "pl"], ["Portuguese", "pt"], ["Romanian", "ro"], ["Russian", "ru"], ["Serbian", "sr"], ["Slovak", "sk"], ["Spanish", "es"], ["Swedish", "sv"], ["Tagalog", "tl"], ["Thai", "th"], ["Turkish", "tr"], ["Ukrainian", "uk"], ["Urdu", "ur"], ["Vietnamese", "vi"],
];

/** The languages Google AI Mode and the ChatGPT and Gemini scrapers answer in. */
export const AI_LANGUAGES: [name: string, code: string][] = [
  ["Arabic", "ar"], ["Bengali", "bn"], ["Bulgarian", "bg"], ["Chinese (Simplified)", "zh-CN"], ["Chinese (Traditional)", "zh-TW"], ["Croatian", "hr"], ["Czech", "cs"], ["Danish", "da"], ["Dutch", "nl"], ["English", "en"],
  ["Farsi", "fa"], ["Finnish", "fi"], ["French", "fr"], ["German", "de"], ["Greek", "el"], ["Hebrew", "he"], ["Hindi", "hi"], ["Hungarian", "hu"], ["Indonesian", "id"], ["Italian", "it"], ["Japanese", "ja"], ["Kannada", "kn"],
  ["Korean", "ko"], ["Lithuanian", "lt"], ["Malay", "ms"], ["Malayalam", "ml"], ["Marathi", "mr"], ["Norwegian", "no"], ["Polish", "pl"], ["Portuguese (Brazil)", "pt-BR"], ["Romanian", "ro"], ["Russian", "ru"], ["Serbian", "sr"],
  ["Slovak", "sk"], ["Spanish", "es"], ["Swedish", "sv"], ["Tamil", "ta"], ["Telugu", "te"], ["Thai", "th"], ["Turkish", "tr"], ["Ukrainian", "uk"], ["Urdu", "ur"], ["Vietnamese", "vi"],
];

const languageName = (code: string): string => LANGUAGES.find((l) => l[1] === code)?.[0] ?? code;

export const locations = () => COUNTRIES.map(([location_name, location_code, country_iso_code, languages]) => ({
  location_code, location_name, location_code_parent: null, country_iso_code, location_type: "Country",
  available_languages: languages.split(",").map((code) => ({ available_sources: ["google"], language_name: languageName(code), language_code: code, keywords: 1_000_000, serps: 800_000 })),
}));

export const locationCode = (name: string): number => COUNTRIES.find((c) => c[0] === name)?.[1] ?? 2840;
export const locationName = (code: number): string | undefined => COUNTRIES.find((c) => c[1] === code)?.[0];
/** A name DataForSEO accepts: a country, or a place inside one ("London,England,United Kingdom"). */
export const knownLocation = (name: string): boolean => COUNTRIES.some((c) => c[0] === name || name.endsWith(`,${c[0]}`));
