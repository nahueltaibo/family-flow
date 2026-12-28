import { h } from './dom.js';

// Step text names buttons and fields exactly as the app shows them, so a reader can find them.
const SETTINGS = 'Settings (on a phone, More › Settings)';

/** Help pages, one per common job. `roles` says who sees each one. */
export const HELP_PAGES = [
  {
    key: 'add-someone', group: 'start', emoji: '👨‍👩‍👧', roles: ['admin'],
    title: 'Add someone to the family',
    line: 'A parent, a kid, or a grandparent who helps.',
    steps: [
      `Open ${SETTINGS} › Family.`,
      'Tap Add someone.',
      'Type their name, and pick a Role: Admin, Parent or Kid. Only an admin sees Settings.',
      'Pick a colour, and a 4-digit PIN they’ll remember.',
      'Tap Add.',
    ],
    tips: ['To change a name, colour or PIN later, tap Edit on their card.'],
  },
  {
    key: 'add-device', group: 'start', emoji: '📱', roles: ['admin'],
    title: 'Add a tablet or phone',
    line: 'Pair a kid’s tablet or a parent’s phone with a 6-digit code.',
    steps: [
      'On the new device, open the family’s Family Flow address in the browser.',
      'Type a name for the device, like “Maya’s tablet”, and tap Ask to join. It shows a 6-digit code.',
      `On your own device, open ${SETTINGS} › Devices, and tap Add a device.`,
      'Type the code, tick who uses the device, and tap Approve.',
      'On the new device, the person taps their name and taps in their PIN.',
    ],
    tips: [
      'A code works for 15 minutes. After that, the new device shows Get a new code.',
      'On a phone or tablet, add Family Flow to the home screen from the browser’s share menu, so it opens like an app.',
    ],
  },
  {
    key: 'family-screen', group: 'start', emoji: '🖥️', roles: ['admin'],
    title: 'Set up a shared screen',
    line: 'A screen in the kitchen or hall where everyone sees the day.',
    steps: [
      'On the shared screen, open the family’s Family Flow address with /display at the end. It shows a 6-digit code.',
      `On your device, open ${SETTINGS} › Devices › Add a device, and type the code.`,
      'Tick A shared screen instead of a person, and tap Approve.',
      'A kid taps their name there, types their PIN, and gets their own screen for a short while.',
    ],
    tips: ['Tick Read-only too for a screen nobody touches. It shows the day and takes no PIN.'],
  },
  {
    key: 'add-task', group: 'day', emoji: '✅', roles: ['admin', 'parent'],
    title: 'Add a task for today',
    line: 'A one-off job, like “Feed the fish”.',
    steps: [
      'On Today, tap Add a task.',
      'Type What, and pick Who.',
      'Set Shows at and Gone at: the task shows from the first time and goes away at the second.',
      'Set the Stars it earns.',
      'Tick Needs your OK if you want to check it before the stars land.',
      'Tap Save task.',
    ],
  },
  {
    key: 'add-routine', group: 'day', emoji: '🔁', roles: ['admin', 'parent'],
    title: 'Add a routine',
    line: 'A task that repeats, like “Brush teeth” every morning.',
    steps: [
      'Open Routines, and tap Add a task. It starts as Repeats.',
      'Type What, and pick Who.',
      'Pick the Day types it runs on: School, Work, Weekend, Holiday.',
      'Set Shows at, Gone at and the stars, and tap Save task.',
    ],
    tips: ['A PD day or a sick day changes which routines run: change that day’s type under Days, on the same page.'],
  },
  {
    key: 'add-job', group: 'day', emoji: '🧰', roles: ['admin', 'parent'],
    title: 'Put a job on the job board',
    line: 'Optional work for extra stars, like “Wash the car”.',
    steps: [
      'Open Routines, and tap Add a task.',
      'Set Kind to Optional. It goes on the job board.',
      'Pick One kid takes it, or Each kid can do it once.',
      'Leave Required tasks first ticked to open the board only after a kid’s own tasks are done.',
      'Set the times and stars, and tap Save task.',
    ],
  },
  {
    key: 'add-event', group: 'day', emoji: '📅', roles: ['admin', 'parent'],
    title: 'Add an event',
    line: 'Swim lessons, a birthday party, a dentist visit.',
    steps: [
      'Open Calendar, and tap Add an event.',
      'Type What and Where. For a video call, paste its link in Online link, so tapping the event joins it.',
      'Tick who it’s for. None ticked means everyone.',
      'Set the day and time, or tick All day, and tap Add.',
    ],
  },
  {
    key: 'approve', group: 'day', emoji: '👍', roles: ['admin', 'parent'],
    title: 'Check progress and approve',
    line: 'See how the kids are doing, and OK what waits for you.',
    steps: [
      'Today shows each kid’s tasks, and how many are done.',
      'Needs you lists what waits for you: tasks to check, rewards to OK, devices asking to join.',
      'Tap Approve on a task, and the kid’s stars land.',
      'Tap the circle on a kid’s task to tick it for them.',
    ],
  },
  {
    key: 'rewards', group: 'day', emoji: '⭐', roles: ['admin', 'parent'],
    title: 'Run the rewards shop',
    line: 'Set what stars buy, and OK a kid’s ask.',
    steps: [
      'Open Rewards. Each kid’s stars are at the top.',
      'Tap ＋ Add a reward, type what the kid gets and its cost in stars, and tap Add reward.',
      'Tap a reward to change its cost or remove it.',
      'When a kid asks for a reward, tap Approve under Asking to spend stars. The stars are spent.',
      'Tap a kid’s card to add stars or take some away, with a note.',
    ],
  },
  {
    key: 'tablet-time', group: 'day', emoji: '📱', roles: ['admin', 'parent'],
    title: 'Lock a tablet until minutes are earned',
    line: 'Stars earned today become tablet minutes, one for one.',
    steps: [
      'Install the Family Flow app on the kid’s Android tablet, and add it as their device.',
      'Open Rewards. Under Tablets, tap the kid’s name. Once it’s set up, ⚙️ opens the same settings.',
      'Pick Which tablet, the minutes a day, and the bedtime hours. Tap Save.',
      'On the tablet, update the Family Flow app, sign in as the kid, and tap Allow on Today until it stops asking.',
      'The kid taps Use my minutes when they want them. The timer stops while the screen is off.',
    ],
    tips: [
      'Lock now locks it until you tap Unlock. ＋ 15 min gives minutes that cost no stars.',
      'Turn off Family Link’s daily limit and bedtime for that tablet, so the two don’t lock it twice.',
    ],
  },
  {
    key: 'take-stars', group: 'day', emoji: '➖', roles: ['admin', 'parent'],
    title: 'Take stars for a house rule',
    line: 'Take stars back, and the kid sees why.',
    steps: [
      'Open Rewards, and tap Take stars.',
      'Pick the kid.',
      'Pick a house rule, or Something else and say what happened.',
      'Set the stars to take, and tap Take.',
    ],
    tips: ['Something else is saved as a house rule, so next time it’s one tap. Stars never go below 0.'],
  },
  {
    key: 'tick', group: 'kids', emoji: '☑️', roles: ['admin', 'parent', 'kid'],
    title: 'Tick off a task',
    line: 'Get your stars for a job done.',
    steps: [
      'Find the task under My tasks.',
      'Tap ✓ when it’s done. Your stars land.',
      'Some tasks say “waiting for a parent”. The stars land when a parent says OK.',
      'Tapped the wrong one? Tap Undo straight away.',
    ],
    tips: ['On the shared screen, tap your name, then tap in your PIN.'],
  },
  {
    key: 'job-board', group: 'kids', emoji: '🧰', roles: ['admin', 'parent', 'kid'],
    title: 'Take a job from the job board',
    line: 'Extra jobs for extra stars.',
    steps: [
      'Open Job board.',
      'Some jobs open once your own tasks are done.',
      'Tap I’ll do it. The job is yours until it closes.',
      'Tap Done when you’ve finished it. Changed your mind? Tap Give back.',
    ],
  },
  {
    key: 'spend', group: 'kids', emoji: '🎁', roles: ['admin', 'parent', 'kid'],
    title: 'Spend your stars',
    line: 'Ask for a reward from the shop.',
    steps: [
      'Tap your stars, or open Rewards.',
      'Tap Ask on a reward you have enough stars for. It says “Waiting for a parent”.',
      'A parent says OK, and the stars are spent.',
    ],
  },
];

