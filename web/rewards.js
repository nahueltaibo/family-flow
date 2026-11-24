import { api, avatar, h, timeAgo } from './dom.js';
import { ICONS, starsText } from './tasks.js';

const streakText = (n) => (n > 0 ? `🔥 ${n}-day streak` : 'No streak yet');

function entryText(e) {
  const amount = starsText(Math.abs(e.amount));
  const sign = e.amount >= 0 ? '+' : '−';
  const what = {
    task: e.amount >= 0 ? e.note : `${e.note} (taken back)`,
    bonus: e.amount >= 0 ? 'All done' : 'All-done bonus taken back',
    redeem: `Spent on ${e.note}`,
    payout: e.note ? `Used: ${e.note}` : 'Used',
    correction: e.note ? `Correction: ${e.note}` : 'Correction',
    penalty: `Taken: ${e.note}`,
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
    h('div', { class: 'balances' }, h('span', { class: 'balance' }, starsText(mine.points))),
    h('p', { class: 'small' }, streakText(mine.streak)),
    pending.length > 0 && h('div', {},
      h('b', {}, 'Waiting for a parent'),
      pending.map((r) => h('div', { class: 'item' },
        h('span', { class: 'task-icon small-icon', 'aria-hidden': 'true' }, r.icon || '🎁'),
        h('span', { class: 'grow' }, `${r.title} · ★ ${r.cost}`),
        h('button', { class: 'btn', type: 'button', onclick: act(ctx, error, () => api(`/rewards/requests/${r.id}`, { method: 'DELETE' })) }, 'Cancel')))),
    decided.map((r) => h('p', { class: 'small' }, r.status === 'approved' ? `✓ ${r.title} approved` : `${r.title} wasn’t approved this time`)),
    items.length > 0 && h('b', {}, 'Spend your stars'),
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

// --- Today: what's asked for and what each kid is saving for ------------------

/** The cheapest reward a kid can't buy yet. The catalog comes sorted by cost. */
export const savingFor = (points, items) => items.find((i) => i.cost > points) ?? null;

function goalBar(points, goal, label) {
  const pct = Math.min(100, Math.round((Math.max(0, points) / goal.cost) * 100));
  return h('span', { class: 'progress goal-bar', role: 'progressbar', 'aria-label': label, 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 },
    h('span', { style: `width:${pct}%` }));
}

/** A parent's Rewards card on Today: requests to approve, then each kid toward their next reward. */
export async function rewardsToday(ctx) {
  const [overview, { items }] = await Promise.all([api('/rewards/overview'), api('/rewards/catalog')]);
  const error = errorLine();
  const who = (id) => ctx.state.members.find((m) => m.id === id);
  const kids = overview.members.map((r) => ({ ...r, member: who(r.memberId) })).filter((r) => r.member?.role === 'kid');
  const decide = (r, decision) => act(ctx, error, () => api(`/rewards/requests/${r.id}/decision`, { method: 'POST', body: { decision } }));
  return h('section', { class: 'panel today-rewards' },
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Rewards'),
      h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => ctx.goSection('rewards') }, 'All rewards ›')),
    overview.requests.length > 0 && h('span', { class: 'eyebrow' }, `Asked for · ${overview.requests.length}`),
    overview.requests.map((r) => {
      const kid = kids.find((k) => k.memberId === r.memberId);
      return h('div', { class: 'item asked' },
        h('span', { class: 'task-icon small-icon', 'aria-hidden': 'true' }, r.icon || '🎁'),
        h('div', { class: 'grow' }, h('b', {}, `${who(r.memberId)?.name}: ${r.title}`),
          h('span', { class: 'muted small block' }, [`★ ${r.cost}`, kid && `has ★ ${kid.points}`, `asked ${timeAgo(r.requestedAt)}`].filter(Boolean).join(' · '))),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: decide(r, 'approve') }, 'Approve'),
        h('button', { class: 'btn', type: 'button', onclick: decide(r, 'reject') }, 'Not now'));
    }),
    kids.length > 0 && h('span', { class: 'eyebrow' }, 'Saving for'),
    kids.map((k) => {
      const goal = savingFor(k.points, items);
      return h('div', { class: 'goal' },
        h('div', { class: 'row' }, avatar(k.member, 'avatar-sm'),
          h('span', { class: 'grow' }, h('b', {}, k.member.name), goal ? ` · ${goal.icon || '🎁'} ${goal.title}` : ''),
          h('span', { class: 'reward' }, goal ? `★ ${k.points} / ${goal.cost}` : `★ ${k.points}`)),
        goal && goalBar(k.points, goal, `${k.member.name}: ${k.points} of ${goal.cost} stars for ${goal.title}`));
    }),
    !kids.length && h('p', { class: 'muted small' }, 'No kids yet.'),
    error);
}

