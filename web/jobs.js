import { api, avatar, h } from './dom.js';
import { starsText } from './tasks.js';

export const loadBoard = (memberId) => api(`/jobs?memberId=${encodeURIComponent(memberId)}`);

const clock = (iso, tz) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz });
const CLAIM = { one: 'One kid', each: 'Each kid' };

/** The one line under a job's title. */
function meta(job, tz) {
  const parts = [CLAIM[job.claim], `until ${clock(job.expiresAt, tz)}`];
  if (job.status === 'later') parts.push(`opens at ${clock(job.showAt, tz)}`);
  if (job.status === 'locked') parts.push('your tasks first');
  if (job.status === 'busy') parts.push('finish your job first');
  if (job.needsApproval) parts.push('a parent checks it');
  return parts.join(' · ');
}

/** What the board says at the top: open, or what's still in the way. */
function banner(board) {
  if (board.requiredLeft > 0 && board.jobs.some((j) => j.status === 'locked')) {
    const n = board.requiredLeft;
    return h('p', { class: 'job-banner closed', role: 'status' }, `🔒 Finish your ${n === 1 ? 'task' : `${n} tasks`} first. Then the board opens.`);
  }
  return h('p', { class: 'job-banner open', role: 'status' }, '✅ The board is open. Take a job, then tap Done on your list when it’s finished.');
}

/**
 * Runs a job action and redraws. `send` does the call; a refusal shows in `error`.
 * The kitchen screen passes its own `send`, which asks for the kid's PIN.
 */
function run(ctx, error, send) {
  return async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await send();
      await ctx.refresh();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      button.disabled = false;
    }
  };
}

// What a card's button says when the job can't be taken yet, so it never looks broken.
const BLOCKED = { locked: '🔒 Tasks first', later: '⏰ Not yet', busy: 'One at a time' };

/** One open job as a card, with the button its status allows. */
export function jobCard(job, tz, onTake) {
  const can = job.status === 'open';
  const label = can ? 'I’ll do it' : BLOCKED[job.status] ?? 'I’ll do it';
  return h('div', { class: `job-card${can ? '' : ' off'}` },
    h('span', { class: 'job-icon', 'aria-hidden': 'true' }, job.icon || '🧰'),
    h('div', { class: 'grow' }, h('b', { class: 'block job-title' }, job.title), h('span', { class: 'muted small' }, meta(job, tz))),
    h('div', { class: 'job-side' },
      h('span', { class: 'reward' }, starsText(job.reward.amount)),
      h('button', {
        class: `btn ${can ? 'btn-primary' : ''} job-take`, type: 'button', disabled: !can,
        'aria-label': `I’ll do it: ${job.title}`, onclick: onTake,
      }, label)));
}

/** A kid's whole board: open jobs, what they hold, and what others took. */
export async function jobBoardPage(ctx, loaded) {
  const me = ctx.state.member;
  const tz = ctx.state.household.timezone;
  const board = loaded ?? await loadBoard(me.id);
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const name = (id) => ctx.state.members.find((m) => m.id === id);

  const open = board.jobs.filter((j) => ['open', 'later', 'locked', 'busy'].includes(j.status));
  const mine = board.jobs.filter((j) => j.status === 'mine');
  const waiting = board.jobs.filter((j) => j.status === 'waiting');
  const done = board.jobs.filter((j) => j.status === 'done');
  const others = board.jobs.filter((j) => j.status === 'taken');

  const held = (job) => h('div', { class: 'job-held' },
    h('div', { class: 'row' }, h('b', { class: 'grow job-title' }, `${job.icon || '🧰'} ${job.title}`), h('span', { class: 'reward' }, starsText(job.reward.amount))),
    h('span', { class: 'muted small' }, `Taken at ${clock(job.task.showAt, tz)}. Finish by ${clock(job.task.expiresAt, tz)}, or it goes back on the board.`),
    h('div', { class: 'row' },
      h('button', {
        class: 'btn btn-primary btn-wide grow', type: 'button', 'aria-label': `Done: ${job.title}`,
        onclick: run(ctx, error, () => api(`/tasks/${job.task.id}/complete`, { method: 'POST' })),
      }, 'Done'),
      h('button', {
        class: 'btn', type: 'button',
        onclick: run(ctx, error, () => api(`/tasks/${job.task.id}/give-back`, { method: 'POST' })),
      }, 'Give back')));

  return [
    h('section', { class: 'panel job-board' },
      h('div', { class: 'row' }, h('div', { class: 'grow' }, h('span', { class: 'muted small block' }, 'Extra jobs for extra stars'), h('h2', {}, '🧰 Job board'))),
      banner(board),
      error,
      h('div', { class: 'job-layout' },
        h('div', { class: 'job-open' },
          h('h3', {}, 'Open jobs'),
          open.length ? h('div', { class: 'job-grid' }, open.map((j) => jobCard(j, tz, run(ctx, error, () => api(`/jobs/${j.id}/take`, { method: 'POST' })))))
            : h('p', { class: 'muted' }, board.jobs.length ? 'Nothing else to take right now.' : 'No jobs today.')),
        h('aside', { class: 'job-yours' },
          h('h3', {}, 'Yours'),
          mine.map(held),
          waiting.map((j) => h('div', { class: 'job-line' }, h('span', { 'aria-hidden': 'true' }, '⏳'),
            h('span', { class: 'grow' }, h('b', { class: 'block' }, `${j.title} · ${starsText(j.reward.amount)}`), h('span', { class: 'muted small' }, 'Done. Waiting for a parent’s OK.')))),
          done.map((j) => h('div', { class: 'job-line' }, h('span', { 'aria-hidden': 'true' }, '✓'), h('span', { class: 'grow' }, `${j.title} · ${starsText(j.reward.amount)}`))),
          !mine.length && !waiting.length && !done.length && h('p', { class: 'muted small' }, 'Nothing taken yet.'),
          others.length > 0 && h('h3', { class: 'muted' }, 'Taken by others'),
          others.map((j) => {
            const who = name(j.takenBy);
            return h('div', { class: 'job-line sunken' }, who && avatar(who), h('span', { class: 'grow' }, j.title), h('span', { class: 'muted' }, starsText(j.reward.amount)));
          })))),
  ];
}

/** The way in from a kid's Today: what's open, or the job they hold. */
export async function jobsEntry(ctx, loaded) {
  const me = ctx.state.member;
  // Always shown, so a kid knows where jobs appear even on a day with none.
  const board = loaded ?? await loadBoard(me.id).catch(() => ({ jobs: [] }));
  const mine = board.jobs.find((j) => j.status === 'mine');
  const open = board.jobs.filter((j) => j.status === 'open').length;
  const line = mine ? `You’re on “${mine.title}” for ${starsText(mine.reward.amount)}`
    : board.jobs.some((j) => j.status === 'locked') ? 'Finish your tasks to open it'
      : open ? `${open} ${open === 1 ? 'job' : 'jobs'} for extra stars` : board.jobs.length ? 'Nothing to take right now' : 'No jobs today';
  return h('section', { class: 'panel job-entry' },
    h('button', { class: 'list-link', type: 'button', onclick: () => ctx.goSection('jobs') },
      h('span', { class: 'job-icon', 'aria-hidden': 'true' }, '🧰'),
      h('span', { class: 'grow' }, h('b', { class: 'block' }, 'Job board'), h('span', { class: 'muted small' }, line)),
      h('span', { 'aria-hidden': 'true' }, '›')));
}
