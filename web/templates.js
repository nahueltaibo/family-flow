// The setup wizard's first routines. Each task saves as its own required routine for the chosen kids.

export const TEMPLATE_STARS = 2;
const EVERY_DAY = ['school', 'work', 'weekend', 'holiday'];

export const TEMPLATES = [
  {
    id: 'morning', icon: '🌅', title: 'School morning', showAt: '07:00', expiresAt: '08:15', dayTypes: ['school'],
    tasks: [['👕', 'Get dressed'], ['🪥', 'Brush teeth'], ['🛏️', 'Make bed'], ['🎒', 'Pack school bag']],
  },
  {
    id: 'after-school', icon: '🎒', title: 'After school', showAt: '15:30', expiresAt: '18:00', dayTypes: ['school'],
    tasks: [['🎒', 'Unpack school bag'], ['📚', 'Homework'], ['📖', 'Read for 20 minutes']],
  },
  {
    id: 'bedtime', icon: '🌙', title: 'Bedtime', showAt: '19:00', expiresAt: '20:30', dayTypes: EVERY_DAY,
    tasks: [['🧸', 'Tidy room'], ['🛌', 'Put on pyjamas'], ['🪥', 'Brush teeth']],
  },
];

export const DAY_TYPE_NAMES = { school: 'School days', work: 'Work days', weekend: 'Weekends', holiday: 'Holidays' };

/** "School days", "Every day", or the day types joined in plain words. */
export function daysText(dayTypes) {
  if (EVERY_DAY.every((d) => dayTypes.includes(d))) return 'Every day';
  const names = EVERY_DAY.filter((d) => dayTypes.includes(d)).map((d) => DAY_TYPE_NAMES[d]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? 'No days';
}

/** What's wrong with the picks, or null. */
export function templateProblem({ titles, memberIds, showAt, expiresAt, dayTypes }) {
  if (!memberIds.length) return 'Pick who it’s for.';
  if (!titles.length) return 'Keep at least one task.';
  if (!dayTypes.length) return 'Pick at least one kind of day.';
  if (!showAt || !expiresAt || showAt > expiresAt) return 'Shows from has to come before Closes at.';
  return null;
}

/** The POST /routines bodies for a template's chosen tasks, in the template's order. */
export function routineBodies(template, { titles, memberIds, showAt, expiresAt, dayTypes }) {
  return template.tasks.filter(([, title]) => titles.includes(title)).map(([icon, title]) => ({
    title, icon, kind: 'required', memberIds, dayTypes, showAt, expiresAt, reward: { amount: TEMPLATE_STARS },
  }));
}
