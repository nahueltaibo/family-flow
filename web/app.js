import { api, avatar, guessDeviceName, h, timeAgo } from './dom.js';
import { comingUp, todayCard, wearCard, weekStrip } from './ahead.js';
import { calendarPanel, weatherCard } from './calendar.js';
import { KID_SECTIONS, MENU_OPEN_FROM, columnCount, dealColumns, icon, kidRail, kidTabBar, sectionsFor, sideNav, watchLayout } from './layout.js';
import { claudePanel } from './claude.js';
import { listsPanel, listsSummary } from './lists.js';
import { applyScreenTheme, familyView, focusBar, offlineBanner } from './screen.js';
import { emailPanel } from './me.js';
import { jobBoardPage, jobsEntry, loadBoard } from './jobs.js';
import { bell, notificationsPage } from './notifications.js';
import { catalogPanel, houseRulesPanel, myRewardsPanel, rewardsPanel, weekPanel } from './rewards.js';
import { daysPanel, daysRange, loadTasks, myTasksPanel, routinesPanel, todayPanel } from './tasks.js';

const COLORS = { '#6ca8ff': 'Blue', '#f2a65a': 'Orange', '#7fd1ae': 'Green', '#d7a6f5': 'Purple', '#f4e3a1': 'Yellow', '#f28b82': 'Red' };
const ROLE_LABEL = { admin: 'Admin', parent: 'Parent', kid: 'Kid' };

const view = document.getElementById('view');
let state = null;
// Which screen to show while signed out, and which form is open while signed in.
let screen = { name: 'picker' };
let stream = null;

function show(...nodes) {
  const key = document.activeElement?.dataset?.focusKey;
  view.replaceChildren(...nodes);
  if (key) view.querySelector(`[data-focus-key="${CSS.escape(key)}"]`)?.focus();
  // A form that just opened as a side panel takes the keyboard.
  if (drawerOpened) {
    drawerOpened = false;
    if (document.body.classList.contains('shell')) {
      view.querySelector('form.subform')?.querySelector('input:not([type=checkbox]):not([type=radio]), select, textarea')?.focus();
    }
  }
}
const errorLine = () => h('p', { class: 'error', role: 'alert', hidden: true });
function fail(line, err) {
  line.textContent = err.message;
  line.hidden = false;
}

async function refresh() {
  state = await api('/session');
  connectStream();
  await render();
}

function connectStream() {
  const live = document.getElementById('live');
  if (!state.device) {
    stream?.close();
    stream = null;
    live.hidden = true;
    return;
  }
  if (stream) return;
  stream = new EventSource('/api/v1/stream');
  stream.onopen = () => { live.hidden = false; };
  stream.onerror = () => { live.hidden = true; };
  // The stream notices a lost network late, so a failed call or the browser says so first.
  const offline = () => { live.hidden = true; };
  window.addEventListener('ff:offline', offline);
  window.addEventListener('offline', offline);
  window.addEventListener('online', () => { live.hidden = stream?.readyState !== EventSource.OPEN; });
  // An open form keeps what was typed; the next save or cancel refreshes anyway.
  const onChange = () => { if (!screen.form && !typing()) refresh().catch(() => {}); };
  stream.addEventListener('member.changed', onChange);
  stream.addEventListener('device.changed', onChange);
  stream.addEventListener('tasks.changed', onChange);
  stream.addEventListener('rewards.changed', onChange);
  stream.addEventListener('events.changed', onChange);
  stream.addEventListener('weather.changed', onChange);
  stream.addEventListener('lists.changed', onChange);
  stream.addEventListener('mail.changed', onChange);
  stream.addEventListener('notifications.changed', onChange);
}

/** True while a text box has focus and something typed in it, which a redraw would wipe. */
function typing() {
  const el = document.activeElement;
  return Boolean(el?.matches('input:not([type=checkbox]), textarea') && el.value);
}

let focus = null;

async function render() {
  focus?.stop();
  focus = null;
  clearTimeout(joinTimer);
  applyScreenTheme(state.screen, state.device?.theme);
  document.body.classList.toggle('on-screen', Boolean(state.screen && !state.member));
  if (!state.member || state.screen) document.body.classList.remove('shell', 'with-tabbar', 'with-kid-tabs', 'kid-rail-on');
  document.body.classList.toggle('signed-out', !state.member && !state.screen);
  if (state.setupNeeded) return show(setupView());
  // A wall display has its own page; the app has nothing for it.
  if (state.device?.display) return location.replace('/display');
  if (state.screen && state.member) return show(...await focusView());
  if (state.member) return show(...await homeView());
  if (!state.household) return show(joinView());
  const member = state.members.find((m) => m.id === screen.memberId);
  if (state.screen) {
    if (member && screen.name === 'pin') return show(pinView(member));
    const ctx = { state, refresh, rerender: () => render().catch(() => {}) };
    return show(await familyView(ctx, (m) => { screen = { name: 'pin', memberId: m.id }; render(); }));
  }
  if (state.device?.sharedStatus === 'pending') {
    return show(h('section', { class: 'panel' }, h('h2', {}, 'Waiting for an admin'), h('p', { class: 'muted' }, `“${state.device.name}” asked to be the family screen. An admin approves it from their own device.`)));
  }
  if (member && screen.name === 'pin' && member.access === 'approved') return show(pinView(member));
  if (member && screen.name === 'request' && member.access !== 'approved') return show(requestView(member));
  return show(pickerView());
}

let fieldCount = 0;
function field(label, input) {
  // Explicit ids: wrapping alone doesn't name the input for every screen reader.
  if (!input.matches('input, select')) return h('div', { class: 'field' }, h('span', {}, label), input);
  input.id = `field-${++fieldCount}`;
  return h('div', { class: 'field' }, h('label', { htmlFor: input.id }, label), input);
}

const pinInput = (props = {}) => h('input', { inputMode: 'numeric', pattern: '\\d{4}', maxLength: 4, autocomplete: 'off', ...props });

