import { api, avatar, h, timeAgo } from './dom.js';
import { iconPicker, usedRewardIcons } from './emoji-picker.js';
import { REWARD_QUICK } from './emoji.js';
import { starsText } from './tasks.js';
import { autogrid, cluster, stack } from './ui.js';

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

const cancel = (ctx) => () => { ctx.closeForm(); ctx.refresh(); };

/** A form over the page: a bottom sheet under 1024 px, the side panel from there. Tapping outside cancels. */
function sheet(ctx, node) {
  const backdrop = h('div', {
    class: 'rw-sheet',
    onclick: (event) => { if (event.target === backdrop) cancel(ctx)(); },
    onkeydown: (event) => { if (event.key === 'Escape') cancel(ctx)(); },
  }, node);
  requestAnimationFrame(() => node.querySelector('input:not([type=radio]):not([type=checkbox]), .row-link, button')?.focus());
  return backdrop;
}

// --- A kid's own rewards --------------------------------------------------------

/** The cheapest reward the kid can't get yet: what they're saving for. */
const nextGoal = (items, available) => items.filter((i) => i.cost > available).sort((a, b) => a.cost - b.cost)[0];

export async function myRewardsPanel(ctx) {
  const me = ctx.state.member;
  const [mine, { items }] = await Promise.all([api(`/rewards/members/${me.id}`), api('/rewards/catalog')]);
  const error = errorLine();
  const pending = mine.requests.filter((r) => r.status === 'pending');
  const decided = mine.requests.filter((r) => r.status === 'approved' || r.status === 'rejected');
  const goal = nextGoal(items, mine.availablePoints);
  const tile = (icon, title, meta, side, state) => h('div', { class: 'tile', 'data-s': state },
    h('span', { class: 'ic', 'aria-hidden': 'true' }, icon || '🎁'),
    h('span', { class: 'tile-body' }, h('b', { class: 'task-title' }, title), h('small', { class: 'muted' }, meta)),
    side);

  return stack({ tag: 'section', class: 'rw-mine', 'aria-label': 'Your rewards', gap: 'var(--s3)' },
    stack({ class: 'panel rw-goal' },
      cluster({},
        h('span', { class: 'rw-balance grow' }, starsText(mine.points)),
        h('span', { class: 'small muted' }, streakText(mine.streak))),
      goal ? [
        h('span', { class: 'small t' }, `Next: ${goal.icon || '🎁'} ${goal.title} · `, h('b', {}, `${goal.cost - mine.availablePoints} to go`)),
        h('span', {
          class: 'bar', role: 'progressbar', 'aria-label': `Saving for ${goal.title}`,
          'aria-valuemin': 0, 'aria-valuemax': goal.cost, 'aria-valuenow': Math.max(0, mine.availablePoints),
        }, h('span', { style: `width:${Math.max(0, Math.round((mine.availablePoints / goal.cost) * 100))}%` })),
      ] : items.length > 0 && h('span', { class: 'small' }, 'You have enough for anything in the shop 🎉')),
    pending.length > 0 && h('span', { class: 'eyebrow' }, 'Waiting for a parent'),
    pending.map((r) => tile(r.icon, r.title, `★ ${r.cost} · asked ${timeAgo(r.requestedAt)}`,
      h('button', { class: 'btn rw-ask', type: 'button', 'aria-label': `Cancel ${r.title}`, onclick: act(ctx, error, () => api(`/rewards/requests/${r.id}`, { method: 'DELETE' })) }, 'Cancel'),
      'job')),
    decided.map((r) => h('p', { class: 'small' }, r.status === 'approved' ? `✓ ${r.title} approved` : `${r.title} wasn’t approved this time`)),
    error,
    items.length > 0 && h('span', { class: 'eyebrow' }, 'Spend your stars'),
    items.length > 0 && autogrid({ class: 'rw-items', min: '300px' }, items.map((item) => {
      const short = item.cost - mine.availablePoints;
      return short > 0
        ? tile(item.icon, item.title, `★ ${item.cost} · ${short} more to go`, h('span', { class: 'small muted rw-soon' }, 'Soon'), 'later')
        : tile(item.icon, item.title, `★ ${item.cost}`, h('button', {
          class: 'btn btn-primary rw-ask', type: 'button', 'aria-label': `Ask for ${item.title}`,
          onclick: act(ctx, error, () => api('/rewards/requests', { method: 'POST', body: { catalogId: item.id } })),
        }, 'Ask'));
    })),
    mine.ledger.length > 0 && h('details', { class: 'history panel' },
      h('summary', {}, 'History'),
      mine.ledger.slice(0, 15).map((e) => {
        const [what, amount] = entryText(e);
        return h('div', { class: 'item' }, h('span', { class: 'grow small' }, what), h('span', { class: 'small nowrap' }, amount), h('span', { class: 'muted small nowrap' }, timeAgo(e.at)));
      })));
}