const GROUPS = [
  ['start', 'Getting started'],
  ['day', 'Every day'],
  ['kids', 'For kids'],
];

export function helpFor(role) {
  return HELP_PAGES.filter((p) => p.roles.includes(role));
}

function link(ctx, to, attrs, ...children) {
  return h('a', { href: `#${to}`, onclick: (e) => { e.preventDefault(); ctx.goSection(to); }, ...attrs }, ...children);
}

/** Help: the list of pages, or one page when the address is #help/<key>. */
export function helpPage(ctx) {
  const pages = helpFor(ctx.state.member.role);
  const page = pages.find((p) => p.key === ctx.sub);
  if (page) return helpArticle(ctx, page, pages);
  const kid = ctx.state.member.role === 'kid';
  return h('div', { class: 'help' },
    h('div', {}, h('h1', { class: 'settings-title' }, 'Help'),
      h('p', { class: 'muted small' }, kid ? 'How to do things in Family Flow.' : 'Step by step, for the jobs that come up most.')),
    GROUPS.map(([key, label]) => {
      const inGroup = pages.filter((p) => p.group === key);
      if (!inGroup.length) return null;
      return h('section', { class: 'help-group', 'aria-label': label },
        !kid && h('h2', { class: 'lbl' }, label),
        h('div', { class: 'plist' }, inGroup.map((p) => link(ctx, `help/${p.key}`, { class: 'prow', 'aria-label': p.title },
          h('span', { class: 'em', 'aria-hidden': 'true' }, p.emoji),
          h('span', {}, h('b', {}, p.title), h('small', {}, p.line)),
          h('span', { class: 'go', 'aria-hidden': 'true' }, '›')))));
    }));
}

function helpArticle(ctx, page, pages) {
  const next = pages[pages.indexOf(page) + 1];
  return h('article', { class: 'help', 'aria-labelledby': 'help-title' },
    link(ctx, 'help', { class: 'back' }, '‹ Help'),
    h('div', {}, h('h1', { class: 'settings-title', id: 'help-title' }, h('span', { 'aria-hidden': 'true' }, `${page.emoji} `), page.title),
      h('p', { class: 'muted small' }, page.line)),
    h('ol', { class: 'help-steps' }, page.steps.map((s) => h('li', {}, s))),
    page.tips?.length ? h('div', { class: 'help-tips' }, page.tips.map((t) => h('p', {}, t))) : null,
    next && next.group === page.group ? link(ctx, `help/${next.key}`, { class: 'help-next' }, `Next: ${next.title} ›`) : null);
}