// --- First run ---------------------------------------------------------------

function setupView() {
  const family = h('input', { required: true, maxLength: 80, placeholder: 'The Taibos', autocomplete: 'off' });
  const timezone = h('input', { required: true, maxLength: 64, value: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const name = h('input', { required: true, maxLength: 40, autocomplete: 'given-name' });
  const pin = pinInput({ required: true });
  const pin2 = pinInput({ required: true });
  const error = errorLine();
  const button = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Create our family');
  return h('form', {
    class: 'panel',
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      if (pin.value !== pin2.value) return fail(error, new Error('The two PINs don’t match.'));
      button.disabled = true;
      try {
        await api('/setup', {
          method: 'POST',
          body: {
            deviceName: guessDeviceName(),
            household: { name: family.value, timezone: timezone.value },
            admin: { name: name.value, pin: pin.value },
          },
        });
        await refresh();
      } catch (err) {
        fail(error, err);
        button.disabled = false;
      }
    },
  },
  h('h2', {}, 'Set up your family'),
  h('p', { class: 'muted' }, 'You’ll be the admin. You can add everyone else next.'),
  field('Family name', family), field('Time zone', timezone), field('Your name', name),
  field('Your 4-digit PIN', pin), field('PIN again', pin2), error, button);
}

// --- Signed out --------------------------------------------------------------

const ACCESS_HINT = { approved: 'Enter PIN', pending: 'Waiting for an admin', rejected: 'Ask again', none: 'Ask for access' };

/** A member's own view on the shared screen: their tasks and rewards, closing when left idle. */
async function focusView() {
  const close = async () => {
    await api('/session', { method: 'DELETE' }).catch(() => {});
    screen = { name: 'picker' };
    await refresh();
  };
  const ctx = {
    state,
    tasks: await loadTasks(),
    form: screen.form,
    openForm: (form) => { screen = { name: 'picker', form }; render(); },
    closeForm: () => { screen = { name: 'picker' }; },
    rerender: () => { if (!screen.form) render().catch(() => {}); },
    refresh,
  };
  focus = focusBar(ctx, state.screen.idleSeconds, close);
  // No sections here, so the board sits on the page itself.
  return [focus.node, myTasksPanel(ctx), ...await jobBoardPage(ctx), await myRewardsPanel(ctx)];
}

function sharedOffer() {
  const name = h('input', { required: true, maxLength: 40, value: 'Kitchen screen' });
  const error = errorLine();
  return h('details', { class: 'history' },
    h('summary', {}, 'Use this as the family screen'),
    h('form', {
      class: 'subform',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api('/devices/request-shared', { method: 'POST', body: { deviceName: name.value } });
          await refresh();
        } catch (err) {
          fail(error, err);
        }
      },
    },
    h('p', { class: 'muted small' }, 'For a screen everyone shares, like a kitchen frame. Anyone there sees the family’s day; each person opens their own view with their PIN. An admin approves it once.'),
    field('Name for this screen', name), error,
    h('button', { class: 'btn btn-primary', type: 'submit' }, 'Ask an admin')));
}

// A waiting device has no stream, so it checks every few seconds whether an admin typed its code in.
const JOIN_POLL_MS = 3000;
let joinTimer = null;

/** A device no admin has approved: it asks to join, then shows a code for an admin to type in. */
function joinView() {
  const { join } = state;
  const expired = join && Date.parse(join.expiresAt) <= Date.now();
  if (join && !expired) {
    joinTimer = setTimeout(() => refresh().catch(() => { joinTimer = setTimeout(() => render(), JOIN_POLL_MS); }), JOIN_POLL_MS);
    return h('section', { class: 'panel center join' },
      h('h2', {}, 'Show this code to an admin'),
      h('p', { class: 'join-code', 'aria-label': `Code ${join.code.split('').join(' ')}` }, `${join.code.slice(0, 3)} ${join.code.slice(3)}`),
      h('p', { class: 'muted' }, `On their own device, an admin opens Devices, picks Add a device and types it in. Then you sign in here with your PIN.`),
      h('p', { class: 'muted small' }, `“${join.name}” · the code works until ${new Date(join.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`));
  }
  const deviceName = h('input', { required: true, maxLength: 40, value: guessDeviceName() });
  const error = errorLine();
  const button = h('button', { class: 'btn btn-primary', type: 'submit' }, expired ? 'Get a new code' : 'Ask to join');
  return h('form', {
    class: 'panel',
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      button.disabled = true;
      try {
        await api('/devices/join', { method: 'POST', body: { deviceName: deviceName.value } });
        await refresh();
      } catch (err) {
        fail(error, err);
        button.disabled = false;
      }
    },
  },
  h('h2', {}, 'Welcome to Family Flow'),
  h('p', { class: 'muted' }, expired
    ? 'That code ran out. Ask for a new one.'
    : 'This device isn’t set up yet. Ask to join, and an admin approves it with the code it shows.'),
  field('Name for this device', deviceName), error, button);
}

function pickerView() {
  return h('section', { class: 'panel' },
    h('h2', {}, 'Who are you?'),
    h('p', { class: 'muted' }, state.household.name),
    h('div', { class: 'people' }, state.members.map((m) => h('button', {
      class: 'person',
      type: 'button',
      disabled: m.access === 'pending',
      onclick: () => {
        screen = { name: m.access === 'approved' ? 'pin' : 'request', memberId: m.id };
        render();
      },
    }, avatar(m, 'avatar-lg'), h('span', { class: 'person-name' }, m.name), h('span', { class: 'muted small' }, ACCESS_HINT[m.access])))),
    sharedOffer());
}

function backButton() {
  return h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { screen = { name: 'picker' }; render(); } }, 'Back');
}

async function signIn(member, pin) {
  await api('/session', { method: 'POST', body: { memberId: member.id, pin } });
  screen = { name: 'picker' };
  await refresh();
}

