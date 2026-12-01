import { recordAudit } from '../audit.js';
import { WALL_IDLE_CHOICES } from '../auth.js';
import { refreshWeather, setHolidayRegion } from '../calendar.js';
import { regionFor, regionFromPlaceName } from '../holidays.js';
import { todayFor } from '../tasks.js';
import { searchPlaces, summarize } from '../weather.js';

const locationBody = {
  type: 'object', required: ['name', 'latitude', 'longitude'], additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 120 },
    latitude: { type: 'number', minimum: -90, maximum: 90 },
    longitude: { type: 'number', minimum: -180, maximum: 180 },
    countryCode: { type: ['string', 'null'], maxLength: 2 },
    admin1: { type: ['string', 'null'], maxLength: 80 },
  },
};
const nightBody = {
  type: 'object', required: ['nightStart', 'nightEnd'], additionalProperties: false,
  properties: { nightStart: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }, nightEnd: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' } },
};
const screensBody = {
  type: 'object', required: ['offStart', 'offEnd', 'idleSeconds'], additionalProperties: false,
  properties: {
    offStart: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
    offEnd: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
    idleSeconds: { enum: WALL_IDLE_CHOICES },
  },
};
const searchQuery = { type: 'object', required: ['q'], additionalProperties: false, properties: { q: { type: 'string', minLength: 2, maxLength: 80 } } };

export default async function weatherRoutes(app) {
  const { db } = app;

  app.get('/api/v1/weather', { config: { access: 'weather.read' } }, async (request) => {
    const householdId = request.member.household_id;
    const h = db.prepare('SELECT location_name FROM households WHERE id = ?').get(householdId);
    const row = db.prepare('SELECT * FROM weather WHERE household_id = ?').get(householdId);
    if (!row) return { location: h.location_name, updatedAt: null, days: {}, current: null, wear: null, alert: null, tomorrowWear: null };
    return { location: h.location_name, updatedAt: row.fetched_at, ...summarize(JSON.parse(row.data), todayFor(app, householdId)) };
  });

  app.get('/api/v1/places', { config: { access: 'household.manage' }, schema: { querystring: searchQuery } }, async (request, reply) => {
    try {
      return { places: await searchPlaces(app.net.fetch, request.query.q) };
    } catch (err) {
      return reply.code(502).send({ error: `Couldn’t search places right now (${err.message}).` });
    }
  });

  app.put('/api/v1/household/night', { config: { access: 'household.manage' }, schema: { body: nightBody } }, async (request) => {
    const { nightStart, nightEnd } = request.body;
    db.prepare('UPDATE households SET night_start = ?, night_end = ? WHERE id = ?').run(nightStart, nightEnd, request.member.household_id);
    recordAudit(app, request.member.household_id, { member: request.member, action: 'household.night', target: null, detail: { nightStart, nightEnd } });
    app.events.publish('device.changed', { householdId: request.member.household_id });
    return { nightStart, nightEnd };
  });

  // When shared screens go black, and how long a kid's session there lasts without a touch.
  app.put('/api/v1/household/screens', { config: { access: 'household.manage' }, schema: { body: screensBody } }, async (request) => {
    const { offStart, offEnd, idleSeconds } = request.body;
    const householdId = request.member.household_id;
    db.prepare('UPDATE households SET screens_off_start = ?, screens_off_end = ?, wall_idle_seconds = ? WHERE id = ?').run(offStart, offEnd, idleSeconds, householdId);
    recordAudit(app, householdId, { member: request.member, action: 'household.screens', target: null, detail: { offStart, offEnd, idleSeconds } });
    app.events.publish('device.changed', { householdId });
    return { offStart, offEnd, idleSeconds };
  });

  app.put('/api/v1/household/location', { config: { access: 'household.manage' }, schema: { body: locationBody } }, async (request) => {
    const householdId = request.member.household_id;
    const { name, latitude, longitude, countryCode, admin1 } = request.body;
    db.prepare('UPDATE households SET location_name = ?, latitude = ?, longitude = ? WHERE id = ?').run(name.trim(), latitude, longitude, householdId);
    db.prepare('DELETE FROM weather WHERE household_id = ?').run(householdId);
    recordAudit(app, householdId, { member: request.member, action: 'household.location', target: null, detail: { name: name.trim() } });
    const household = db.prepare('SELECT * FROM households WHERE id = ?').get(householdId);
    const result = await refreshWeather(app, household);
    // A new town brings its own holidays; an admin can pick another region after.
    await setHolidayRegion(app, householdId, regionFor(countryCode, admin1) ?? regionFromPlaceName(name));
    return { location: name.trim(), weather: result.ok };
  });
}
