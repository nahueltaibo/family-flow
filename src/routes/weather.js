import { recordAudit } from '../audit.js';
import { refreshWeather } from '../calendar.js';
import { todayFor } from '../tasks.js';
import { searchPlaces, summarize } from '../weather.js';

const locationBody = {
  type: 'object', required: ['name', 'latitude', 'longitude'], additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 120 },
    latitude: { type: 'number', minimum: -90, maximum: 90 },
    longitude: { type: 'number', minimum: -180, maximum: 180 },
  },
};
const searchQuery = { type: 'object', required: ['q'], additionalProperties: false, properties: { q: { type: 'string', minLength: 2, maxLength: 80 } } };

export default async function weatherRoutes(app) {
  const { db } = app;

  app.get('/api/v1/weather', { config: { access: 'weather.read' } }, async (request) => {
    const householdId = request.member.household_id;
    const h = db.prepare('SELECT location_name FROM households WHERE id = ?').get(householdId);
    const row = db.prepare('SELECT * FROM weather WHERE household_id = ?').get(householdId);
    if (!row) return { location: h.location_name, updatedAt: null, days: {}, wear: null, alert: null };
    return { location: h.location_name, updatedAt: row.fetched_at, ...summarize(JSON.parse(row.data), todayFor(app, householdId)) };
  });

  app.get('/api/v1/places', { config: { access: 'household.manage' }, schema: { querystring: searchQuery } }, async (request, reply) => {
    try {
      return { places: await searchPlaces(app.net.fetch, request.query.q) };
    } catch (err) {
      return reply.code(502).send({ error: `Couldn’t search places right now (${err.message}).` });
    }
  });

  app.put('/api/v1/household/location', { config: { access: 'household.manage' }, schema: { body: locationBody } }, async (request) => {
    const householdId = request.member.household_id;
    const { name, latitude, longitude } = request.body;
    db.prepare('UPDATE households SET location_name = ?, latitude = ?, longitude = ? WHERE id = ?').run(name.trim(), latitude, longitude, householdId);
    db.prepare('DELETE FROM weather WHERE household_id = ?').run(householdId);
    recordAudit(app, householdId, { member: request.member, action: 'household.location', target: null, detail: { name: name.trim() } });
    const household = db.prepare('SELECT * FROM households WHERE id = ?').get(householdId);
    const result = await refreshWeather(app, household);
    return { location: name.trim(), weather: result.ok };
  });
}