function pinView(member) {
  let digits = '';
  let busy = false;
  const dots = h('div', { class: 'dots', 'aria-label': 'PIN' });
  const error = errorLine();
  const paint = () => dots.replaceChildren(...[0, 1, 2, 3].map((i) => h('span', { class: i < digits.length ? 'dot on' : 'dot' })));
  const press = async (key) => {
    if (busy) return;
    if (key === 'back') digits = digits.slice(0, -1);
    else if (digits.length < 4) digits += key;
    paint();
    if (digits.length < 4) return;
    busy = true;
    error.hidden = true;
    try {
      await signIn(member, digits);
    } catch (err) {
      const left = err.data?.attemptsLeft;
      fail(error, left ? new Error(`Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left.`) : err);
      digits = '';
      paint();
      busy = false;
    }
  };
  const key = (label, value = label) => h('button', { class: 'key', type: 'button', 'aria-label': value === 'back' ? 'Delete' : label, onclick: () => press(value) }, label);
  paint();
  const pad = h('section', {
    class: 'panel center',
    tabIndex: -1,
    onkeydown: (event) => {
      if (/^\d$/.test(event.key)) press(event.key);
      else if (event.key === 'Backspace') press('back');
    },
  },
  avatar(member, 'avatar-lg'),
  h('h2', {}, `Hi, ${member.name}`),
  dots, error,
  h('div', { class: 'keypad' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d)), h('span', {}), key('0'), key('⌫', 'back')),
  backButton());
  queueMicrotask(() => pad.focus());
  return pad;
}

function requestView(member) {
  const claim = state.claimable && member.role === 'admin';
  const deviceName = h('input', { required: true, maxLength: 40, value: guessDeviceName() });
  const pin = pinInput({ required: true });
  const error = errorLine();
  const button = h('button', { class: 'btn btn-primary', type: 'submit' }, claim ? 'Use this device' : 'Ask for access');
  return h('form', {
    class: 'panel',
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      button.disabled = true;
      try {
        const body = { memberId: member.id };
        if (!state.device) body.deviceName = deviceName.value;
        if (claim) body.pin = pin.value;
        const { status } = await api('/devices/request', { method: 'POST', body });
        if (status === 'approved' && claim) return await signIn(member, pin.value);
        screen = { name: 'picker' };
        await refresh();
      } catch (err) {
        fail(error, err);
        button.disabled = false;
      }
    },
  },
  h('div', { class: 'row' }, avatar(member), h('h2', {}, `Use this device as ${member.name}?`)),
  h('p', { class: 'muted' }, claim
    ? 'No admin device is set up yet, so your PIN is enough.'
    : 'An admin approves each new device once. After that you sign in here with your PIN.'),
  !state.device && field('Name for this device', deviceName),
  claim && field('Your 4-digit PIN', pin),
  error, button, backButton());
}

// --- Signed in ---------------------------------------------------------------

// The section a parent last opened on a laptop, kept per browser as a convenience.
let section = (() => {
  try {
    return localStorage.getItem('ff.section') || 'today';
  } catch {
    return 'today';
  }
})();
let drawerOpened = false;
// The side menu folds to icons below MENU_OPEN_FROM; the toggle overrides that until reload.
let menuOpen = null;
function openNotifications() {
  goSection('notifications');
}

function goSection(key) {
  section = key;
  try {
    localStorage.setItem('ff.section', key);
  } catch {
    // A private window keeps no storage; the section just resets next time.
  }
  screen = { name: 'picker' };
  render().catch(() => {});
}

function openForm(form, toSection) {
  if (toSection) section = toSection;
  screen = { name: 'picker', form };
  drawerOpened = true;
  render().catch(() => {});
}

/** Panels dealt into as many columns as the layout and their number allow. */
function columns(panels, layout, { full = false } = {}) {
  const list = panels.filter(Boolean);
  const count = columnCount(layout, list.length);
  return h('div', { class: `columns${count === 1 && !full ? ' narrow' : ''}`, style: `--cols:${count}` },
    dealColumns(list, count).map((c) => h('div', { class: 'column' }, c)));
}

