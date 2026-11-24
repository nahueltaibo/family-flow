// The setup wizard a new admin sees after creating the family: town, people, a first routine, devices.
import { api, avatar, h } from './dom.js';
import { COLORS } from './settings.js';
import { DAY_TYPE_NAMES, TEMPLATES, TEMPLATE_STARS, daysText, routineBodies, templateProblem } from './templates.js';

export const WIZARD_STEPS = 5;
const ROLE_LABEL = { admin: 'Admin', parent: 'Parent', kid: 'Kid' };

// What this tab has picked on the routine step. The server keeps only which step is next.
let routine = null;

const errorLine = () => h('p', { class: 'error', role: 'alert', hidden: true });
function fail(line, err) {
  line.textContent = err.message;
  line.hidden = false;
}

let fieldCount = 0;
function field(label, input) {
  input.id ||= `wizard-field-${++fieldCount}`;
  return h('div', { class: 'field' }, h('label', { htmlFor: input.id }, label), input);
}

/** Chip buttons that toggle, one or several. `values()` reads what's pressed. */
function chips(options, chosen, { multi = false, label }) {
  let picked = new Set(chosen);
  const box = h('div', { class: 'chips', role: 'group', 'aria-label': label });
  const paint = () => box.replaceChildren(...options.map(([value, ...text]) => h('button', {
    class: text.length > 1 ? 'chip-btn who-chip' : 'chip-btn', type: 'button', 'aria-pressed': String(picked.has(value)),
    onclick: () => {
      if (!multi) picked = new Set([value]);
      else if (picked.has(value)) picked.delete(value);
      else picked.add(value);
      paint();
    },
  }, ...text)));
  box.values = () => options.map(([v]) => v).filter((v) => picked.has(v));
  paint();
  return box;
}

/** The progress bar, step count and heading every step shares. */
export function wizardHead(step, title, intro) {
  return [
    h('div', { class: 'wizard-progress', 'aria-hidden': 'true' },
      Array.from({ length: WIZARD_STEPS }, (_, i) => h('i', { class: i < step ? 'on' : '' }))),
    h('span', { class: 'eyebrow' }, `Step ${step} of ${WIZARD_STEPS}`),
    h('h2', {}, title),
    intro && h('p', { class: 'muted' }, intro),
  ];
}

/** Moves the family to `step`, or out of the wizard with null, and redraws. */
async function go(ctx, step) {
  routine = null;
  await api('/household/setup', { method: 'PUT', body: { step } });
  if (step === null) history.replaceState(null, '', '#today');
  await ctx.refresh();
}

function frame(ctx, step, { title, intro, back, onSubmit }, ...body) {
  const error = errorLine();
  const skip = h('button', { class: 'link-btn muted', type: 'button', onclick: () => go(ctx, step + 1).catch((err) => fail(error, err)) }, 'Skip for now');
  const form = h('form', {
    class: 'panel wizard',
    'aria-label': title,
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      const button = event.submitter;
      if (button) button.disabled = true;
      try {
        await onSubmit();
      } catch (err) {
        fail(error, err);
        if (button) button.disabled = false;
      }
    },
  },
  h('div', { class: 'wizard-top' },
    h('button', { class: 'link-btn back', type: 'button', onclick: back ?? (() => go(ctx, step - 1).catch((err) => fail(error, err))) }, '‹ Back'),
    h('span', { class: 'grow' }), skip),
  ...wizardHead(step, title, intro), ...body, error);
  form.error = error;
  return form;
}

const footer = (...buttons) => h('div', { class: 'wizard-foot' }, ...buttons);
const primary = (label) => h('button', { class: 'btn btn-primary', type: 'submit' }, label);

// --- Step 2: where you live ------------------------------------------------------

