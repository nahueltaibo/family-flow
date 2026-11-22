import { api, avatar, h, timeAgo } from './dom.js';
import { ICONS, rewardText } from './tasks.js';

export function balancesLine(b) {
  return [rewardText({ kind: 'points', amount: b.points }), rewardText({ kind: 'minutes', amount: b.minutes }), rewardText({ kind: 'cents', amount: b.cents })];
}

const streakText = (n) => (n > 0 ? `🔥 ${n}-day streak` : 'No streak yet');

function entryText(e) {
  const amount = rewardText({ kind: e.kind, amount: Math.abs(e.amount) });
  const sign = e.amount >= 0 ? '+' : '−';
  const what = {
    task: e.amount >= 0 ? e.note : `${e.note} (taken back)`,
    bonus: e.amount >= 0 ? 'All done on time' : 'All-done bonus taken back',
    redeem: `Spent on ${e.note}`,
    payout: e.kind === 'cents' ? 'Paid out' : 'Screen time used',
    correction: e.note ? `Correction: ${e.note}` : 'Correction',
  }[e.reason];
  return [what, `${sign}${amount}`];
}

function errorLine() {
  return h('p', { class: 'error', role: 'alert', hidden: true });
}

function act(ctx, errorEl, fn) {
  return async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await fn();
      ctx.closeForm();
      await ctx.refresh();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
      button.disabled = false;
    }
  };
}

let fieldCount = 0;
function field(label, input) {
  input.id = `reward-field-${++fieldCount}`;
  return h('div', { class: 'field' }, h('label', { htmlFor: input.id }, label), input);
}

// --- A member's own rewards ---------------------------------------------------

export async function myRewardsPanel(ctx) {
  const me = ctx.state.member;
  const [mine, { items }] = await Promise.all([api(`/rewards/members/${me.id}`), api('/rewards/catalog')]);
  const error = errorLine();
  const pending = mine.requests.filter((r) => r.status === 'pending');
  const decided = mine.requests.filter((r) => r.status === 'approved' || r.status === 'rejected');

  return h('section', { class: 'panel' },
    h('h2', {}, 'Your rewards'),
    h('div', { class: 'balances' }, balancesLine(mine.balances).map((text) => h('span', { class: 'balance' }, text))),
    h('p', { class: 'small' }, streakText(mine.streak)),
    pending.length > 0 && h('div', {},
      h('b', {}, 'Waiting for a parent'),
      pending.map((r) => h('div', { class: 'item' },
        h('span', { class: 'task-icon small-icon', 'aria-hidden': 'true' }, r.icon || '🎁'),
        h('span', { class: 'grow' }, `${r.title} · ★ ${r.cost}`),
        h('button', { class: 'btn', type: 'button', onclick: act(ctx, error, () => api(`/rewards/requests/${r.id}`, { method: 'DELETE' })) }, 'Cancel')))),
    decided.map((r) => h('p', { class: 'small' }, r.status === 'approved' ? `✓ ${r.title} approved` : `${r.title} wasn’t approved this time`)),
    items.length > 0 && h('b', {}, 'Spend your points'),
    items.map((item) => {
      const short = item.cost - mine.availablePoints;
      return h('div', { class: 'item' },
        h('span', { class: 'task-icon small-icon', 'aria-hidden': 'true' }, item.icon || '🎁'),
        h('div', { class: 'grow' }, h('b', {}, item.title), h('span', { class: 'muted small block' }, short > 0 ? `★ ${item.cost} · ${short} more to go` : `★ ${item.cost}`)),
        h('button', {
          class: 'btn btn-primary',
          type: 'button',
          disabled: short > 0,
          onclick: act(ctx, error, () => api('/rewards/requests', { method: 'POST', body: { catalogId: item.id } })),
        }, 'Ask for it'));
    }),
    mine.ledger.length > 0 && h('details', { class: 'history' },
      h('summary', {}, 'History'),
      mine.ledger.slice(0, 15).map((e) => {
        const [what, amount] = entryText(e);
        return h('div', { class: 'item' }, h('span', { class: 'grow small' }, what), h('span', { class: 'small nowrap' }, amount), h('span', { class: 'muted small nowrap' }, timeAgo(e.at)));
      })),
    error);
}

// --- Parents: balances, requests, catalog -------------------------------------

let catalogOpen = false;