async function homeView() {
  const me = state.member;
  const layout = currentLayout();
  const shell = me.role !== 'kid' && (layout === 'laptop' || layout === 'wide');
  document.body.classList.toggle('shell', shell);
  if (shell) document.body.classList.remove('with-tabbar', 'with-kid-tabs', 'kid-rail-on');
  const rerender = () => { if (!screen.form) render().catch(() => {}); };
  const notices = await bell({ openNotifications });
  const signOut = h('button', {
    class: 'btn',
    type: 'button',
    onclick: async () => {
      await api('/session', { method: 'DELETE' });
      screen = { name: 'picker' };
      await refresh();
    },
  }, 'Sign out');
  const ctx = {
    state,
    layout,
    tasks: await loadTasks({ yesterday: state.member.role !== 'kid' }),
    form: screen.form,
    openForm,
    closeForm: () => { screen = { name: 'picker' }; },
    rerender,
    refresh,
    goSection,
    openNotifications,
  };
  if (!shell) return narrowView(ctx, notices, signOut, layout);

  if (!sectionsFor(me.role).some((s) => s.key === section)) section = 'today';
  const waiting = ctx.tasks.tasks.filter((t) => t.review === 'pending').length;
  const content = section === 'today' ? await todayPage(ctx)
    : columns(section === 'notifications' ? await notificationsPage(ctx, notices.data) : await sectionPanels(section, ctx, layout),
      layout, { full: section === 'calendar' || section === 'activity' });
  const top = h('header', { class: 'topbar' },
    h('div', { class: 'topbar-hello' },
      h('span', { class: 'muted small block' }, new Date(`${ctx.tasks.today}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })),
      h('h1', {}, `Hi, ${me.name}`)),
    section === 'today' ? await comingUp(ctx) : h('span', { class: 'grow' }),
    section === 'today' && waiting > 0 && h('span', { class: 'top-chip waiting-chip' }, `${waiting} ${waiting === 1 ? 'needs' : 'need'} you`),
    notices.button, signOut);
  const collapsed = menuOpen === null ? window.innerWidth < MENU_OPEN_FROM : !menuOpen;
  return [h('div', { class: `app-shell${collapsed ? ' menu-folded' : ''}${screen.form ? ' drawer-open' : ''}${section === 'calendar' ? ' overlay-drawer' : ''}` },
    sideNav({
      role: me.role, current: section, household: state.household.name, onPick: goSection, collapsed,
      badges: { today: waiting, notifications: notices.data.unread },
      onToggle: () => { menuOpen = collapsed; render().catch(() => {}); },
    }),
    h('main', { class: `shell-main${section === 'today' ? ' today-main' : ''}` }, top, content))];
}

const TABS = [['today', 'Today'], ['calendar', 'Calendar'], ['lists', 'Lists'], ['rewards', 'Rewards'], ['more', 'More']];

/** A kid's stars; a tap opens their rewards. */
async function starsChip(ctx) {
  const { points } = await api(`/rewards/members/${ctx.state.member.id}`).catch(() => ({ points: 0 }));
  return h('button', { class: 'top-chip stars-chip', type: 'button', 'aria-label': `${points} stars, open rewards`, onclick: () => goSection('rewards') }, `★ ${points}`);
}

function tabBar(current, badges) {
  return h('nav', { class: 'tabbar', 'aria-label': 'Sections' }, TABS.map(([key, label]) => h('button', {
    type: 'button', 'aria-current': key === current ? 'page' : false, onclick: () => goSection(key),
  }, icon(key === 'more' ? 'activity' : key), h('span', {}, label), badges[key] ? h('span', { class: 'tab-badge' }, String(badges[key])) : null)));
}

function moreMenu(role, signOut) {
  const inTabs = new Set(TABS.map(([key]) => key));
  return h('section', { class: 'panel' },
    h('h2', {}, 'More'),
    sectionsFor(role).filter((s) => !inTabs.has(s.key)).map((s) => h('button', { class: 'list-link', type: 'button', onclick: () => goSection(s.key) },
      icon(s.key), h('span', { class: 'grow' }, s.label), h('span', { 'aria-hidden': 'true' }, '›'))),
    signOut);
}

/**
 * Phones, tablets, and kids on any screen: Today on one page, everything
 * else a tap away. Parents get a tab bar; kids a tab bar, or a rail from 1024 px.
 */
async function narrowView(ctx, notices, signOut, layout) {
  const me = ctx.state.member;
  const kid = me.role === 'kid';
  const allowed = kid ? KID_SECTIONS.map((s) => s.key) : [...sectionsFor(me.role).map((s) => s.key), 'more'];
  if (!allowed.includes(section)) section = 'today';
  const waiting = ctx.tasks.tasks.filter((t) => t.review === 'pending').length;
  const wide = layout === 'laptop' || layout === 'wide';
  const rail = kid && wide;
  const board = kid ? await loadBoard(me.id).catch(() => ({ jobs: [] })) : null;
  if (kid) signOut.textContent = 'Done';
  // The rail carries the avatar, the bell and Done, so the header drops them.
  const head = h('header', { class: 'narrow-head' },
    kid && !rail && avatar(me, 'avatar-lg'),
    h('div', { class: 'grow' },
      h('span', { class: 'muted small block' }, new Date(`${ctx.tasks.today}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })),
      h('h1', { class: 'hello' }, `Hi, ${me.name}`)),
    !kid && waiting > 0 && h('span', { class: 'top-chip waiting-chip' }, `${waiting} ${waiting === 1 ? 'needs' : 'need'} you`),
    kid && await starsChip(ctx),
    !rail && notices.button,
    kid && !rail && signOut);

  let body;
  if (section === 'today' && kid) {
    const [coming, lists, jobs] = await Promise.all([comingUp(ctx), listsSummary(ctx), jobsEntry(ctx, board)]);
    if (wide) {
      body = [coming, h('div', { class: 'today-e' },
        h('div', { class: 'today-top' }, h('div', { class: 'today-tasks' }, myTasksPanel(ctx), jobs), lists),
        await weekStrip(ctx, { onlyFor: me.id }))];
    } else {
      const [wear, day] = await Promise.all([wearCard(ctx), todayCard(ctx, { title: 'My day', onlyFor: me.id, weather: false })]);
      body = [coming, wear, myTasksPanel(ctx), jobs, day, lists];
    }
  } else if (section === 'today') {
    const [coming, devices, lists, day] = await Promise.all([
      comingUp(ctx),
      me.role === 'admin' ? api('/devices').then((r) => r.devices) : [],
      listsSummary(ctx),
      todayCard(ctx, { onAdd: () => openForm('event:new', 'calendar') }),
    ]);
    body = [coming, requestsPanel(devices), todayPanel(ctx), lists, day];
  } else if (section === 'notifications') {
    body = [columns(await notificationsPage(ctx, notices.data), layout)];
  } else if (section === 'more') {
    body = [moreMenu(me.role, signOut)];
  } else if (kid && section === 'jobs') {
    body = await jobBoardPage(ctx, board);
  } else if (kid) {
    const panels = section === 'rewards' ? await Promise.all([myRewardsPanel(ctx), emailPanel(ctx)])
      : section === 'calendar' ? [await calendarPanel(ctx)] : [await listsPanel(ctx)];
    body = [columns(panels, layout)];
  } else {
    body = [columns(await sectionPanels(section, ctx, layout), layout, { full: section === 'calendar' || section === 'activity' })];
  }

  document.body.classList.toggle('with-tabbar', !kid);
  document.body.classList.toggle('with-kid-tabs', kid && !rail);
  document.body.classList.toggle('kid-rail-on', rail);
  if (kid) {
    const badges = { jobs: board.jobs.filter((j) => j.status === 'open').length, notifications: notices.data.unread };
    if (rail) {
      const menu = kidRail({
        me: [avatar(me, 'avatar-lg'), h('b', {}, me.name)], current: section, onPick: goSection, badges, onDone: () => signOut.click(),
      });
      return [h('div', { class: 'kid-shell' }, menu, h('div', { class: 'kid-main' }, head, ...body))];
    }
    return [head, ...body, kidTabBar({ current: section, onPick: goSection, badges })].filter(Boolean);
  }
  return [head, ...body, tabBar(section === 'routines' || section === 'family' || section === 'claude' || section === 'activity' || section === 'notifications' ? 'more' : section, { today: waiting })]
    .filter(Boolean);
}

