/**
 * Public holidays by region, as a calendar feed the server keeps for the family.
 * Canada uses canada-holidays.ca's per-province file; the US uses Google's
 * public holiday calendar, kept to the holidays of one state.
 */
const PROVINCES = {
  AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador',
  NS: 'Nova Scotia', NT: 'Northwest Territories', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island',
  QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon',
};
const STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};
const COUNTRIES = { CA: { name: 'Canada', regions: PROVINCES }, US: { name: 'United States', regions: STATES } };

export const HOLIDAY_COLOR = '#e8a33d';
const GOOGLE_US = 'https://calendar.google.com/calendar/ical/en.usa%23holiday%40group.v.calendar.google.com/public/basic.ics';

/** Every region the app has holidays for, like { code: 'CA-ON', name: 'Ontario, Canada' }. */
export const REGIONS = Object.entries(COUNTRIES).flatMap(([country, c]) =>
  Object.entries(c.regions).map(([code, name]) => ({ code: `${country}-${code}`, name: `${name}, ${c.name}` })));

export const regionName = (region) => REGIONS.find((r) => r.code === region)?.name ?? null;

/** A geocoder's country code and first-level area, like ('CA', 'Ontario'), as a region code, or null. */
export function regionFor(countryCode, admin1) {
  const country = COUNTRIES[countryCode?.toUpperCase()];
  if (!country || !admin1) return null;
  const code = Object.keys(country.regions).find((k) => country.regions[k].toLowerCase() === admin1.trim().toLowerCase());
  return code ? `${countryCode.toUpperCase()}-${code}` : null;
}

/** "Toronto, Ontario, Canada", as the weather town is stored, as a region code, or null. */
export function regionFromPlaceName(name) {
  const parts = (name ?? '').split(',').map((p) => p.trim());
  if (parts.length < 2) return null;
  const countryName = parts.at(-1).toLowerCase();
  const countryCode = Object.keys(COUNTRIES).find((k) => COUNTRIES[k].name.toLowerCase() === countryName);
  return countryCode ? regionFor(countryCode, parts.at(-2)) : null;
}

/** Where one region's holidays come from, and which of that file's events count. */
export function holidaySource(region) {
  const [country, code] = (region ?? '').split('-');
  const area = COUNTRIES[country]?.regions[code];
  if (!area) return null;
  if (country === 'CA') return { url: `https://canada-holidays.ca/ics/${code}`, name: `${area} holidays`, keep: () => true };
  // Google marks a state's own holidays "Public holiday in <states>" and national ones "Public holiday".
  return {
    url: GOOGLE_US,
    name: `${area} holidays`,
    keep: (o) => {
      const first = (o.description ?? '').split('\n')[0].trim();
      if (first === 'Public holiday') return true;
      if (!first.startsWith('Public holiday in ')) return false;
      return first.slice('Public holiday in '.length).split(/,\s*|\s+and\s+/).includes(area);
    },
  };
}