// --- Parents: the Rewards page ---------------------------------------------------

/** The title bar's action. */
export const rewardsActions = (ctx) => [
  h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('take') }, 'Take stars'),
];

const changeText = (n) => (n > 0 ? `+${n} this week` : n < 0 ? `−${-n} this week` : 'No change this week');

const rowLink = (emoji, title, meta, onclick, label) => h('button', { class: 'row-link', type: 'button', 'aria-label': label, onclick },
  h('span', { class: 'em', 'aria-hidden': 'true' }, emoji),
  h('span', { class: 't' }, h('b', {}, title), meta && h('span', { class: 'meta' }, meta)),
  h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));

/** Kids on top, the shop beside This week, and rows that open house rules and the bonus. */
export async function rewardsPage(ctx) {
  const [overview, { items }, { rules }] = await Promise.all([api('/rewards/overview'), api('/rewards/catalog'), api('/rewards/rules')]);
  const error = errorLine();
  const member = (id) => ctx.state.members.find((m) => m.id === id);
  const people = overview.members
    .map((r) => ({ ...r, member: member(r.memberId) }))
    .filter((r) => r.member && (r.member.role === 'kid' || r.points));
  const kids = people.filter((r) => r.member.role === 'kid');
  const asking = (item) => overview.requests.filter((r) => r.catalogId === item.id).map((r) => member(r.memberId)?.name).filter(Boolean);

  const kidCard = (r) => h('button', {
    class: 'panel rw-kid', type: 'button', onclick: () => ctx.openForm(`ledger:${r.memberId}`),
    'aria-label': `${r.member.name}: ${starsText(r.points)}, ${changeText(r.weekChange).toLowerCase()}. Adjust`,
  },
  avatar(r.member),
  h('span', { class: 'rw-kid-name t' }, h('b', {}, r.member.name),
    h('span', { class: 'small muted rw-kid-meta' }, [changeText(r.weekChange), r.streak > 0 && streakText(r.streak)].filter(Boolean).join(' · '))),
  h('span', { class: 'stars' }, `★ ${r.points}`),
  h('span', { class: 'small muted rw-kid-change' }, changeText(r.weekChange)));

  const shopItem = (item) => {
    const who = asking(item);
    return h('button', { class: 'shop-item', type: 'button', 'aria-label': `Edit ${item.title}, ★ ${item.cost}`, onclick: () => ctx.openForm(`catalog:${item.id}`) },
      h('span', { class: 'ic', 'aria-hidden': 'true' }, item.icon || '🎁'),
      h('span', { class: 't' }, h('b', {}, item.title), who.length > 0 && h('span', { class: 'small muted block' }, `${who.join(', ')} ${who.length === 1 ? 'is' : 'are'} asking`)),
      h('span', { class: 'chip chip-points' }, `★ ${item.cost}`),
      h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));
  };

  const form = ctx.form ?? '';
  const pick = (prefix, list, key) => form.startsWith(prefix) && list.find((x) => `${prefix}${x[key]}` === form);
  const ledgerFor = pick('ledger:', people, 'memberId');
  const itemFor = pick('catalog:', items, 'id');
  const ruleFor = pick('rule:', rules, 'id');
  const open = form === 'take' ? takeStarsForm(ctx, kids, rules)
    : form === 'catalog:new' ? catalogForm(ctx, null)
      : itemFor ? catalogForm(ctx, itemFor)
        : ledgerFor ? ledgerForm(ctx, ledgerFor)
          : form === 'bonus' ? bonusForm(ctx, overview.bonusPoints)
            : form === 'rules' ? rulesSheet(ctx, rules)
              : ruleFor ? ruleForm(ctx, ruleFor) : null;

  return h('div', { class: 'rw-page' },
    overview.requests.length > 0 && h('section', { class: 'panel accent rw-asks', 'aria-label': 'Asking to spend stars' },
      h('span', { class: 'eyebrow' }, 'Asking to spend stars'),
      overview.requests.map((r) => h('div', { class: 'rw-ask-row' },
        h('span', { class: 'em', 'aria-hidden': 'true' }, r.icon || '🎁'),
        h('span', { class: 't' }, h('b', {}, `${member(r.memberId)?.name}: ${r.title}`), h('span', { class: 'muted small block' }, `★ ${r.cost} · asked ${timeAgo(r.requestedAt)}`)),
        cluster({ class: 'rw-ask-buttons' },
          h('button', { class: 'btn btn-primary', type: 'button', onclick: act(ctx, error, () => api(`/rewards/requests/${r.id}/decision`, { method: 'POST', body: { decision: 'approve' } })) }, 'Approve'),
          h('button', { class: 'btn', type: 'button', onclick: act(ctx, error, () => api(`/rewards/requests/${r.id}/decision`, { method: 'POST', body: { decision: 'reject' } })) }, 'Not now'))))),
    error,
    people.length > 0 && h('div', { class: 'rw-kids', role: 'group', 'aria-label': 'Stars per kid' }, people.map(kidCard)),
    h('div', { class: 'rw-main' },
      h('section', { class: 'panel rw-shop', 'aria-label': 'Shop' },
        cluster({ class: 'rw-shop-head' },
          h('span', { class: 'eyebrow grow' }, `Shop · ${items.length}`),
          h('button', { class: 'link-btn', type: 'button', onclick: () => ctx.openForm('catalog:new') }, '＋ Add a reward')),
        items.length === 0 ? h('p', { class: 'muted rw-empty' }, 'No rewards yet. Add one so the kids have something to save for.')
          : h('div', { class: 'shop-items' }, items.map(shopItem))),
      stack({ class: 'rw-side', gap: 'var(--s3)' },
        await weekPanel(ctx, ctx.tasks.today),
        h('div', { class: 'list rw-rows' },
          rowLink('📏', 'House rules', rules.length ? `${rules.length} ${rules.length === 1 ? 'rule' : 'rules'} · most used: ${rules[0].title}` : 'Fixed costs for Take stars · none yet', () => ctx.openForm('rules')),
          rowLink('🎉', 'All-done bonus', overview.bonusPoints > 0 ? `★ ${overview.bonusPoints} when every task of a day is done` : 'Off', () => ctx.openForm('bonus'))))),
    open && sheet(ctx, open));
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
    h('button', { class: 'btn', type: 'button', onclick: cancel(ctx) }, 'Cancel'),
    extra));
}