/** What each section shows. Only that section's data is fetched. */
async function sectionPanels(key, ctx, layout) {
  const me = ctx.state.member;
  const devices = () => (me.role === 'admin' ? api('/devices').then((r) => r.devices) : []);
  switch (key) {
    case 'calendar': return [await calendarPanel(ctx)];
    case 'routines': {
      const { from, to } = daysRange(ctx.tasks.today);
      const [routines, days] = await Promise.all([api('/routines').then((r) => r.routines), api(`/days?from=${from}&to=${to}`).then((r) => r.days)]);
      return [routinesPanel(ctx, routines), daysPanel(ctx, days)];
    }
    case 'rewards': return Promise.all([rewardsPanel(ctx), catalogPanel(ctx), houseRulesPanel(ctx), weekPanel(ctx, ctx.tasks.today)]);
    case 'lists': return [await listsPanel(ctx)];
    case 'family': {
      const [list, weather] = await Promise.all([devices(), weatherCard(ctx)]);
      return [requestsPanel(list), familyPanel(), devicesPanel(list), weather];
    }
    case 'claude': return Promise.all([claudePanel(ctx), emailPanel(ctx)]);
    case 'activity': return [activityPanel((await api('/audit')).entries)];
    default: return [];
  }
}

/**
 * Today on a laptop: tasks and lists take the top half, the next seven days
 * the bottom half, today twice as wide.
 */
async function todayPage(ctx) {
  const me = ctx.state.member;
  const [devices, lists, week] = await Promise.all([
    me.role === 'admin' ? api('/devices').then((r) => r.devices) : [],
    listsSummary(ctx),
    weekStrip(ctx),
  ]);
  return h('div', { class: 'today-e' },
    requestsPanel(devices),
    h('div', { class: 'today-top' }, h('div', { class: 'today-tasks' }, todayPanel(ctx)), lists),
    week);
}

const memberName = (id) => state.members.find((m) => m.id === id)?.name ?? 'Someone';

/** Runs an action from a button, then redraws. Errors show under the button's row. */
function act(fn) {
  return async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await fn();
      screen = { name: 'picker' };
      await refresh();
    } catch (err) {
      button.disabled = false;
      alert(err.message);
    }
  };
}

function requestsPanel(devices) {
  const waiting = devices.flatMap((d) => d.members.filter((l) => l.status === 'pending').map((l) => ({ device: d, link: l })));
  const screens = devices.filter((d) => d.shared === 'pending');
  if (!waiting.length && !screens.length) return null;
  const decideScreen = (d, decision) => act(() => api(`/devices/${d.id}/shared`, { method: 'POST', body: { decision } }));
  const decide = (w, decision) => act(() => api(`/devices/${w.device.id}/members/${w.link.memberId}`, { method: 'POST', body: { decision } }));
  return h('section', { class: 'panel accent' },
    h('h2', {}, 'Waiting for you'),
    waiting.map((w) => h('div', { class: 'item' },
      h('div', { class: 'grow' }, h('b', {}, `${memberName(w.link.memberId)} on “${w.device.name}”`), h('span', { class: 'muted small block' }, `Asked ${timeAgo(w.link.requestedAt)}`)),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: decide(w, 'approve') }, 'Approve'),
      h('button', { class: 'btn', type: 'button', onclick: decide(w, 'reject') }, 'Reject'))),
    screens.map((d) => h('div', { class: 'item' },
      h('div', { class: 'grow' }, h('b', {}, `“${d.name}” wants to be the family screen`), h('span', { class: 'muted small block' }, `Anyone there will see the family’s day. Asked ${timeAgo(d.sharedRequestedAt)}`)),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: decideScreen(d, 'approve') }, 'Approve'),
      h('button', { class: 'btn', type: 'button', onclick: decideScreen(d, 'reject') }, 'Reject'))));
}

function familyPanel() {
  const open = (form) => () => { screen = { name: 'picker', form }; render(); };
  return h('section', { class: 'panel' },
    h('h2', {}, 'Family'),
    state.members.map((m) => (screen.form === m.id ? memberForm(m) : h('div', { class: 'item' },
      avatar(m), h('div', { class: 'grow' }, h('b', {}, m.name), h('span', { class: 'muted small block' }, ROLE_LABEL[m.role])),
      h('button', { class: 'btn', type: 'button', onclick: open(m.id) }, 'Edit')))),
    screen.form === 'new' ? memberForm(null) : h('button', { class: 'btn', type: 'button', onclick: open('new') }, 'Add someone'));
}

