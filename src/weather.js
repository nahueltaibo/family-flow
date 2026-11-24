/**
 * Daily weather, what to wear, and one alert, from Open-Meteo (no API key).
 * The rules are plain thresholds on the forecast, as pure functions over its JSON.
 */
const API = 'https://api.open-meteo.com/v1/forecast';
const GEOCODE = 'https://geocoding-api.open-meteo.com/v1/search';

// Hours people are out and about; rain timing and what to wear only look at these.
const DAY_START = 7;
const DAY_END = 22;
const WET_PROBABILITY = 50;
const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);
const SHOWER_CODES = new Set([80, 81, 82]);
const FREEZING_CODES = new Set([56, 57, 66, 67]);
const STORM_CODES = new Set([95, 96, 99]);

export const FORECAST_DAYS = 10;

export async function fetchForecast(fetchImpl, { latitude, longitude, timezone }) {
  const params = new URLSearchParams({
    latitude, longitude, timezone, forecast_days: String(FORECAST_DAYS + 1),
    current: 'temperature_2m',
    hourly: 'temperature_2m,apparent_temperature,precipitation_probability,weather_code',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,uv_index_max,snowfall_sum,wind_gusts_10m_max',
  });
  const res = await fetchImpl(`${API}?${params}`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Open-Meteo answered ${res.status}`);
  return res.json();
}

export async function searchPlaces(fetchImpl, query) {
  const params = new URLSearchParams({ name: query, count: '6', language: 'en', format: 'json' });
  const res = await fetchImpl(`${GEOCODE}?${params}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Place search answered ${res.status}`);
  const body = await res.json();
  return (body.results ?? []).map((p) => ({
    name: [p.name, p.admin1, p.country].filter(Boolean).join(', '),
    countryCode: p.country_code ?? null,
    admin1: p.admin1 ?? null,
    latitude: p.latitude,
    longitude: p.longitude,
    timezone: p.timezone,
  }));
}

const deg = (t) => `${Math.round(t) < 0 ? '−' : ''}${Math.abs(Math.round(t))}°`;

export function kind(code) {
  if (STORM_CODES.has(code)) return 'storm';
  if (SNOW_CODES.has(code)) return 'snow';
  if (code >= 51) return 'rain';
  if (code === 2) return 'partly';
  if (code === 0 || code === 1) return 'sun';
  return 'cloud';
}

export function label(code) {
  if (code === 0) return 'Sunny';
  if (code === 1) return 'Mostly sunny';
  if (code === 2) return 'Partly cloudy';
  if (code === 45 || code === 48) return 'Foggy';
  if (FREEZING_CODES.has(code)) return 'Freezing rain';
  if (code >= 51 && code <= 55) return 'Drizzle';
  if (code >= 61 && code <= 65) return 'Rain';
  if (code === 85 || code === 86) return 'Snow showers';
  if (SNOW_CODES.has(code)) return 'Snow';
  if (SHOWER_CODES.has(code)) return 'Showers';
  if (STORM_CODES.has(code)) return 'Thunderstorms';
  return 'Cloudy';
}

function clock(hour) {
  if (hour % 24 === 0) return 'midnight';
  if (hour === 12) return 'noon';
  return `${hour % 12 || 12} ${hour >= 12 ? 'PM' : 'AM'}`;
}

/** Indexes Open-Meteo's parallel arrays by date and hour. Times are local to the household. */
function index(raw) {
  const h = raw.hourly;
  const hours = h.time.map((t, i) => ({
    date: t.slice(0, 10), hour: Number(t.slice(11, 13)), time: t,
    temp: h.temperature_2m[i], feels: h.apparent_temperature[i], pop: h.precipitation_probability[i] ?? 0, code: h.weather_code[i],
  }));
  const d = raw.daily;
  const days = Object.fromEntries(d.time.map((t, i) => [t, {
    code: d.weather_code[i], hi: d.temperature_2m_max[i], lo: d.temperature_2m_min[i],
    uv: d.uv_index_max[i] ?? 0, snow: d.snowfall_sum[i] ?? 0, gusts: d.wind_gusts_10m_max[i] ?? 0,
  }]));
  const daytime = (date) => hours.filter((x) => x.date === date && x.hour >= DAY_START && x.hour < DAY_END);
  const tonightLow = (date) => {
    const start = hours.findIndex((x) => x.date === date && x.hour === 18);
    const night = start < 0 ? [] : hours.slice(start, start + 14).map((x) => x.temp);
    return night.length ? Math.min(...night) : days[date].lo;
  };
  return { raw, hours, days, daytime, tonightLow };
}

/** "Rain until noon", "Showers after 4 PM", or null when the day stays dry. */
export function precipPhrase(hours) {
  const wet = hours.filter((x) => x.pop >= WET_PROBABILITY);
  if (!wet.length) return null;
  const codes = new Set(wet.map((x) => x.code));
  const noun = [...codes].some((c) => SNOW_CODES.has(c)) ? 'Snow' : [...codes].some((c) => SHOWER_CODES.has(c)) ? 'Showers' : 'Rain';
  const first = wet[0].hour;
  const last = wet.at(-1).hour + 1;
  if (first <= DAY_START + 1 && last >= DAY_END - 1) return `${noun} all day`;
  if (first <= DAY_START + 1) return `${noun} until ${clock(last)}`;
  if (last >= DAY_END - 1) return `${noun} after ${clock(first)}`;
  return `${noun} ${clock(first)}–${clock(last)}`;
}

function wear(fc, today) {
  const hours = fc.daytime(today);
  const d = fc.days[today];
  if (!hours.length || !d) return null;
  const coldest = Math.min(...hours.map((x) => x.feels));
  const warmest = Math.max(...hours.map((x) => x.feels));
  let rain = precipPhrase(hours);
  let items;
  if (coldest <= -15) items = ['Winter coat', 'hat + mitts'];
  else if (coldest <= 5) items = ['Winter coat', 'hat'];
  else if (coldest <= 15) items = ['Light jacket'];
  else if (coldest <= 18 || warmest <= 20) items = ['Sweater or hoodie'];
  else if (warmest >= 25) items = ['Shorts + T-shirt'];
  else items = ['T-shirt'];

  // A drizzly day may have no single wet hour, so the day's own forecast counts too.
  const rainyDay = ['rain', 'storm'].includes(kind(d.code));
  if (rain?.startsWith('Snow')) items.push('boots');
  else if (rain || rainyDay) items.push('umbrella');
  if (d.uv >= 6) items.push('sunscreen');

  const now = fc.raw.current?.temperature_2m ?? hours[0].temp;
  rain = rain ?? (rainyDay ? `${label(d.code)} possible` : 'Dry all day');
  return { title: items.slice(0, 3).join(' + '), detail: `${deg(now)} now, ${deg(fc.tonightLow(today))} tonight · ${rain[0].toLowerCase()}${rain.slice(1)}` };
}

function alert(fc, today) {
  const d = fc.days[today];
  const hours = fc.daytime(today);
  if (!d || !hours.length) return null;
  const low = fc.tonightLow(today);
  const feelsMin = Math.min(...hours.map((x) => x.feels));
  const feelsMax = Math.max(...hours.map((x) => x.feels));
  if (STORM_CODES.has(d.code)) return { title: 'Thunderstorms today', detail: 'Stay indoors when you hear thunder' };
  if (FREEZING_CODES.has(d.code)) return { title: 'Freezing rain', detail: 'Roads and sidewalks may be icy' };
  if (d.snow >= 5) return { title: 'Snow today', detail: `Up to ${Math.round(d.snow)} cm · allow extra travel time` };
  if (feelsMin <= -25) return { title: 'Extreme cold', detail: `Feels like ${deg(feelsMin)} · limit time outside` };
  if (feelsMax >= 32) return { title: 'Heat warning', detail: `Feels like ${deg(feelsMax)} · drink water, find shade` };
  if (d.gusts >= 70) return { title: 'High winds', detail: `Gusts to ${Math.round(d.gusts)} km/h · secure loose items` };
  // Only in shoulder seasons: in deep winter every night freezes and the alert would be noise.
  if (low <= 0 && d.hi >= 5) return { title: 'Frost tonight', detail: `Low of ${deg(low)} · cover the planters` };
  return null;
}

/**
 * The shape the app shows: per-day summaries, the temperature now, today's what-to-wear,
 * one alert, and tomorrow's what-to-wear for the evening.
 */
export function summarize(raw, today) {
  const fc = index(raw);
  const days = {};
  for (const [date, d] of Object.entries(fc.days)) {
    if (date < today) continue;
    days[date] = { kind: kind(d.code), hi: Math.round(d.hi), lo: Math.round(d.lo), text: precipPhrase(fc.daytime(date)) ?? label(d.code) };
  }
  const tomorrow = Object.keys(fc.days).find((date) => date > today);
  return {
    days,
    current: raw.current?.temperature_2m ?? null,
    wear: wear(fc, today),
    alert: alert(fc, today),
    tomorrowWear: (tomorrow && wear(fc, tomorrow)?.title) ?? null,
  };
}