async function placeStep(ctx) {
  const [weather, holidays] = await Promise.all([api('/weather'), api('/household/holidays')]);
  const query = h('input', { maxLength: 80, placeholder: 'Your town or city', autocomplete: 'address-level2', value: weather.location ?? '' });
  const results = h('div', { class: 'list', hidden: true, role: 'group', 'aria-label': 'Places found' });
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const current = ctx.state.household.timezone;
  const timezone = h('select', {}, [...new Set([current, ...zones])].sort().map((z) => h('option', { value: z, selected: z === current }, z.replaceAll('_', ' '))));
  const region = h('select', {},
    h('option', { value: '' }, 'No holidays'),
    holidays.regions.map((r) => h('option', { value: r.code, selected: r.code === holidays.region }, r.name)));

  const form = frame(ctx, 2, {
    title: 'Where do you live?',
    intro: 'Your town gives Today its weather, and the calendar its public holidays.',
    back: () => {}, // Step 1 made the family; there's nothing to go back to.
    onSubmit: () => go(ctx, 3),
  },
  h('div', { class: 'field' }, h('label', { htmlFor: 'wizard-town' }, 'Town'),
    h('div', { class: 'row' }, Object.assign(query, { id: 'wizard-town', className: 'grow' }),
      h('button', { class: 'btn', type: 'button', onclick: () => search() }, 'Search'))),
  results,
  weather.location && h('p', { class: 'good-text small' }, `✓ Saved: ${weather.location}`),
  h('p', { class: 'muted small' }, 'The town is sent to Open-Meteo to find it and get the forecast.'),
  field('Time zone', timezone),
  field('Public holidays', region),
  footer(primary('Continue')));
  form.querySelector('.wizard-top .back').hidden = true;

  const save = (fn) => async () => {
    form.error.hidden = true;
    try {
      await fn();
      await ctx.refresh();
    } catch (err) {
      fail(form.error, err);
    }
  };
  const pick = (place) => save(async () => {
    await api('/household/location', { method: 'PUT', body: { name: place.name, latitude: place.latitude, longitude: place.longitude, countryCode: place.countryCode, admin1: place.admin1 } });
    if (place.timezone && place.timezone !== current) await api('/household/timezone', { method: 'PUT', body: { timezone: place.timezone } });
  });
  async function search() {
    form.error.hidden = true;
    if (query.value.trim().length < 2) return fail(form.error, new Error('Type at least two letters of your town.'));
    try {
      const { places } = await api(`/places?q=${encodeURIComponent(query.value.trim())}`);
      results.hidden = false;
      results.replaceChildren(...(places.length
        ? places.map((p) => h('button', { class: 'row-link', type: 'button', onclick: pick(p) }, h('span', { class: 'em', 'aria-hidden': 'true' }, '📍'), h('b', {}, p.name), h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')))
        : [h('p', { class: 'muted small', style: 'padding:12px' }, 'No town by that name. Try the nearest city.')]));
    } catch (err) {
      fail(form.error, err);
    }
  }
  query.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
  timezone.onchange = save(() => api('/household/timezone', { method: 'PUT', body: { timezone: timezone.value } }));
  region.onchange = save(() => api('/household/holidays', { method: 'PUT', body: { region: region.value || null } }));
  return form;
}

// --- Step 3: who's in the family -------------------------------------------------

function peopleStep(ctx) {
  const { members, member: me } = ctx.state;
  const taken = new Set(members.map((m) => m.color));
  const palette = Object.keys(COLORS);
  let color = palette.find((c) => !taken.has(c)) ?? palette[0];
  const name = h('input', { maxLength: 40, autocomplete: 'off' });
  const role = chips([['kid', 'Kid'], ['parent', 'Parent'], ['admin', 'Admin']], ['kid'], { label: 'They are' });
  const swatches = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Colour' });
  const paint = () => swatches.replaceChildren(...palette.map((c) => h('button', {
    class: 'swatch', type: 'button', role: 'radio', 'aria-checked': String(c === color), 'aria-label': COLORS[c], style: `background:${c}`,
    onclick: () => { color = c; paint(); },
  })));
  paint();
  const pin = h('input', { inputMode: 'numeric', pattern: '\\d{4}', maxLength: 4, autocomplete: 'off' });
  const addError = errorLine();
  const add = async () => {
    addError.hidden = true;
    if (!name.value.trim()) return fail(addError, new Error('Type their name.'));
    if (!/^\d{4}$/.test(pin.value)) return fail(addError, new Error('The PIN is 4 digits.'));
    try {
      await api('/members', { method: 'POST', body: { name: name.value, role: role.values()[0], color, pin: pin.value } });
      await ctx.refresh();
    } catch (err) {
      fail(addError, err);
    }
  };
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });

  return frame(ctx, 3, {
    title: 'Who’s in your family?',
    intro: 'Add the kids and the other grown-ups. Each one gets a colour and a 4-digit PIN.',
    onSubmit: () => go(ctx, 4),
  },
  h('div', { class: 'list', role: 'list', 'aria-label': 'Family' }, members.map((m) => h('div', { class: 'row-link', role: 'listitem' },
    avatar(m, 'avatar-sm'), h('span', { class: 't' }, h('b', {}, m.name), h('span', { class: 'meta' }, m.id === me.id ? `You · ${ROLE_LABEL[m.role]}` : ROLE_LABEL[m.role])), h('span')))),
  h('div', { class: 'subform', role: 'group', 'aria-label': 'Add someone' },
    h('b', {}, 'Add someone'),
    field('Name', name),
    h('div', { class: 'field' }, h('span', {}, 'They are'), role),
    h('div', { class: 'field' }, h('span', {}, 'Colour'), swatches),
    field('Their 4-digit PIN', pin),
    addError,
    h('button', { class: 'btn', type: 'button', onclick: add }, '＋ Add')),
  footer(primary('Continue')));
}