function memberForm(member) {
  const name = h('input', { required: true, maxLength: 40, value: member?.name ?? '' });
  const role = h('select', {}, Object.entries(ROLE_LABEL).map(([value, label]) => h('option', { value, selected: (member?.role ?? 'kid') === value }, label)));
  const taken = new Set(state.members.map((m) => m.color));
  const palette = Object.keys(COLORS);
  let color = member?.color ?? palette.find((c) => !taken.has(c)) ?? palette[0];
  const swatches = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Colour' });
  const paint = () => swatches.replaceChildren(...palette.map((c) => h('button', {
    class: 'swatch', type: 'button', role: 'radio', 'aria-checked': String(c === color), 'aria-label': COLORS[c], style: `background:${c}`,
    onclick: () => { color = c; paint(); },
  })));
  paint();
  const pin = pinInput({ required: !member, placeholder: member ? 'Leave blank to keep' : '' });
  const birthday = h('input', { type: 'date', value: member?.birthday ?? '' });
  const error = errorLine();
  const close = () => { screen = { name: 'picker' }; return refresh(); };
  return h('form', {
    class: 'subform',
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      const body = { name: name.value, role: role.value, color, birthday: birthday.value || null };
      if (pin.value) body.pin = pin.value;
      try {
        await api(member ? `/members/${member.id}` : '/members', { method: member ? 'PATCH' : 'POST', body });
        await close();
      } catch (err) {
        fail(error, err);
      }
    },
  },
  field('Name', name), field('Role', role), field('Colour', swatches), field('Birthday (shows on Coming up)', birthday), field(member ? 'New PIN' : '4-digit PIN', pin), error,
  h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', type: 'submit' }, member ? 'Save' : 'Add'),
    h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'),
    member && member.id !== state.member.id && h('button', {
      class: 'btn btn-danger',
      type: 'button',
      onclick: async () => {
        if (!confirm(`Remove ${member.name}? Their sign-ins on every device go too.`)) return;
        try {
          await api(`/members/${member.id}`, { method: 'DELETE' });
          await close();
        } catch (err) {
          fail(error, err);
        }
      },
    }, 'Remove')));
}

const LINK_LABEL = { approved: 'Can use it', pending: 'Asked to use it', rejected: 'Turned off' };
const THEMES = [['system', 'Same as the device'], ['light', 'Light'], ['dark', 'Dark']];

function themePicker(d) {
  const pick = h('select', { 'aria-label': `Theme on ${d.name}` }, THEMES.map(([v, l]) => h('option', { value: v, selected: (d.theme ?? 'system') === v }, l)));
  pick.addEventListener('change', async () => {
    pick.disabled = true;
    try {
      await api(`/devices/${d.id}`, { method: 'PATCH', body: { theme: pick.value } });
      await refresh();
    } catch (err) {
      pick.disabled = false;
      alert(err.message);
    }
  });
  return h('label', { class: 'row small device-theme' }, 'Theme', pick);
}

/** Each device, who may use it, and the controls to rename it, turn one person off or revoke it. */
function devicesPanel(devices) {
  const decide = (d, memberId, decision) => act(() => api(`/devices/${d.id}/members/${memberId}`, { method: 'POST', body: { decision } }));
  const card = (d) => {
    const screenDevice = d.shared === 'approved' || d.display;
    const links = d.members.filter((l) => state.members.some((m) => m.id === l.memberId));
    const others = state.members.filter((m) => !links.some((l) => l.memberId === m.id && l.status === 'approved'));
    const pick = h('select', { 'aria-label': `Who else may use ${d.name}` }, others.map((m) => h('option', { value: m.id }, m.name)));
    return h('div', { class: 'device' },
      h('div', { class: 'row' },
        h('div', { class: 'grow' },
          h('b', {}, d.name),
          h('span', { class: 'muted small block' }, `${d.display ? 'Wall display · ' : screenDevice ? 'Family screen · ' : ''}seen ${timeAgo(d.lastSeenAt)}`)),
        d.current && h('span', { class: 'chip' }, 'This device'),
        h('button', { class: 'btn', type: 'button', onclick: () => openForm(`device:${d.id}`) }, 'Rename'),
        !d.current && h('button', {
          class: 'btn btn-danger',
          type: 'button',
          onclick: (event) => confirm(`Revoke “${d.name}”? Everyone is signed out of it, and it has to ask again.`) && act(() => api(`/devices/${d.id}`, { method: 'DELETE' }))(event),
        }, 'Revoke device')),
      themePicker(d),
      screen.form === `device:${d.id}` && renameForm(d),
      !screenDevice && h('div', { class: 'device-people' },
        links.map((l) => {
          const me = d.current && l.memberId === state.member.id;
          const who = state.members.find((m) => m.id === l.memberId);
          return h('div', { class: 'item' },
            avatar(who),
            h('div', { class: 'grow' }, h('b', {}, who.name), h('span', { class: 'muted small block' }, me ? 'You, right now' : LINK_LABEL[l.status])),
            l.status !== 'approved' && h('button', { class: 'btn btn-primary', type: 'button', onclick: decide(d, l.memberId, 'approve') }, l.status === 'pending' ? 'Approve' : 'Allow again'),
            l.status !== 'rejected' && !me && h('button', {
              class: 'btn', type: 'button', 'aria-label': `Turn off ${who.name} on ${d.name}`,
              onclick: (event) => (l.status === 'pending' || confirm(`Turn off ${who.name} on “${d.name}”? They’re signed out there; everyone else keeps it.`)) && decide(d, l.memberId, 'reject')(event),
            }, l.status === 'pending' ? 'Reject' : 'Turn off'));
        }),
        others.length > 0 && h('div', { class: 'row device-add' },
          h('span', { class: 'muted small' }, 'Let someone else use it:'), pick,
          h('button', { class: 'btn', type: 'button', onclick: (event) => decide(d, pick.value, 'approve')(event) }, 'Allow'))));
  };
  return h('section', { class: 'panel' },
    h('h2', {}, 'Devices'),
    screen.form === 'pair' ? pairForm() : h('button', { class: 'btn btn-primary', type: 'button', onclick: () => openForm('pair') }, 'Add a device'),
    devices.map(card),
    devices.some((d) => d.shared === 'approved') && nightForm());
}

