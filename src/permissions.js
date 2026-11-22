/**
 * The one rule set. Every /api route names an access level in its config:
 * 'public', 'device' (a known, unrevoked device), or one of these actions.
 */
export const ACTIONS = {
  'session.own': ['admin', 'parent', 'kid'],
  'members.read': ['admin', 'parent', 'kid'],
  'members.manage': ['admin'],
  'devices.manage': ['admin'],
  'audit.read': ['admin', 'parent'],
  'tasks.read': ['admin', 'parent', 'kid'],
  // Ticking is limited to your own tasks inside the route.
  'tasks.complete': ['admin', 'parent', 'kid'],
  'tasks.manage': ['admin', 'parent'],
  'tasks.review': ['admin', 'parent'],
  'routines.manage': ['admin', 'parent'],
  'days.read': ['admin', 'parent', 'kid'],
  'days.manage': ['admin', 'parent'],
  // Kids read only their own inside the route.
  'rewards.read': ['admin', 'parent', 'kid'],
  'rewards.request': ['admin', 'parent', 'kid'],
  'rewards.manage': ['admin', 'parent'],
  'events.read': ['admin', 'parent', 'kid'],
  'events.manage': ['admin', 'parent'],
  'feeds.manage': ['admin', 'parent'],
  'weather.read': ['admin', 'parent', 'kid'],
  'household.manage': ['admin'],
  'lists.read': ['admin', 'parent', 'kid'],
  'lists.edit': ['admin', 'parent', 'kid'],
  'lists.manage': ['admin', 'parent'],
};

export function can(role, action) {
  return ACTIONS[action]?.includes(role) ?? false;
}

export function isKnownAccess(access) {
  return access === 'public' || access === 'device' || Object.hasOwn(ACTIONS, access);
}