export async function rewardsPanel(ctx) {
  const [overview, { items }] = await Promise.all([api('/rewards/overview'), api('/rewards/catalog')]);
  const error = errorLine();
  const name = (id) => ctx.state.members.find((m) => m.id === id);
  const kidsFirst = overview.members
    .map((r) => ({ ...r, member: name(r.memberId) }))
    .filter((r) => r.member && (r.member.role === 'kid' || r.balances.points || r.balances.minutes || r.balances.cents));

  return h('section', { class: 'panel' },
    h('h2', {}, 'Rewards'),
    overview.requests.length > 0 && h('div', { class: 'panel accent inner' },
      h('b', {}, 'Asking to spend points'),
      overview.requests.map((r) => h('div', { class: 'item' },
        h('span', { class: 'task-icon small-icon', 'aria-hidden': 'true' }, r.icon || '🎁'),
        h('div', { class: 'grow' }, h('b', {}, `${name(r.memberId)?.name}: ${r.title}`), h('span', { class: 'muted small block' }, `★ ${r.cost} · asked ${timeAgo(r.requestedAt)}`)),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: act(ctx, error, () => api(`/rewards/requests/${r.id}/decision`, { method: 'POST', body: { decision: 'approve' } })) }, 'Approve'),
        h('button', { class: 'btn', type: 'button', onclick: act(ctx, error, () => api(`/rewards/requests/${r.id}/decision`, { method: 'POST', body: { decision: 'reject' } })) }, 'Not now')))),
    kidsFirst.map((r) => (ctx.form === `ledger:${r.memberId}` ? ledgerForm(ctx, r) : h('div', { class: 'item' },
      avatar(r.member),
      h('div', { class: 'grow' },
        h('b', {}, r.member.name),
        h('span', { class: 'small block' }, balancesLine(r.balances).join(' · ')),
        h('span', { class: 'muted small block' }, streakText(r.streak))),
      h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm(`ledger:${r.memberId}`) }, 'Use or adjust')))),
    error,
    h('details', { class: 'history', open: catalogOpen || ctx.form?.startsWith('catalog'), ontoggle: (event) => { catalogOpen = event.currentTarget.open; } },
      h('summary', {}, `Things points buy (${items.length})`),
      items.map((item) => (ctx.form === `catalog:${item.id}` ? catalogForm(ctx, item) : h('div', { class: 'item' },
        h('span', { class: 'task-icon small-icon', 'aria-hidden': 'true' }, item.icon || '🎁'),
        h('span', { class: 'grow' }, `${item.title} · ★ ${item.cost}`),
        h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm(`catalog:${item.id}`) }, 'Edit')))),
      ctx.form === 'catalog:new' ? catalogForm(ctx, null) : h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('catalog:new') }, 'Add something')),
    ctx.form === 'bonus' ? bonusForm(ctx, overview.bonusPoints) : h('div', { class: 'item' },
      h('span', { class: 'grow small' }, `All-done bonus: ★ ${overview.bonusPoints} when every task of a day is done on time`),
      h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('bonus') }, 'Change')));
}

function formShell(ctx, children, onSubmit, submitLabel, extra) {
  const error = errorLine();
  return h('form', {
    class: 'subform',
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      try {
        await onSubmit();
        ctx.closeForm();
        await ctx.refresh();
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      }
    },
  },
  children, error,
  h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', type: 'submit' }, submitLabel),
    h('button', { class: 'btn', type: 'button', onclick: () => { ctx.closeForm(); ctx.refresh(); } }, 'Cancel'),
    extra));
}

function ledgerForm(ctx, r) {
  const type = h('select', {},
    h('option', { value: 'minutes:payout' }, 'Screen time used (minutes)'),
    h('option', { value: 'cents:payout' }, 'Money paid out ($)'),
    h('option', { value: 'points:correction' }, 'Correct points (+ or −)'),
    h('option', { value: 'minutes:correction' }, 'Correct screen time (+ or − minutes)'),
    h('option', { value: 'cents:correction' }, 'Correct money (+ or − $)'));
  const amount = h('input', { type: 'number', step: 'any', required: true });
  const note = h('input', { maxLength: 80, placeholder: 'Optional' });
  return formShell(ctx, [
    h('b', {}, `${r.member.name}: ${balancesLine(r.balances).join(' · ')}`),
    field('What', type), field('Amount', amount), field('Note', note),
  ], () => {
    const [kind, kindType] = type.value.split(':');
    const value = Number(amount.value);
    return api('/rewards/ledger', {
      method: 'POST',
      body: { memberId: r.memberId, kind, type: kindType, amount: Math.round(kind === 'cents' ? value * 100 : value), note: note.value || null },
    });
  }, 'Save');
}

