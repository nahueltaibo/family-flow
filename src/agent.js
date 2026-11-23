import { hashToken, newToken } from './auth.js';

const TOUCH_EVERY_MS = 60_000;

/**
 * What Claude can do through the API, named and described for it. A route
 * listed here is an action in the catalog, with its schema read from the route.
 */
export const CATALOG = {
  'GET /api/v1/agent/me': ['whoami', 'Who Claude is acting for, the family’s name and time zone, and today’s date and time. Call this first.'],
  'GET /api/v1/members': ['list_family', 'Everyone in the family, with their id, name and role (admin, parent or kid).'],
  'GET /api/v1/tasks': ['list_tasks', 'Tasks for one day (default today), with each task’s state, times and reward, and each person’s day types.'],
  'POST /api/v1/tasks': ['add_task', 'A one-off task for one person on one day. Times are HH:MM in the family’s time zone: shows at, and expires at (open until then, missed after). The reward is a number of stars.'],
  'DELETE /api/v1/tasks/:id': ['delete_task', 'Deletes a one-off task. Tasks from a routine can’t be deleted; change the routine or the day instead.'],
  'GET /api/v1/routines': ['list_routines', 'Routines: tasks that repeat on chosen day types (school, work, weekend, holiday) and weekdays (0 is Sunday), or run once on a date. kind is required (made for each person) or optional (on the kids’ job board).'],
  'POST /api/v1/routines': ['add_routine', 'A task for one or more people, or anyKid. Same times and reward as a task, plus dayTypes and optional weekdays, or a date to run once. kind optional puts it on the job board instead: claim one means one kid takes it, each means each kid can do it once, and requiredFirst (default true) keeps it locked until the kid’s required tasks are done.'],
  'PATCH /api/v1/routines/:id': ['update_routine', 'Changes a routine. Today’s untouched required tasks follow; ticked and taken ones keep their values.'],
  'DELETE /api/v1/routines/:id': ['delete_routine', 'Deletes a routine and today’s untouched or untaken tasks from it.'],
  'GET /api/v1/days': ['get_day_types', 'Day types for a date range (at most 62 days): the default for each date and any changes for everyone or one person.'],
  'PUT /api/v1/days/:date': ['set_day_type', 'Sets a date’s day types for everyone, or for one person with memberId. An empty list means nothing runs, like a sick day. With until, every weekday from date through until changes, like a school break.'],
  'DELETE /api/v1/days/:date': ['reset_day_type', 'Puts a date back to normal, for everyone or for one person with memberId. With until, every weekday through that date.'],
  'GET /api/v1/events': ['list_events', 'Calendar events between two dates (at most 62 days), including read-only ones from calendar links.'],
  'GET /api/v1/events/:id': ['get_event', 'One family event with its repeat rule.'],
  'POST /api/v1/events': ['add_event', 'A calendar event. memberIds empty means everyone. All-day events have no times. repeat is optional: freq daily, weekly (with byday like ["MO","WE"]), monthly or yearly, until a date.'],
  'PATCH /api/v1/events/:id': ['update_event', 'Changes a family event, and every repeat of it.'],
  'DELETE /api/v1/events/:id': ['delete_event', 'Deletes a family event. With date, removes only that day of a repeating event.'],
  'GET /api/v1/lists': ['list_lists', 'The family’s lists, like Shopping and To-do, with how many items are open.'],
  'GET /api/v1/lists/:id': ['get_list', 'One list’s items, open and ticked.'],
  'POST /api/v1/lists': ['add_list', 'A new list. kind is shopping, todo, packing or other.'],
  'POST /api/v1/lists/:id/items': ['add_list_item', 'Adds one item to a list. Text like "2 avocados" splits into a quantity and a name. Call once per item.'],
  'PATCH /api/v1/items/:id': ['update_list_item', 'Changes an item’s name, quantity or note, or ticks it with done.'],
  'DELETE /api/v1/items/:id': ['remove_list_item', 'Removes an item from its list.'],
  'GET /api/v1/weather': ['get_weather', 'Today’s weather, what to wear, an alert if any, and the forecast by day.'],
  'GET /api/v1/rewards/members/:id': ['get_rewards', 'One person’s stars, streak and recent history.'],
};

/** Collects each catalogued route's method, path and schema as it registers. */
export function registerCatalog(app) {
  const actions = [];
  app.decorate('actions', actions);
  app.decorate('internalAgents', new Map());
  app.addHook('onRoute', (route) => {
    const methods = [route.method].flat();
    for (const method of methods) {
      const entry = CATALOG[`${method} ${route.url}`];
      if (!entry) continue;
      actions.push({
        name: entry[0],
        description: entry[1],
        method,
        path: route.url,
        access: route.config.access,
        params: [...route.url.matchAll(/:(\w+)/g)].map((m) => m[1]),
        query: route.schema?.querystring ?? null,
        body: route.schema?.body ?? null,
      });
    }
  });
}

/** An agent token from an Authorization header, as the member it acts for. */
export function resolveAgent(app, request) {
  const header = request.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) return null;
  const internal = app.internalAgents.get(hashToken(header.slice(7).trim()));
  if (internal) return internal.agent ? internal : { ...internal, agent: { tokenId: 'app', memberId: internal.id, label: internal.name, asSelf: true } };
  const token = app.db.prepare('SELECT * FROM agent_tokens WHERE token_hash = ? AND revoked_at IS NULL').get(hashToken(header.slice(7).trim()));
  if (!token) return null;
  if (!token.last_used_at || app.now() - Date.parse(token.last_used_at) > TOUCH_EVERY_MS) {
    app.db.prepare('UPDATE agent_tokens SET last_used_at = ? WHERE id = ?').run(app.nowIso(), token.id);
  }
  if (token.member_id) {
    const member = app.db.prepare('SELECT * FROM members WHERE id = ?').get(token.member_id);
    if (!member) return null;
    return { ...member, agent: { tokenId: token.id, memberId: member.id, label: `Claude, for ${member.name}` } };
  }
  // On its own, Claude is a member of no one: it has an id for the log, and the "ai" role.
  return { id: `ai:${token.id}`, household_id: token.household_id, name: 'Claude', role: 'ai', color: '#9aa6aa', agent: { tokenId: token.id, memberId: null, label: 'Claude' } };
}

/**
 * Runs `fn` with a bearer token that acts as `identity` and exists only in this
 * process, for as long as `fn` runs. The mail agent calls the API this way.
 */
export async function withInternalAgent(app, identity, fn) {
  const token = `ffi_${newToken()}`;
  const key = hashToken(token);
  app.internalAgents.set(key, identity);
  try {
    return await fn(`Bearer ${token}`);
  } finally {
    app.internalAgents.delete(key);
  }
}
