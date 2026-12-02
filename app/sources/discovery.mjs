// @ts-check
// Source discovery per target country: the workspace profile names one or more
// countries, and each country without enough boards gets a discovery task that
// researches national job boards and adds the ones it verified. A discovered
// board is an ordinary source: its trial learns the search before any scan.
// This module is also bundled into the renderer; keep it free of app imports.

export const COUNTRY_LIMIT = 10;
// Boards one discovery task may add for its country, and in the workspace.
export const DISCOVERY_PER_COUNTRY = 5;
// A finished discovery is repeated after this long, so new boards are found.
export const DISCOVERY_REFRESH_MS = 30 * 24 * 3600000;
// Discovery tasks running at once in one workspace, so scans keep workers.
export const DISCOVERY_CONCURRENCY = 2;
export const DISCOVERY_OPERATION = 'discover_sources';

// ISO 3166-1 alpha-2 codes of current countries and territories. The app saves
// codes (recipes fill {country} with them); people see names and flags.
const ISO_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR ' +
  'BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ ' +
  'EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW ' +
  'GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY ' +
  'KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV ' +
  'MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY ' +
  'QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG ' +
  'TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ' +
  'ZM ZW'
).split(' ');
const regionNames = new Intl.DisplayNames(['en'], {type: 'region'});
export const countryName = (code) => {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
};
// The flag emoji: the two regional indicator letters of the code.
export const countryFlag = (code) =>
  /^[A-Z]{2}$/.test(code)
    ? String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65))
    : '';
export const COUNTRIES = ISO_CODES.map((code) => ({
  code,
  name: countryName(code),
  flag: countryFlag(code),
})).sort((x, y) => x.name.localeCompare(y.name, 'en'));