/** A kid's Saving for card on Today: the next reward and how far there is to go. */
export async function savingForCard(ctx) {
  const me = ctx.state.member;
  const [mine, { items }] = await Promise.all([api(`/rewards/members/${me.id}`), api('/rewards/catalog')]);
  const goal = savingFor(mine.points, items);
  return h('section', { class: 'panel saving-for' },
    h('h2', {}, 'Saving for'),
    goal ? [
      h('div', { class: 'row' }, h('span', { class: 'goal-icon', 'aria-hidden': 'true' }, goal.icon || '🎁'),
        h('span', { class: 'grow' }, h('b', { class: 'block' }, goal.title), h('span', { class: 'muted small' }, `${goal.cost - mine.points} more ${goal.cost - mine.points === 1 ? 'star' : 'stars'}`)),
        h('span', { class: 'reward' }, `★ ${goal.cost}`)),
      goalBar(mine.points, goal, `${mine.points} of ${goal.cost} stars for ${goal.title}`),
    ] : h('p', { class: 'muted small' }, items.length ? 'You have enough for any reward. Ask for one in Rewards.' : 'No rewards yet. Ask a parent to add some.'));
}

// --- Parents: balances and requests -------------------------------------------

export async function rewardsPanel(ctx) {
  const overview = await api('/rewards/overview');
  const error = errorLine();
  const name = (id) => ctx.state.members.find((m) => m.id === id);
  const kidsFirst = overview.members
    .map((r) => ({ ...r, member: name(r.memberId) }))
    .filter((r) => r.member && (r.member.role === 'kid' || r.points));

  const kids = kidsFirst.filter((r) => r.member.role === 'kid');
  return h('section', { class: 'panel' },
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Rewards'),
      kids.length > 0 && ctx.form !== 'take' && h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('take') }, 'Take stars')),
    ctx.form === 'take' && takeStarsForm(ctx, kids, (await api('/rewards/rules')).rules),
    overview.requests.length > 0 && h('div', { class: 'panel accent inner' },
      h('b', {}, 'Asking to spend stars'),
      overview.requests.map((r) => h('div', { class: 'item' },
        h('span', { class: 'task-icon small-icon', 'aria-hidden': 'true' }, r.icon || '🎁'),
        h('div', { class: 'grow' }, h('b', {}, `${name(r.memberId)?.name}: ${r.title}`), h('span', { class: 'muted small block' }, `★ ${r.cost} · asked ${timeAgo(r.requestedAt)}`)),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: act(ctx, error, () => api(`/rewards/requests/${r.id}/decision`, { method: 'POST', body: { decision: 'approve' } })) }, 'Approve'),
        h('button', { class: 'btn', type: 'button', onclick: act(ctx, error, () => api(`/rewards/requests/${r.id}/decision`, { method: 'POST', body: { decision: 'reject' } })) }, 'Not now')))),
    kidsFirst.map((r) => (ctx.form === `ledger:${r.memberId}` ? ledgerForm(ctx, r) : h('div', { class: 'item' },
      avatar(r.member),
      h('div', { class: 'grow' },
        h('b', {}, r.member.name),
        h('span', { class: 'small block' }, starsText(r.points)),
        h('span', { class: 'muted small block' }, streakText(r.streak))),
      h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm(`ledger:${r.memberId}`) }, 'Adjust')))),
    error,
    ctx.form === 'bonus' ? bonusForm(ctx, overview.bonusPoints) : h('div', { class: 'item' },
      h('span', { class: 'grow small' }, `All-done bonus: ★ ${overview.bonusPoints} when every task of a day is done`),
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
  const amount = h('input', { type: 'number', step: 1, required: true });
  const note = h('input', { maxLength: 80, placeholder: 'Optional' });
  return formShell(ctx, [
    h('b', {}, `${r.member.name}: ${starsText(r.points)}`),
    field('Stars to add (+) or take away (−)', amount), field('Note', note),
  ], () => api('/rewards/ledger', {
    method: 'POST',
    body: { memberId: r.memberId, amount: Math.round(Number(amount.value)), note: note.value || null },
  }), 'Save');
}