function catalogForm(ctx, item) {
  const title = h('input', { required: true, maxLength: 60, value: item?.title ?? '', placeholder: 'Pick Friday’s movie' });
  const cost = h('input', { type: 'number', min: 1, step: 1, required: true, value: item?.cost ?? 50 });
  let icon = item?.icon ?? '🎁';
  const icons = h('div', { class: 'icons', role: 'radiogroup', 'aria-label': 'Icon' });
  const choices = ['🎁', '🎬', '🍦', '🎮', '📱', '🧗', '🍕', '🌙', ...ICONS.slice(0, 4)];
  const paint = () => icons.replaceChildren(...choices.map((i) => h('button', {
    class: 'icon-choice', type: 'button', role: 'radio', 'aria-checked': String(i === icon), 'aria-label': i, onclick: () => { icon = i; paint(); },
  }, i)));
  paint();
  return formShell(ctx, [
    field('What it is', title), h('div', { class: 'field' }, h('span', {}, 'Icon'), icons), field('Points it costs', cost),
  ], () => api(item ? `/rewards/catalog/${item.id}` : '/rewards/catalog', {
    method: item ? 'PATCH' : 'POST',
    body: { title: title.value, icon, cost: Math.round(Number(cost.value)) },
  }), item ? 'Save' : 'Add', item && h('button', {
    class: 'btn btn-danger',
    type: 'button',
    onclick: async () => {
      if (!confirm(`Remove “${item.title}”? Requests already made stay.`)) return;
      await api(`/rewards/catalog/${item.id}`, { method: 'DELETE' });
      ctx.closeForm();
      await ctx.refresh();
    },
  }, 'Remove'));
}

function bonusForm(ctx, current) {
  const points = h('input', { type: 'number', min: 0, max: 1000, step: 1, required: true, value: current });
  return formShell(ctx, [field('All-done bonus (points, 0 turns it off)', points)],
    () => api('/rewards/settings', { method: 'PATCH', body: { bonusPoints: Math.round(Number(points.value)) } }), 'Save');
}

// --- Parents: the week ----------------------------------------------------------

let weekOffset = 0;

export async function weekPanel(ctx, today) {
  const monday = new Date(Date.parse(`${today}T12:00:00Z`) + weekOffset * 7 * 86_400_000).toISOString().slice(0, 10);
  const week = await api(`/rewards/week?start=${monday}`);
  const label = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const move = (n) => () => { weekOffset = n === 0 ? 0 : weekOffset + n; ctx.rerender(); };
  const money = (o) => balancesLine(o).filter((_, i) => [o.points, o.minutes, o.cents][i]).join(' · ') || 'nothing';

  return h('section', { class: 'panel' },
    h('h2', {}, weekOffset === 0 ? 'This week' : `Week of ${label(week.start)}`),
    h('div', { class: 'row' },
      h('span', { class: 'muted small grow' }, `${label(week.start)} to ${label(week.end)}`),
      h('button', { class: 'btn', type: 'button', 'aria-label': 'Previous week', onclick: move(-1) }, '‹'),
      weekOffset !== 0 && h('button', { class: 'btn', type: 'button', onclick: move(0) }, 'This week'),
      weekOffset < 0 && h('button', { class: 'btn', type: 'button', 'aria-label': 'Next week', onclick: move(1) }, '›')),
    week.members.length === 0 && h('p', { class: 'muted' }, 'Nothing this week yet.'),
    week.members.map((s) => {
      const m = ctx.state.members.find((x) => x.id === s.memberId);
      return h('div', { class: 'item' },
        avatar(m),
        h('div', { class: 'grow' },
          h('b', {}, m.name),
          h('span', { class: 'small block' }, [
            `${s.onTime} on time`, s.waiting && `${s.waiting} waiting for you`, `${s.late} late`, `${s.missed} missed of ${s.tasks}`,
            `${s.allDoneDays} all-done ${s.allDoneDays === 1 ? 'day' : 'days'}`,
          ].filter(Boolean).join(' · ')),
          h('span', { class: 'muted small block' }, [`Earned ${money(s.earned)}`, `used ${money(s.spent)}`, weekOffset === 0 && streakText(s.streak)].filter(Boolean).join(' · '))));
    }));
}