const folded = (text) =>
  String(text)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    // "Bosnia & Herzegovina" and "Bosnia and Herzegovina" match.
    .replace(/\band\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
// Names people commonly write besides the English short name.
const ALIASES = {
  uk: 'GB',
  'great britain': 'GB',
  britain: 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  usa: 'US',
  us: 'US',
  america: 'US',
  'united states of america': 'US',
  holland: 'NL',
  'the netherlands': 'NL',
  turkey: 'TR',
  'czech republic': 'CZ',
  korea: 'KR',
  'republic of korea': 'KR',
  uae: 'AE',
  emirates: 'AE',
  russia: 'RU',
  'ivory coast': 'CI',
  swiss: 'CH',
  deutschland: 'DE',
  espana: 'ES',
  sverige: 'SE',
  danmark: 'DK',
  norge: 'NO',
  suomi: 'FI',
  osterreich: 'AT',
  schweiz: 'CH',
  turkiye: 'TR',
  nederland: 'NL',
  polska: 'PL',
  italia: 'IT',
};
/** @type {Map<string, string>} */
const BY_NAME = new Map();
for (const {code, name} of COUNTRIES) BY_NAME.set(folded(name), code);
for (const [alias, code] of Object.entries(ALIASES)) BY_NAME.set(alias, code);

// One country written as a code ("se") or a name ("Sweden", "Türkiye", "UK").
export function countryCode(text) {
  const raw = String(text ?? '').trim();
  if (/^[A-Za-z]{2}$/.test(raw) && ISO_CODES.includes(raw.toUpperCase())) return raw.toUpperCase();
  return BY_NAME.get(folded(raw)) ?? null;
}

// "Sweden, es; Germany" → ['SE', 'ES', 'DE']. Countries are separated by
// commas, semicolons, slashes or line breaks; a lone line of codes may also be
// separated by spaces ("SE ES"). Throws on a part that is not a country.
export function parseCountries(value, label = 'Countries') {
  const text = String(value ?? '').trim();
  if (!text) return [];
  // "Sweden and Spain" splits at "and"; "Bosnia and Herzegovina" stays one.
  let parts = text
    .split(/\s*[,;/\n]\s*/)
    .filter(Boolean)
    .flatMap((part) =>
      countryCode(part) ? [part] : part.split(/\s+(?:and|&)\s+|\s*&\s*/i).filter(Boolean),
    )
    .map((part) => part.replace(/^and\s+/i, '').trim())
    .filter(Boolean);
  // "SE ES DE": spaces between codes only.
  if (parts.length === 1 && !countryCode(parts[0]) && /^[A-Za-z]{2}(\s+[A-Za-z]{2})+$/.test(text))
    parts = text.split(/\s+/);
  const codes = parts.map(countryCode),
    invalid = parts.filter((_, i) => !codes[i]);
  if (invalid.length)
    throw Error(
      `${label}: countries separated by commas, as names or two-letter codes (for example "Sweden, Spain"); not a country: ${invalid.join(', ')}`,
    );
  const unique = [...new Set(codes)];
  if (unique.length > COUNTRY_LIMIT) throw Error(`${label}: at most ${COUNTRY_LIMIT} countries`);
  return unique;
}
// The saved form of a country list: codes separated by commas.
export const formatCountries = (codes) => codes.join(', ');
// How people see a country: flag and name.
export const countryLabel = (code) => `${countryFlag(code)} ${countryName(code)}`.trim();

// The main target country first, then the further ones. Invalid saved text
// (written before validation) counts as no country instead of failing.
export function targetCountries(criteria = {}) {
  const safe = (value) => {
    try {
      return parseCountries(value);
    } catch {
      return [];
    }
  };
  return [
    ...new Set([...safe(criteria.country).slice(0, 1), ...safe(criteria.other_countries)]),
  ].slice(0, COUNTRY_LIMIT);
}

export const discoveryState = (a, country) => a.sourceDiscovery?.[country] ?? null;

// Countries whose discovery has not run, failed, or is older than the refresh
// window. active holds the countries with a pending or running discovery task:
// the queue, not the saved status, says what is under way, so a task the app
// cancelled or lost in a restart is due again.
export function countriesNeedingDiscovery(a, now = Date.now(), active = new Set()) {
  return targetCountries(a.criteria).filter((country) => {
    if (active.has(country)) return false;
    const state = discoveryState(a, country);
    if (!state || ['queued', 'running'].includes(state.status)) return true;
    if (state.status === 'failed') return now - (state.at ?? 0) > 6 * 3600000;
    return now - (state.at ?? 0) > DISCOVERY_REFRESH_MS;
  });
}

// The template's ready sources serving a country, enabled in the template.
export const catalogSourcesFor = (defaultSources = [], country) =>
  defaultSources.filter((s) => s.enabled !== false && s.countries?.includes(country));

export function discoveryPrompt(code, {found = [], limit = DISCOVERY_PER_COUNTRY} = {}) {
  const country = `${countryName(code)} (${code})`;
  return (
    `Read AGENTS.md and get_automation_context. This is a source discovery task for ${country}. ` +
    'Read criteria (target roles, languages, work modes, location) and the saved sources first. ' +
    `Find up to ${limit} job boards that list current vacancies in ${country} for the target roles and are not already saved (compare sites, not addresses): ` +
    "the country's public employment service, the leading national job boards, and large national aggregators or specialist boards for the target field. " +
    'Start with research_automation_source on a public web search results address built from the country, the target role and words such as "job board"; follow observed links. ' +
    'Verify every board before adding it: open its search results for one target role in that country and confirm the page shows current listings. ' +
    'Skip boards that show no listings without an account, ask for payment, only redirect to boards already saved, or serve a single employer. ' +
    `Add each verified board with add_discovered_source (country "${code}"), using the results or search page address you observed and one sentence on why it fits. ` +
    'Never enter personal data, create accounts, or apply. ' +
    (found.length ? `Earlier discovery already added: ${found.join(', ')}. ` : '') +
    'When finished, or when research is blocked, call finish_automation_run with a one-sentence summary of what was added or why nothing was.'
  );
}