/** Approves a new device by the code it shows, for chosen people, as the family screen or as a wall display. */
function pairForm() {
  const code = h('input', { required: true, inputMode: 'numeric', autocomplete: 'off', pattern: '\\d{3} ?\\d{3}', maxLength: 7, placeholder: '123 456' });
  const shared = h('input', { type: 'checkbox' });
  const display = h('input', { type: 'checkbox' });
  const people = state.members.map((m) => ({ m, box: h('input', { type: 'checkbox' }) }));
  const sync = () => {
    people.forEach(({ box }) => { box.disabled = shared.checked || display.checked; });
    shared.disabled = display.checked;
    display.disabled = shared.checked;
  };
  shared.addEventListener('change', sync);
  display.addEventListener('change', sync);
  const error = errorLine();
  const close = () => { screen = { name: 'picker' }; return refresh(); };
  const check = (box, ...label) => h('label', { class: 'check' }, box, ...label);
  return h('form', {
    class: 'subform',
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      const body = { code: code.value.replace(/\s/g, '') };
      if (shared.checked) body.shared = true;
      else if (display.checked) body.display = true;
      else body.memberIds = people.filter(({ box }) => box.checked).map(({ m }) => m.id);
      try {
        await api('/devices/pair', { method: 'POST', body });
        await close();
      } catch (err) {
        fail(error, err);
      }
    },
  },
  h('b', {}, 'Add a device'),
  h('p', { class: 'muted small' }, 'Open Family Flow on the new device and choose Ask to join. A wall display shows its code by itself. Type the code here.'),
  field('Code on the new device', code),
  h('fieldset', { class: 'field' }, h('legend', {}, 'Who uses it'), h('div', { class: 'checks' },
    people.map(({ m, box }) => check(box, avatar(m), m.name)),
    check(shared, 'The family screen: anyone there sees the family’s day'),
    check(display, 'A wall display: shows the family’s day, and nobody uses it'))),
  error,
  h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', type: 'submit' }, 'Approve'),
    h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel')));
}

function renameForm(device) {
  const name = h('input', { required: true, maxLength: 40, value: device.name });
  const error = errorLine();
  const close = () => { screen = { name: 'picker' }; return refresh(); };
  return h('form', {
    class: 'subform',
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      try {
        await api(`/devices/${device.id}`, { method: 'PATCH', body: { name: name.value } });
        await close();
      } catch (err) {
        fail(error, err);
      }
    },
  },
  h('b', {}, 'Rename device'),
  field('Name', name), error,
  h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save'),
    h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel')));
}

function nightForm() {
  const start = h('input', { type: 'time', required: true, value: state.nightStart ?? '20:30' });
  const end = h('input', { type: 'time', required: true, value: state.nightEnd ?? '06:30' });
  const error = errorLine();
  return h('form', {
    class: 'row night-form',
    onsubmit: async (e) => {
      e.preventDefault();
      try {
        await api('/household/night', { method: 'PUT', body: { nightStart: start.value, nightEnd: end.value } });
        await refresh();
      } catch (err) {
        fail(error, err);
      }
    },
  }, h('div', { class: 'grow' }, field('Screen night from', start)), h('div', { class: 'grow' }, field('until', end)), h('button', { class: 'btn', type: 'submit' }, 'Save'), error);
}

const dayName = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

function amountText(detail) {
  if (!detail) return '';
  const sign = detail.amount < 0 ? '−' : '';
  const n = Math.abs(detail.amount);
  if (detail.kind === 'cents') return `${sign}$${(n / 100).toFixed(2)}`;
  if (detail.kind === 'minutes') return `${sign}${n} min`;
  return `${sign}★ ${n}`;
}

