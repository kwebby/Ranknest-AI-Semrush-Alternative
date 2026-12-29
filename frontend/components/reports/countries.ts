/**
 * Countries as Search Console names them: three-letter ISO codes in lower case, plus "zzz" for an
 * unknown region and "xkk" for Kosovo. Also where each one sits on the tile map. No React, so it can
 * be tested by itself.
 */

import type { DimensionRow } from "@/lib/gsc/types";

const COUNTRY_NAMES: Record<string, string> = {
  usa: "United States",
  ind: "India",
  gbr: "United Kingdom",
  can: "Canada",
  aus: "Australia",
  deu: "Germany",
  fra: "France",
  esp: "Spain",
  ita: "Italy",
  nld: "Netherlands",
  bra: "Brazil",
  mex: "Mexico",
  jpn: "Japan",
  chn: "China",
  kor: "South Korea",
  rus: "Russia",
  idn: "Indonesia",
  pak: "Pakistan",
  bgd: "Bangladesh",
  nga: "Nigeria",
  zaf: "South Africa",
  egy: "Egypt",
  tur: "Turkey",
  sau: "Saudi Arabia",
  are: "United Arab Emirates",
  isr: "Israel",
  swe: "Sweden",
  nor: "Norway",
  dnk: "Denmark",
  fin: "Finland",
  pol: "Poland",
  prt: "Portugal",
  irl: "Ireland",
  che: "Switzerland",
  aut: "Austria",
  bel: "Belgium",
  grc: "Greece",
  cze: "Czechia",
  rou: "Romania",
  hun: "Hungary",
  ukr: "Ukraine",
  phl: "Philippines",
  vnm: "Vietnam",
  tha: "Thailand",
  mys: "Malaysia",
  sgp: "Singapore",
  nzl: "New Zealand",
  arg: "Argentina",
  col: "Colombia",
  chl: "Chile",
  per: "Peru",
  ven: "Venezuela",
  lka: "Sri Lanka",
  npl: "Nepal",
  ken: "Kenya",
  gha: "Ghana",
  mar: "Morocco",
  dza: "Algeria",
  twn: "Taiwan",
  hkg: "Hong Kong",
  hrv: "Croatia",
  srb: "Serbia",
  svk: "Slovakia",
  svn: "Slovenia",
  bgr: "Bulgaria",
  ltu: "Lithuania",
  lva: "Latvia",
  est: "Estonia",
  isl: "Iceland",
  lux: "Luxembourg",
  qat: "Qatar",
  kwt: "Kuwait",
  omn: "Oman",
  bhr: "Bahrain",
  jor: "Jordan",
  lbn: "Lebanon",
  irq: "Iraq",
  uzb: "Uzbekistan",
  kaz: "Kazakhstan",
  ecu: "Ecuador",
  bol: "Bolivia",
  pry: "Paraguay",
  ury: "Uruguay",
  cri: "Costa Rica",
  pan: "Panama",
  gtm: "Guatemala",
  dom: "Dominican Republic",
  tun: "Tunisia",
  eth: "Ethiopia",
  tza: "Tanzania",
  uga: "Uganda",
  mmr: "Myanmar",
  khm: "Cambodia",
  zzz: "Unknown region",
};

/** Every ISO 3166 three-letter code and its two-letter one. */
const ISO2: Record<string, string> = Object.fromEntries(
  (
    "afg:AF ala:AX alb:AL dza:DZ asm:AS and:AD ago:AO aia:AI ata:AQ atg:AG arg:AR arm:AM abw:AW aus:AU aut:AT aze:AZ bhs:BS bhr:BH bgd:BD brb:BB " +
    "blr:BY bel:BE blz:BZ ben:BJ bmu:BM btn:BT bol:BO bes:BQ bih:BA bwa:BW bvt:BV bra:BR iot:IO brn:BN bgr:BG bfa:BF bdi:BI cpv:CV khm:KH cmr:CM " +
    "can:CA cym:KY caf:CF tcd:TD chl:CL chn:CN cxr:CX cck:CC col:CO com:KM cog:CG cod:CD cok:CK cri:CR civ:CI hrv:HR cub:CU cuw:CW cyp:CY cze:CZ " +
    "dnk:DK dji:DJ dma:DM dom:DO ecu:EC egy:EG slv:SV gnq:GQ eri:ER est:EE swz:SZ eth:ET flk:FK fro:FO fji:FJ fin:FI fra:FR guf:GF pyf:PF atf:TF " +
    "gab:GA gmb:GM geo:GE deu:DE gha:GH gib:GI grc:GR grl:GL grd:GD glp:GP gum:GU gtm:GT ggy:GG gin:GN gnb:GW guy:GY hti:HT hmd:HM vat:VA hnd:HN " +
    "hkg:HK hun:HU isl:IS ind:IN idn:ID irn:IR irq:IQ irl:IE imn:IM isr:IL ita:IT jam:JM jpn:JP jey:JE jor:JO kaz:KZ ken:KE kir:KI prk:KP kor:KR " +
    "kwt:KW kgz:KG lao:LA lva:LV lbn:LB lso:LS lbr:LR lby:LY lie:LI ltu:LT lux:LU mac:MO mdg:MG mwi:MW mys:MY mdv:MV mli:ML mlt:MT mhl:MH mtq:MQ " +
    "mrt:MR mus:MU myt:YT mex:MX fsm:FM mda:MD mco:MC mng:MN mne:ME msr:MS mar:MA moz:MZ mmr:MM nam:NA nru:NR npl:NP nld:NL ncl:NC nzl:NZ nic:NI " +
    "ner:NE nga:NG niu:NU nfk:NF mkd:MK mnp:MP nor:NO omn:OM pak:PK plw:PW pse:PS pan:PA png:PG pry:PY per:PE phl:PH pcn:PN pol:PL prt:PT pri:PR " +
    "qat:QA reu:RE rou:RO rus:RU rwa:RW blm:BL shn:SH kna:KN lca:LC maf:MF spm:PM vct:VC wsm:WS smr:SM stp:ST sau:SA sen:SN srb:RS syc:SC sle:SL " +
    "sgp:SG sxm:SX svk:SK svn:SI slb:SB som:SO zaf:ZA sgs:GS ssd:SS esp:ES lka:LK sdn:SD sur:SR sjm:SJ swe:SE che:CH syr:SY twn:TW tjk:TJ tza:TZ " +
    "tha:TH tls:TL tgo:TG tkl:TK ton:TO tto:TT tun:TN tur:TR tkm:TM tca:TC tuv:TV uga:UG ukr:UA are:AE gbr:GB usa:US umi:UM ury:UY uzb:UZ vut:VU " +
    "ven:VE vnm:VN vgb:VG vir:VI wlf:WF esh:EH yem:YE zmb:ZM zwe:ZW xkk:XK"
  )
    .split(" ")
    .map((pair) => pair.split(":")),
);

