import { todayFor } from '../tasks.js';
import { upcoming } from '../upcoming.js';

const query = { type: 'object', additionalProperties: false, properties: { days: { type: 'integer', minimum: 1, maximum: 120 } } };

export default async function upcomingRoutes(app) {
  app.get('/api/v1/upcoming', { config: { access: 'tasks.read' }, schema: { querystring: query } }, async (request) => {
    const householdId = request.member.household_id;
    return { items: upcoming(app, householdId, todayFor(app, householdId), request.query.days ?? 60) };
  });
}
