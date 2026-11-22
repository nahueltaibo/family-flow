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
};

export function can(role, action) {
  return ACTIONS[action]?.includes(role) ?? false;
}

export function isKnownAccess(access) {
  return access === 'public' || access === 'device' || Object.hasOwn(ACTIONS, access);
}