// --- Step 4: a first routine -----------------------------------------------------

function routineStep(ctx) {
  const kids = ctx.state.members.filter((m) => m.role === 'kid');
  if (!kids.length) {
    return frame(ctx, 4, { title: 'Pick a first routine', intro: 'Routines are for kids. Go back and add one, or skip this step for now.', onSubmit: () => go(ctx, 3) },
      footer(primary('Add a kid')));
  }
  routine ??= { template: null };
  return routine.template ? tasksStep(ctx, kids) : templateStep(ctx, kids);
}

function templateStep(ctx, kids) {
  let chosen = TEMPLATES[0].id;
  const cards = h('div', { class: 'stack', role: 'radiogroup', 'aria-label': 'Routine' });
  const paint = () => cards.replaceChildren(...TEMPLATES.map((t) => h('button', {
    class: 'kind-btn template', type: 'button', role: 'radio', 'aria-checked': String(t.id === chosen), 'aria-pressed': String(t.id === chosen),
    onclick: () => { chosen = t.id; paint(); },
  },
  h('span', { class: 'template-icon', 'aria-hidden': 'true' }, t.icon),
  h('span', { class: 't' },
    h('b', { class: 'block' }, t.title),
    h('span', { class: 'muted small block' }, t.tasks.map(([, title]) => title).join(', ')),
    h('span', { class: 'muted small block' }, `${daysText(t.dayTypes)} · ${t.showAt} to ${t.expiresAt}`)))));
  paint();
  const who = chips(kids.map((k) => [k.id, avatar(k, 'avatar-sm'), k.name]), kids.map((k) => k.id), { multi: true, label: 'For' });
  const form = frame(ctx, 4, {
    title: 'Pick a first routine',
    intro: 'Start from one. You can change every task, time and star later in Routines.',
    onSubmit: async () => {
      const memberIds = who.values();
      if (!memberIds.length) throw new Error('Pick who it’s for.');
      routine = { template: chosen, memberIds };
      await ctx.rerender();
    },
  },
  cards,
  h('div', { class: 'field' }, h('span', {}, 'For'), who),
  footer(primary('Next: check the tasks')));
  return form;
}