// --- Parents: what stars buy ---------------------------------------------------

const starsWord = (n) => `${n} ${n === 1 ? 'star' : 'stars'}`;

/** The catalog, open on the page so a parent sees each reward's price without hunting for it. */
export async function catalogPanel(ctx) {
  const { items } = await api('/rewards/catalog');
  const adding = ctx.form === 'catalog:new';
  return h('section', { class: 'panel' },
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'What stars buy'),
      !adding && h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.openForm('catalog:new') }, 'Add a reward')),
    h('p', { class: 'muted small' }, 'Set what each reward costs in stars, like “$1 to spend = 40 stars”. Kids ask for one and you approve it.'),
    adding && catalogForm(ctx, null),
    items.length === 0 && !adding && h('p', { class: 'muted' }, 'No rewards yet.'),
    items.map((item) => (ctx.form === `catalog:${item.id}` ? catalogForm(ctx, item) : h('div', { class: 'item' },
      h('span', { class: 'task-icon small-icon', 'aria-hidden': 'true' }, item.icon || '🎁'),
      h('div', { class: 'grow' }, h('b', {}, item.title), h('span', { class: 'reward-cost block' }, `= ${starsWord(item.cost)}`)),
      h('button', { class: 'btn', type: 'button', 'aria-label': `Edit ${item.title}`, onclick: () => ctx.openForm(`catalog:${item.id}`) }, 'Edit')))));
}