function ledgerForm(ctx, r) {
  const amount = h('input', { type: 'number', step: 1, required: true });
  const note = h('input', { maxLength: 80, placeholder: 'Optional' });
  return formShell(ctx, [
    h('h3', { class: 'form-title' }, `Adjust ${r.member.name}’s stars`),
    h('p', { class: 'muted small' }, `${r.member.name} has ${starsText(r.points)}.`),
    field('Stars to add (+) or take away (−)', amount), field('Note', note),
  ], () => api('/rewards/ledger', {
    method: 'POST',
    body: { memberId: r.memberId, amount: Math.round(Number(amount.value)), note: note.value || null },
  }), 'Save');
}

// --- Parents: what stars buy ---------------------------------------------------

function catalogForm(ctx, item) {
  const title = h('input', { required: true, maxLength: 60, value: item?.title ?? '', placeholder: '15 min of screen time' });
  const cost = h('input', { type: 'number', min: 1, max: 100000, step: 1, required: true, value: item?.cost ?? 40 });
  let icon = item?.icon ?? '🎁';
  const preview = h('p', { class: 'take-preview', 'aria-live': 'polite' });
  const paintPreview = () => {
    const n = Math.round(Number(cost.value));
    preview.textContent = `${icon} ${title.value.trim() || 'This reward'} · ★ ${n >= 1 ? n : '…'}`;
  };
  // The task form's picker, with treats first and the family's own reward icons as "Used before".
  const icons = iconPicker(icon, {
    quick: REWARD_QUICK, used: usedRewardIcons, lead: ['treats', 'screens', 'money'],
    placeholder: 'Search: ice cream, movie, park…', hint: 'Try a treat or an outing, like cake, game or zoo.',
    onChange: (i) => { icon = i; paintPreview(); },
  });
  title.addEventListener('input', paintPreview);
  cost.addEventListener('input', paintPreview);
  paintPreview();
  return formShell(ctx, [
    h('h3', { class: 'form-title' }, item ? `Edit ${item.title}` : 'Add a reward'),
    h('p', { class: 'muted small' }, 'Kids ask for it and you approve it.'),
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
  return formShell(ctx, [h('h3', { class: 'form-title' }, 'All-done bonus'), field('Stars when every task of a day is done (0 turns it off)', points)],
    () => api('/rewards/settings', { method: 'PATCH', body: { bonusPoints: Math.round(Number(points.value)) } }), 'Save');
}

// --- Parents: taking stars by house rule --------------------------------------

/** "Not sharing the tablet" reads as "…: not sharing the tablet" mid-sentence, as the server writes it. */
const midSentence = (text) => (/^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text);
const usedText = (n) => (n === 0 ? 'New' : n === 1 ? '1 time' : `${n} times`);

function takeStarsForm(ctx, kids, rules) {
  const me = ctx.state.member;
  const error = errorLine();
  if (kids.length === 0) {
    return h('div', { class: 'subform' }, h('h3', { class: 'form-title' }, 'Take stars'), h('p', { class: 'muted' }, 'Add a kid first.'),
      h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: cancel(ctx) }, 'Close')));
  }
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
    rules.map((r) => radio(r.id, h('span', { class: 'grow' }, r.title), h('span', { class: 'muted small' }, usedText(r.uses)), h('span', { class: 'take-cost' }, `−★ ${r.cost}`))),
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
  h('div', { class: 'row' }, submit, h('button', { class: 'btn', type: 'button', onclick: cancel(ctx) }, 'Cancel')));
}