const ISO3: Record<string, string> = Object.fromEntries(Object.entries(ISO2).map(([three, two]) => [two, three]));

/** The two-letter code to show for a country, or null when it isn't one ("zzz"). */
export const countryCode = (code: string): string | null => ISO2[code.toLowerCase()] ?? null;

let regions: Intl.DisplayNames | null = null;

/** A country's name. The browser's own list covers the ones not named above, and the code is the last resort. */
export function countryName(code: string): string {
  const key = code.toLowerCase();
  if (COUNTRY_NAMES[key]) return COUNTRY_NAMES[key];
  const two = ISO2[key];
  if (two) {
    try {
      regions ??= new Intl.DisplayNames(["en"], { type: "region" });
      const name = regions.of(two);
      if (name && name !== two) return name;
    } catch {
      /* no list in this browser: the code below */
    }
  }
  return code.toUpperCase();
}

/**
 * The tile map: one tile per country, each roughly where it is on a map. Smaller countries and islands
 * have no tile, and are listed under the map when they have data.
 */
const GRID = [
  ".. .. .. .. GL .. IS .. NO SE FI .. .. .. .. .. .. .. .. .. .. ..",
  "CA .. .. .. .. .. IE GB .. DK EE LV .. .. .. RU .. .. .. .. .. ..",
  "US .. .. .. .. .. .. NL DE PL LT BY .. .. .. KZ KG .. MN .. .. ..",
  "MX .. CU BS .. .. .. BE LU CZ SK UA MD .. GE UZ TJ .. CN KP KR JP",
  "GT BZ JM HT DO PR PT FR CH AT HU RO .. AM AZ TM AF NP BT HK TW ..",
  "SV HN .. .. .. BB .. ES IT SI HR RS BG TR SY IR PK IN BD LA VN PH",
  ".. NI .. .. .. TT .. .. MT BA AL MK GR LB IQ KW .. LK MM TH KH ..",
  ".. CR PA CO VE GY .. MA DZ TN LY EG IL PS JO BH QA MV .. MY BN ..",
  ".. .. EC .. BR SR .. MR ML NE TD SD ER DJ SA AE .. .. .. SG ID PG",
  ".. .. PE BO PY .. SN GN BF BJ NG CF SS ET YE OM .. .. .. .. TL SB",
  ".. .. CL AR UY .. SL LR CI GH TG CM UG KE SO .. .. .. .. .. AU FJ",
  ".. .. .. .. .. .. .. .. .. .. GA CG CD RW TZ .. SC .. .. .. .. NZ",
  ".. .. .. .. .. .. .. .. .. .. .. AO ZM MW MZ .. MG .. .. .. .. ..",
  ".. .. .. .. .. .. .. .. .. .. .. NA BW ZW SZ .. MU .. .. .. .. ..",
  ".. .. .. .. .. .. .. .. .. .. .. .. ZA LS .. .. .. .. .. .. .. ..",
].map((line) => line.split(" "));

export const MAP_COLUMNS = GRID[0].length;
export const MAP_ROWS = GRID.length;

export interface MapTile {
  /** Two letters, shown on the tile. */
  code: string;
  /** Search Console's code, in lower case. */
  key: string;
  column: number;
  row: number;
}

export const MAP_TILES: readonly MapTile[] = GRID.flatMap((line, y) =>
  line.flatMap((code, x) => (code === ".." ? [] : [{ code, key: ISO3[code], column: x + 1, row: y + 1 }])),
);

/**
 * Splits the data into the countries with a tile and all the rest, most clicks first. Every row ends
 * up in exactly one of the two lists, so nothing drops out of the total.
 */
export function splitByTile(rows: readonly DimensionRow[]): { onMap: { tile: MapTile; row: DimensionRow }[]; others: DimensionRow[] } {
  const tiles = new Map(MAP_TILES.map((tile) => [tile.key, tile]));
  const onMap: { tile: MapTile; row: DimensionRow }[] = [];
  const others: DimensionRow[] = [];
  for (const row of [...rows].sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)) {
    const tile = tiles.get(String(row.key).toLowerCase());
    // A tile shows one row. A second row for the same country (there shouldn't be one) is listed below.
    if (tile) {
      tiles.delete(tile.key);
      onMap.push({ tile, row });
    } else others.push(row);
  }
  return { onMap, others };
}