function tasksStep(ctx, kids) {
  const template = TEMPLATES.find((t) => t.id === routine.template);
  const boxes = template.tasks.map(([icon, title]) => ({ title, box: h('input', { type: 'checkbox', checked: true }), icon }));
  const showAt = h('input', { type: 'time', value: template.showAt, required: true });
  const expiresAt = h('input', { type: 'time', value: template.expiresAt, required: true });
  const days = chips(Object.entries(DAY_TYPE_NAMES), template.dayTypes, { multi: true, label: 'On' });
  const names = kids.filter((k) => routine.memberIds.includes(k.id)).map((k) => k.name);
  const forText = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return frame(ctx, 4, {
    title: `${template.icon} ${template.title}`,
    intro: `For ${forText}. Untick what you don’t want. Each task is worth ★ ${TEMPLATE_STARS}.`,
    back: () => { routine = { template: null }; ctx.rerender(); },
    onSubmit: async () => {
      const picks = { titles: boxes.filter((b) => b.box.checked).map((b) => b.title), memberIds: routine.memberIds, showAt: showAt.value, expiresAt: expiresAt.value, dayTypes: days.values() };
      const problem = templateProblem(picks);
      if (problem) throw new Error(problem);
      for (const body of routineBodies(template, picks)) await api('/routines', { method: 'POST', body });
      routine = null;
      await go(ctx, 5);
    },
  },
  h('fieldset', { class: 'list wizard-tasks' }, h('legend', { class: 'eyebrow' }, 'Tasks'),
    boxes.map(({ title, box, icon }) => h('label', { class: 'row-link' },
      h('span', { class: 'em', 'aria-hidden': 'true' }, icon), h('b', {}, title), box))),
  h('div', { class: 'row' }, h('div', { class: 'grow' }, field('Shows from', showAt)), h('div', { class: 'grow' }, field('Closes at', expiresAt))),
  h('div', { class: 'field' }, h('span', {}, 'On'), days),
  footer(primary('Add the routine')));
}

// --- Step 5: the kids' devices ---------------------------------------------------

async function devicesStep(ctx) {
  const { devices } = await api('/devices');
  const others = devices.filter((d) => !d.current);
  const people = ctx.state.members.filter((m) => m.id !== ctx.state.member.id);
  const code = h('input', { inputMode: 'numeric', autocomplete: 'off', pattern: '\\d{3} ?\\d{3}', maxLength: 7, placeholder: '123 456' });
  const who = chips([...people.map((m) => [m.id, avatar(m, 'avatar-sm'), m.name]), ['screen', 'The family screen']], people[0] ? [people[0].id] : ['screen'], { label: 'Who uses it' });
  const addError = errorLine();
  const nameOf = (id) => ctx.state.members.find((m) => m.id === id)?.name;
  const add = async () => {
    addError.hidden = true;
    const digits = code.value.replace(/\s/g, '');
    if (!/^\d{6}$/.test(digits)) return fail(addError, new Error('The code is the 6 digits the device shows.'));
    const [pick] = who.values();
    try {
      await api('/devices/pair', { method: 'POST', body: pick === 'screen' ? { code: digits, shared: true } : { code: digits, memberIds: [pick] } });
      await ctx.refresh();
    } catch (err) {
      fail(addError, err);
    }
  };
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  const how = (n, ...text) => h('li', {}, h('span', { class: 'wizard-n', 'aria-hidden': 'true' }, String(n)), h('span', {}, ...text));
  return frame(ctx, 5, {
    title: 'Add the kids’ devices',
    intro: 'A phone or tablet each, or one family screen in the kitchen.',
    onSubmit: () => go(ctx, 6),
  },
  h('ol', { class: 'wizard-how' },
    how(1, 'On the kid’s device, open ', h('b', {}, location.host), '.'),
    how(2, 'Tap ', h('b', {}, 'Ask to join'), '. It shows a 6-digit code.'),
    how(3, 'Type the code here and say who uses it.')),
  h('div', { class: 'subform', role: 'group', 'aria-label': 'Add a device' },
    field('Code on the device', code),
    h('div', { class: 'field' }, h('span', {}, 'Who uses it'), who),
    addError,
    h('button', { class: 'btn', type: 'button', onclick: add }, 'Add this device')),
  others.length > 0 && h('div', { class: 'list', role: 'list', 'aria-label': 'Devices added' }, others.map((d) => h('div', { class: 'row-link', role: 'listitem' },
    h('span', { class: 'em', 'aria-hidden': 'true' }, d.shared === 'approved' ? '🖥️' : '📱'),
    h('span', { class: 't' }, h('b', {}, d.name), h('span', { class: 'meta' }, d.shared === 'approved' ? 'The family screen' : d.members.map((l) => nameOf(l.memberId)).filter(Boolean).join(', '))),
    h('span', { class: 'wizard-check', 'aria-label': 'Added' }, '✓')))),
  footer(primary('Finish')));
}