function describe(entry) {
  const actor = entry.actor.name ?? 'Family Flow';
  const target = entry.target?.name ?? '';
  switch (entry.action) {
    case 'household.created': return `${target} created the family`;
    case 'member.created': return `${actor} added ${target}`;
    case 'member.updated': return `${actor} changed ${target}’s ${Object.keys(entry.detail ?? {}).join(', ') || 'details'}`;
    case 'member.removed': return `${actor} removed ${target}`;
    case 'member.locked': return `${target} was locked for a minute after 5 wrong PINs on “${actor}”`;
    case 'device.requested': return `“${actor}” asked for access for ${target}`;
    case 'device.claimed': return `${target} set up “${actor}” as the first admin device`;
    case 'device.paired': return `${actor} approved “${target}” with its code, for ${entry.detail?.for}`;
    case 'device.approved': return `${actor} approved “${target}” for ${entry.detail?.for}`;
    case 'device.rejected': return `${actor} turned off “${target}” for ${entry.detail?.for}`;
    case 'device.revoked': return `${actor} revoked “${target}”`;
    case 'device.theme': return `${actor} set “${target}” to ${{ system: 'follow the device’s theme', light: 'light', dark: 'dark' }[entry.detail?.theme] ?? entry.detail?.theme}`;
    case 'device.renamed': return `${actor} renamed “${entry.detail?.from}” to “${target}”`;
    case 'task.created': return `${actor} gave ${entry.detail?.for} “${target}” for ${dayName(entry.detail?.date)}`;
    case 'task.deleted': return `${actor} deleted “${target}”`;
    case 'task.completed': return `${actor} ${entry.detail?.for ? `marked “${target}” done for ${entry.detail.for}` : `did “${target}”`}${entry.detail?.afterGoneAt ? ', after Gone at' : entry.detail?.late ? ', late' : ''}`;
    case 'task.undone': return `${actor} undid “${target}”`;
    case 'task.approved': return `${actor} approved “${target}”`;
    case 'task.rejected': return `${actor} sent back “${target}”`;
    case 'routine.created': return `${actor} added ${entry.detail?.kind === 'optional' ? 'the job' : 'the task'} “${target}”`;
    case 'routine.updated': return `${actor} changed “${target}”`;
    case 'routine.deleted': return `${actor} deleted the routine “${target}”`;
    case 'job.taken': return `${actor} took the job “${target}”`;
    case 'job.given_back': return `${actor} put “${target}” back on the job board`;
    case 'rule.created': return `${actor} added the house rule “${target}” (−★ ${entry.detail?.cost})`;
    case 'rule.updated': return `${actor} changed the house rule “${target}”`;
    case 'rule.deleted': return `${actor} removed the house rule “${target}”`;
    case 'rewards.penalty': return `${actor} took ${amountText(entry.detail).replace('−', '')} from ${target}: ${entry.detail?.rule}`;
    case 'day.changed': return `${actor} set ${dayName(target)} to ${(entry.detail?.types ?? []).map((t) => t[0].toUpperCase() + t.slice(1)).join(', ') || 'nothing'} for ${entry.detail?.for}`;
    case 'reward.requested': return `${actor} asked for “${target}” (★ ${entry.detail?.cost})`;
    case 'reward.cancelled': return `${actor} cancelled the request for “${target}”`;
    case 'reward.approved': return `${actor} approved “${target}” for ${entry.detail?.for}`;
    case 'reward.rejected': return `${actor} said not now to “${target}” for ${entry.detail?.for}`;
    case 'catalog.created': return `${actor} added “${target}” for ★ ${entry.detail?.cost}`;
    case 'catalog.updated': return `${actor} changed “${target}”`;
    case 'catalog.deleted': return `${actor} removed “${target}” from the rewards`;
    case 'rewards.payout': return `${actor} marked ${amountText(entry.detail)} ${entry.detail?.kind === 'cents' ? 'paid to' : 'used by'} ${target}${entry.detail?.note ? ` (${entry.detail.note})` : ''}`;
    case 'rewards.correction': return `${actor} corrected ${target}’s ${entry.detail?.kind === 'cents' ? 'money' : entry.detail?.kind === 'minutes' ? 'screen time' : 'stars'} by ${amountText(entry.detail)}${entry.detail?.note ? ` (${entry.detail.note})` : ''}`;
    case 'rewards.settings': return `${actor} set the all-done bonus to ★ ${entry.detail?.bonusPoints}`;
    case 'event.created': return `${actor} added “${target}” on ${dayName(entry.detail?.date)}`;
    case 'event.updated': return `${actor} changed “${target}”`;
    case 'event.skipped': return `${actor} removed “${target}” on ${dayName(entry.detail?.date)} only`;
    case 'event.deleted': return `${actor} deleted “${target}”`;
    case 'feed.added': return `${actor} added the calendar link “${target}”`;
    case 'feed.removed': return `${actor} removed the calendar link “${target}”`;
    case 'household.location': return `${actor} set the town to ${entry.detail?.name}`;
    case 'list.created': return `${actor} made the list “${target}”`;
    case 'list.renamed': return `${actor} renamed “${entry.detail?.from}” to “${target}”`;
    case 'list.deleted': return `${actor} deleted the list “${target}”`;
    case 'list.cleared': return `${actor} cleared ${entry.detail?.count} done from “${target}”`;
    case 'agent.connected': return `${actor} connected Claude as “${target}”${entry.detail?.onItsOwn ? ', on its own' : ''}`;
    case 'ai.limit': return entry.detail?.tokens ? `${actor} set Claude’s monthly limit to ${entry.detail.tokens.toLocaleString()} tokens` : `${actor} removed Claude’s monthly limit`;
    case 'ai.credential.set': return `${actor} set the family’s own Claude ${entry.detail?.kind === 'api_key' ? 'API key' : 'subscription'}`;
    case 'ai.credential.removed': return `${actor} removed the family’s own Claude credential`;
    case 'email.verified': return `${actor} confirmed their email for Claude`;
    case 'email.removed': return `${actor} removed their email for Claude`;
    case 'screen.requested': return `“${target}” asked to be the family screen`;
    case 'screen.approved': return `${actor} made “${target}” the family screen`;
    case 'screen.rejected': return `${actor} turned down “${target}” as the family screen`;
    case 'household.night': return `${actor} set the screen’s night to ${entry.detail?.nightStart}–${entry.detail?.nightEnd}`;
    case 'agent.disconnected': return `${actor} disconnected Claude “${target}”`;
    case 'household.summary': return `${actor} set the evening summary to ${entry.detail?.time}`;
    case 'day.reset': return `${actor} put ${dayName(target)} back to normal for ${entry.detail?.for}`;
    default: return `${actor}: ${entry.action}`;
  }
}

function activityPanel(entries) {
  return h('section', { class: 'panel' },
    h('h2', {}, 'Activity'),
    entries.slice(0, 20).map((e) => h('div', { class: 'item' },
      h('span', { class: 'grow' }, describe(e)),
      h('span', { class: 'muted small nowrap' }, timeAgo(e.at)))));
}

// A new layout redraws even with a form open; only text being typed holds it back.
const currentLayout = watchLayout(() => {
  if (state?.member && !typing()) render().catch(() => {});
});

// On a computer, Esc closes the side panel.
document.addEventListener('keydown', (event) => {
  if (!document.body.classList.contains('shell')) return;
  if (event.key === 'Escape' && screen.form) {
    screen = { name: 'picker' };
    refresh().catch(() => {});
  }
});

refresh().catch((err) => show(h('section', { class: 'panel' },
  h('p', { class: 'error' }, err.message),
  h('button', { class: 'btn', type: 'button', onclick: () => location.reload() }, 'Try again'))));

// Service workers need HTTPS or localhost. Over plain HTTP the app still works, just not offline.
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

// Countdowns and the undo window move with the clock, so a signed-in page redraws
// every 15 s, unless a form is open.
let lastOk = Date.now();
setInterval(() => {
  if (screen.form || typing() || document.visibilityState !== 'visible') return;
  if (state?.screen && !state.member) {
    refresh().then(() => { lastOk = Date.now(); }).catch((err) => {
      if (err.offline && !view.querySelector('.offline')) view.prepend(offlineBanner(lastOk));
    });
    return;
  }
  if (state?.member && !state.screen) render().catch(() => {});
}, 15_000);