function catalogForm(ctx, item) {
  const title = h('input', { required: true, maxLength: 60, value: item?.title ?? '', placeholder: '15 min of screen time' });
  const cost = h('input', { type: 'number', min: 1, max: 100000, step: 1, required: true, value: item?.cost ?? 40 });
  let icon = item?.icon ?? '🎁';
  const preview = h('p', { class: 'take-preview', 'aria-live': 'polite' });
  const paintPreview = () => {
    const n = Math.round(Number(cost.value));
    preview.textContent = `${icon} ${title.value.trim() || 'This reward'} = ${n >= 1 ? starsWord(n) : '… stars'}`;
  };
  const icons = h('div', { class: 'icons', role: 'radiogroup', 'aria-label': 'Icon' });
  const choices = ['🎁', '📱', '💵', '🎬', '🍦', '🎮', '🧗', '🍕', '🌙', ...ICONS.slice(0, 4)];
  const paint = () => {
    icons.replaceChildren(...choices.map((i) => h('button', {
      class: 'icon-choice', type: 'button', role: 'radio', 'aria-checked': String(i === icon), 'aria-label': i, onclick: () => { icon = i; paint(); },
    }, i)));
    paintPreview();
  };
  title.addEventListener('input', paintPreview);
  cost.addEventListener('input', paintPreview);
  paint();
  return formShell(ctx, [
    h('h3', { class: 'form-title' }, item ? `Edit ${item.title}` : 'Add a reward'),
    field('What the kid gets', title), h('div', { class: 'field' }, h('span', {}, 'Icon'), icons), field('Cost in stars', cost), preview,
  ], () => api(item ? `/rewards/catalog/${item.id}` : '/rewards/catalog', {
    method: item ? 'PATCH' : 'POST',
    body: { title: title.value, icon, cost: Math.round(Number(cost.value)) },
  }), item ? 'Save' : 'Add reward', item && h('button', {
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
  return formShell(ctx, [field('All-done bonus (stars, 0 turns it off)', points)],
    () => api('/rewards/settings', { method: 'PATCH', body: { bonusPoints: Math.round(Number(points.value)) } }), 'Save');
}

// --- Parents: taking stars by house rule --------------------------------------

/** "Not sharing the tablet" reads as "…: not sharing the tablet" mid-sentence, as the server writes it. */
const midSentence = (text) => (/^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text);
const usedText = (n) => (n === 0 ? 'New' : n === 1 ? '1 time' : `${n} times`);

function takeStarsForm(ctx, kids, rules) {
  const me = ctx.state.member;
  let kid = kids[0];
  // A rule's id, or 'other' for "Something else".
  let choice = rules[0]?.id ?? 'other';
  const name = `rule-${++fieldCount}`;
  const from = h('div', { class: 'chips', role: 'group', 'aria-label': 'From' });
  const paintFrom = () => from.replaceChildren(...kids.map((r) => h('button', {
    class: 'chip-btn who-chip', type: 'button', 'aria-pressed': String(r === kid),
    onclick: () => { kid = r; paintFrom(); paint(); },
  }, avatar(r.member), `${r.member.name} · ${starsText(r.points)}`)));

  const otherTitle = h('input', { maxLength: 60, placeholder: 'What happened', 'aria-label': 'What happened' });
  const otherCost = h('input', { type: 'number', min: 1, step: 1, value: 10, 'aria-label': 'Stars to take', class: 'cost-input' });
  const save = h('input', { type: 'checkbox', checked: true });
  const note = h('input', { maxLength: 80, placeholder: 'Anything to add' });
  const noteLabel = h('label', {}, '');
  note.id = `reward-field-${++fieldCount}`;
  noteLabel.htmlFor = note.id;
  const preview = h('p', { class: 'take-preview' });
  const submit = h('button', { class: 'btn btn-critical', type: 'submit' }, 'Take stars');
  const otherBox = h('div', { class: 'stack other-fields' },
    h('div', { class: 'row' }, otherTitle, otherCost),
    h('label', { class: 'check' }, save, 'Save as a house rule, so it’s one tap next time'));

  const radio = (value, ...children) => h('label', { class: 'rule-choice' },
    h('input', { type: 'radio', name, value, checked: choice === value, onchange: () => { choice = value; paint(); } }), ...children);
  const list = h('div', { class: 'stack', role: 'radiogroup', 'aria-label': 'Which rule' },
    rules.map((r) => radio(r.id, h('span', { class: 'grow' }, r.title), h('span', { class: 'muted small' }, usedText(r.uses)), h('span', { class: 'take-cost' }, `−${r.cost} ★`))),
    h('div', { class: 'rule-choice other' }, radio('other', h('b', {}, 'Something else')), otherBox));

  const picked = () => (choice === 'other'
    ? { title: otherTitle.value.trim(), cost: Math.round(Number(otherCost.value)) || 0 }
    : rules.find((r) => r.id === choice));
  function paint() {
    const { title, cost } = picked();
    const amount = Math.min(cost, kid.points);
    otherBox.hidden = choice !== 'other';
    error.hidden = true;
    noteLabel.textContent = `Note for ${kid.member.name} (optional)`;
    preview.textContent = kid.points <= 0 ? `${kid.member.name} has no stars to take.`
      : `${kid.member.name} sees: “${me.name} took ${amount} ${amount === 1 ? 'star' : 'stars'}: ${midSentence(title || '…')}.” Stars never go below 0.`;
    submit.textContent = amount > 0 ? `Take ${amount} ${amount === 1 ? 'star' : 'stars'}` : 'Nothing to take';
    submit.disabled = kid.points <= 0;
  }
  const error = errorLine();
  otherTitle.addEventListener('input', paint);
  otherCost.addEventListener('input', paint);
  paintFrom();
  paint();

  return h('form', {
    class: 'subform take-form',
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      const body = { memberId: kid.memberId, note: note.value.trim() || null };
      if (choice === 'other') {
        const { title, cost } = picked();
        if (!title || cost < 1) return fail(error, 'Say what happened and how many stars.');
        Object.assign(body, { title, cost, save: save.checked });
      } else body.ruleId = choice;
      try {
        await api('/rewards/penalties', { method: 'POST', body });
        ctx.closeForm();
        await ctx.refresh();
      } catch (err) {
        fail(error, err.message);
      }
    },
  },
  h('h3', { class: 'form-title' }, 'Take stars'),
  h('div', { class: 'field' }, h('span', {}, 'From'), from),
  h('div', { class: 'field' }, h('span', {}, h('b', {}, 'Which rule'), h('span', { class: 'muted' }, ' · most used first')), list),
  h('div', { class: 'field' }, noteLabel, note),
  preview, error,
  h('div', { class: 'row' }, submit, h('button', { class: 'btn', type: 'button', onclick: () => { ctx.closeForm(); ctx.refresh(); } }, 'Cancel')));
}

function fail(line, message) {
  line.textContent = message;
  line.hidden = false;
}

/** Fixed costs for Take stars, most used first. New ones come from "Something else". */
export async function houseRulesPanel(ctx) {
  const { rules } = await api('/rewards/rules');
  const rule = (r) => (ctx.form === `rule:${r.id}` ? ruleForm(ctx, r) : h('div', { class: 'item' },
    h('span', { class: 'grow' }, r.title),
    h('span', { class: 'muted small' }, usedText(r.uses)),
    h('span', { class: 'take-cost' }, `−${r.cost} ★`),
    h('button', { class: 'btn', type: 'button', 'aria-label': `Edit ${r.title}`, onclick: () => ctx.openForm(`rule:${r.id}`) }, 'Edit')));
  return h('section', { class: 'panel' },
    h('h2', {}, 'House rules'),
    h('p', { class: 'muted small' }, 'Fixed costs for Take stars, most used first. New ones come from “Something else”.'),
    rules.length ? rules.map(rule) : h('p', { class: 'muted' }, 'No house rules yet.'));
}

function ruleForm(ctx, r) {
  const title = h('input', { required: true, maxLength: 60, value: r.title });
  const cost = h('input', { type: 'number', min: 1, step: 1, required: true, value: r.cost });
  return formShell(ctx, [field('Rule', title), field('Stars it takes', cost)],
    () => api(`/rewards/rules/${r.id}`, { method: 'PATCH', body: { title: title.value, cost: Math.round(Number(cost.value)) } }), 'Save',
    h('button', {
      class: 'btn btn-danger',
      type: 'button',
      onclick: async () => {
        if (!confirm(`Remove the rule “${r.title}”? Stars already taken stay taken.`)) return;
        await api(`/rewards/rules/${r.id}`, { method: 'DELETE' });
        ctx.closeForm();
        await ctx.refresh();
      },
    }, 'Remove'));
}

// --- Parents: the week ----------------------------------------------------------

let weekOffset = 0;

export async function weekPanel(ctx, today) {
  const monday = new Date(Date.parse(`${today}T12:00:00Z`) + weekOffset * 7 * 86_400_000).toISOString().slice(0, 10);
  const week = await api(`/rewards/week?start=${monday}`);
  const label = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const move = (n) => () => { weekOffset = n === 0 ? 0 : weekOffset + n; ctx.rerender(); };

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
            `${s.done} done`, s.waiting && `${s.waiting} waiting for you`, `${s.missed} missed of ${s.tasks}`,
            `${s.allDoneDays} all-done ${s.allDoneDays === 1 ? 'day' : 'days'}`,
          ].filter(Boolean).join(' · ')),
          h('span', { class: 'muted small block' }, [`Earned ${starsText(s.earned)}`, s.jobs && `${s.jobs} ${s.jobs === 1 ? 'job' : 'jobs'}`, `spent ${starsText(s.spent)}`,
            s.taken && `taken ${starsText(s.taken)}`, weekOffset === 0 && streakText(s.streak)].filter(Boolean).join(' · '))));
    }));
}