// --- Done ---------------------------------------------------------------------

async function doneStep(ctx) {
  const [weather, holidays, routines, { devices }] = await Promise.all([api('/weather'), api('/household/holidays'), api('/routines'), api('/devices')]);
  const { state } = ctx;
  const others = devices.filter((d) => !d.current);
  const list = routines.routines ?? [];
  const region = holidays.regions.find((r) => r.code === holidays.region)?.name;
  const done = [];
  const later = [];
  const item = (title, meta) => h('div', { class: 'row-link', role: 'listitem' }, h('span', { class: 'wizard-check', 'aria-hidden': 'true' }, '✓'), h('span', { class: 't' }, h('b', {}, title), h('span', { class: 'meta' }, meta)), h('span'));
  const todo = (icon, title, where) => h('div', { class: 'row-link', role: 'listitem' }, h('span', { class: 'em', 'aria-hidden': 'true' }, icon), h('span', { class: 't' }, h('b', {}, title), h('span', { class: 'meta' }, where)), h('span'));

  done.push(item(state.household.name, [weather.location, region ? `Holidays for ${region}` : null].filter(Boolean).join(' · ') || state.household.timezone.replaceAll('_', ' ')));
  if (!weather.location) later.push(todo('📍', 'Your town, for weather and holidays', 'Settings › Home and schedule'));
  if (state.members.length > 1) done.push(item(`${state.members.length} people`, state.members.map((m) => m.name).join(', ')));
  else later.push(todo('👨‍👩‍👧', 'The rest of the family', 'Settings › Family'));
  if (list.length) done.push(item(`${list.length} ${list.length === 1 ? 'task' : 'tasks'} in Routines`, list.map((r) => r.title).join(', ')));
  else later.push(todo('✅', 'A first routine', 'Routines'));
  if (others.length) done.push(item(`${others.length} ${others.length === 1 ? 'device' : 'devices'}`, others.map((d) => d.name).join(', ')));
  else later.push(todo('📱', 'The kids’ devices', 'Settings › Devices'));

  return h('section', { class: 'panel wizard', 'aria-label': 'You’re set' },
    h('div', { class: 'wizard-done' },
      h('span', { class: 'wizard-hero', 'aria-hidden': 'true' }, '🎉'),
      h('h2', {}, `You’re set, ${state.member.name}`),
      h('p', { class: 'muted' }, list.length ? 'The kids see their tasks on Today when the time comes.' : 'Today is ready. Add the rest when you like.')),
    h('div', { class: 'list', role: 'list', 'aria-label': 'Done' }, done),
    later.length > 0 && h('div', { class: 'list', role: 'list', 'aria-label': 'When you’re ready' }, h('div', { class: 'list-head eyebrow' }, 'When you’re ready'), later),
    footer(h('button', { class: 'btn btn-primary', type: 'button', onclick: () => go(ctx, null) }, 'Go to Today')));
}

/** The wizard's current step for a signed-in admin whose family isn't set up yet. */
export async function wizardView(ctx) {
  switch (ctx.state.setupStep) {
    case 2: return placeStep(ctx);
    case 3: return peopleStep(ctx);
    case 4: return routineStep(ctx);
    case 5: return devicesStep(ctx);
    default: return doneStep(ctx);
  }
}
