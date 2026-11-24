/**
 * The one rule set. Every /api route names an access level in its config:
 * 'public', 'device' (a known, unrevoked device), or one of these actions.
 */
// 'screen' is anyone at an approved shared screen with no PIN: read the family, add to lists.
// A wall display has role 'display', in none of these: it reads only /api/v1/display.
export const ACTIONS = {
  'session.own': ['admin', 'parent', 'kid'],
  'members.read': ['admin', 'parent', 'kid', 'screen'],
  'members.manage': ['admin'],
  'devices.manage': ['admin'],
  'audit.read': ['admin', 'parent'],
  'tasks.read': ['admin', 'parent', 'kid', 'screen'],
  // Ticking is limited to your own tasks inside the route.
  'tasks.complete': ['admin', 'parent', 'kid'],
  'tasks.manage': ['admin', 'parent'],
  'tasks.review': ['admin', 'parent'],
  'routines.manage': ['admin', 'parent'],
  'days.read': ['admin', 'parent', 'kid', 'screen'],
  'days.manage': ['admin', 'parent'],
  // Kids read only their own inside the route.
  'rewards.read': ['admin', 'parent', 'kid'],
  'rewards.request': ['admin', 'parent', 'kid'],
  'rewards.manage': ['admin', 'parent'],
  'events.read': ['admin', 'parent', 'kid', 'screen'],
  'events.manage': ['admin', 'parent'],
  'feeds.manage': ['admin', 'parent'],
  'weather.read': ['admin', 'parent', 'kid', 'screen'],
  'household.manage': ['admin'],
  'actions.read': ['admin', 'parent', 'kid'],
  'agent.tokens': ['admin', 'parent'],
  'mail.read': ['admin', 'parent'],
  'ai.usage': ['admin', 'parent'],
  'ai.manage': ['admin'],
  'lists.read': ['admin', 'parent', 'kid', 'screen'],
  'lists.edit': ['admin', 'parent', 'kid', 'screen'],
  'lists.manage': ['admin', 'parent'],
};

// Acting for a member, Claude gets that member's permissions, limited to these.
// Never ticking tasks, approving, rewards, people, devices or calendar links.
export const AI_FOR_MEMBER = new Set([
  'actions.read', 'members.read', 'tasks.read', 'tasks.manage', 'routines.manage', 'days.read', 'days.manage',
  'events.read', 'events.manage', 'lists.read', 'lists.edit', 'lists.manage', 'weather.read', 'rewards.read',
]);
// On its own, as for mail with no verified sender: events, one-off tasks and list items.
export const AI_ON_ITS_OWN = new Set([
  'actions.read', 'members.read', 'tasks.read', 'tasks.manage', 'days.read', 'events.read', 'events.manage',
  'lists.read', 'lists.edit', 'weather.read',
]);

export function can(role, action) {
  return ACTIONS[action]?.includes(role) ?? false;
}

/** `member` is the caller as auth resolved it; an agent token adds `member.agent`. */
export function allowed(member, action) {
  if (!member.agent || member.agent.asSelf) return can(member.role, action);
  if (!member.agent.memberId) return AI_ON_ITS_OWN.has(action);
  return AI_FOR_MEMBER.has(action) && can(member.role, action);
}

export function isKnownAccess(access) {
  return access === 'public' || access === 'device' || Object.hasOwn(ACTIONS, access);
}