function fail(line, message) {
  line.textContent = message;
  line.hidden = false;
}

/** Fixed costs for Take stars, most used first. Each row opens its form; new ones come from "Something else". */
function rulesSheet(ctx, rules) {
  return h('div', { class: 'subform rules-sheet' },
    h('h3', { class: 'form-title' }, 'House rules'),
    h('p', { class: 'muted small' }, 'Fixed costs for Take stars, most used first. New ones come from “Something else” in Take stars.'),
    rules.length ? h('div', { class: 'list' }, rules.map((r) => rowLink('📏', r.title, `${usedText(r.uses)} · −★ ${r.cost}`, () => ctx.openForm(`rule:${r.id}`), `Edit ${r.title}`)))
      : h('p', { class: 'muted' }, 'No house rules yet.'),
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: cancel(ctx) }, 'Close')));
}

function ruleForm(ctx, r) {
  const title = h('input', { required: true, maxLength: 60, value: r.title });
  const cost = h('input', { type: 'number', min: 1, step: 1, required: true, value: r.cost });
  return formShell(ctx, [h('h3', { class: 'form-title' }, `Edit ${r.title}`), field('Rule', title), field('Stars it takes', cost)],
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

async function weekPanel(ctx, today) {
  const monday = new Date(Date.parse(`${today}T12:00:00Z`) + weekOffset * 7 * 86_400_000).toISOString().slice(0, 10);
  const week = await api(`/rewards/week?start=${monday}`);
  const label = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const move = (n) => () => { weekOffset = n === 0 ? 0 : weekOffset + n; ctx.rerender(); };
  const stars = (n) => `★ ${n}`;

  return h('section', { class: 'panel rw-week', 'aria-label': 'This week' },
    cluster({ class: 'rw-week-head' },
      h('span', { class: 'eyebrow grow' }, `${weekOffset === 0 ? 'This week' : 'Week'} · ${label(week.start)}–${label(week.end)}`),
      h('button', { class: 'btn icon-btn btn-sm', type: 'button', 'aria-label': 'Previous week', onclick: move(-1) }, '‹'),
      weekOffset !== 0 && h('button', { class: 'btn btn-sm', type: 'button', onclick: move(0) }, 'This week'),
      weekOffset < 0 && h('button', { class: 'btn icon-btn btn-sm', type: 'button', 'aria-label': 'Next week', onclick: move(1) }, '›')),
    week.members.length === 0 ? h('p', { class: 'muted' }, 'Nothing this week yet.') : h('div', { class: 'table-scroll' }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, ['Kid', 'Done', 'Missed', 'Earned', 'Spent', 'Taken'].map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, week.members.map((s) => {
        const m = ctx.state.members.find((x) => x.id === s.memberId);
        return h('tr', {},
          h('th', { scope: 'row' }, m?.name ?? '?'),
          h('td', {}, String(s.done), s.waiting > 0 && h('span', { class: 'muted small block' }, `${s.waiting} waiting`)),
          h('td', {}, String(s.missed)),
          h('td', {}, stars(s.earned)),
          h('td', {}, stars(s.spent)),
          h('td', {}, stars(s.taken)));
      })))));
}
