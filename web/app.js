import { api, avatar, guessDeviceName, h, timeAgo, useMembers } from './dom.js';
import { calendarPanel } from './calendar.js';
import { KID_SECTIONS, columnCount, dealColumns, kidRail, menuEmoji, kidTabBar, navOf, parseSection, sectionsFor, sideNav, waitingCount, watchLayout } from './layout.js';
import { claudePanel } from './claude.js';
import { applyScreenTheme, familyView, focusBar, offlineBanner } from './screen.js';
import { helpPage } from './help.js';
import { emailPanel } from './me.js';
import { COLORS, settingsPage } from './settings.js';
import { jobBoardPage, jobsEntry, loadBoard } from './jobs.js';
import { bell, notificationsPage, syncAppPush } from './notifications.js';
import { myRewardsPanel, rewardsActions, rewardsPage } from './rewards.js';
import { daysPanel, daysRange, loadTasks, myTasksPanel, routinesPanel } from './tasks.js';
import { greeting, kidGreeting, kidToday, parentToday, parentTodayPhone } from './today.js';
import { wizardHead, wizardView } from './wizard.js';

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
  useMembers(state.members);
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
  const onChange = () => { if (!screen.form && !typing() && !inWizard() && !pinOpen()) refresh().catch(() => {}); };
  stream.addEventListener('member.changed', onChange);
  stream.addEventListener('device.changed', onChange);
  stream.addEventListener('tasks.changed', onChange);
  stream.addEventListener('rewards.changed', onChange);
  stream.addEventListener('events.changed', onChange);
  stream.addEventListener('weather.changed', onChange);
  stream.addEventListener('mail.changed', onChange);
  stream.addEventListener('notifications.changed', onChange);
}

/** The setup wizard keeps picks that aren't saved yet, so only its own saves redraw it. */
const inWizard = () => Boolean(state?.member && state.setupStep);

/** True while a text box has focus and something typed in it, which a redraw would wipe. */
function typing() {
  const el = document.activeElement;
  return Boolean(el?.matches('input:not([type=checkbox]), textarea') && el.value);
}

/** True while the PIN pad is up. A redraw would wipe the digits pressed so far. */
function pinOpen() {
  return screen.name === 'pin' && !state?.member;
}

let focus = null;

async function render() {
  focus?.stop();
  focus = null;
  clearTimeout(joinTimer);
  applyScreenTheme(state.screen, state.device?.theme);
  document.body.classList.toggle('on-screen', Boolean(state.screen && !state.member));
  if (!state.member || state.screen) document.body.classList.remove('shell', 'framed');
  document.body.classList.toggle('signed-out', !state.member && !state.screen);
  const invite = inviteToken();
  if (invite) return show(await inviteView(invite));
  if (state.setupNeeded) return show(setupView());
  // A wall display has its own page; the app has nothing for it.
  if (state.device?.display) return location.replace('/display');
  if (state.screen && state.member) return show(...await focusView());
  // A new admin finishes the setup wizard before the app; it sits narrow, like setup, with no menu.
  if (state.member && state.setupStep) {
    document.body.classList.remove('shell', 'framed');
    document.body.classList.add('signed-out');
    return show(await wizardView({ state, refresh, rerender: () => render() }));
  }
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

/** The admin's colour, from the same palette as the family form. */
function colorPicker() {
  const palette = Object.keys(COLORS);
  let color = palette[0];
  const node = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Your colour' });
  const paint = () => node.replaceChildren(...palette.map((c) => h('button', {
    class: 'swatch', type: 'button', role: 'radio', 'aria-checked': String(c === color), 'aria-label': COLORS[c], style: `background:${c}`,
    onclick: () => { color = c; paint(); },
  })));
  paint();
  return { node, value: () => color };
}

/** The form that creates a family and its admin, for first-run setup and for an invite. */
function familyForm({ heading, intro, submit }) {
  const family = h('input', { required: true, maxLength: 80, placeholder: 'The Rivers', autocomplete: 'off' });
  const name = h('input', { required: true, maxLength: 40, autocomplete: 'given-name' });
  const color = colorPicker();
  const pin = pinInput({ required: true });
  const pin2 = pinInput({ required: true });
  const error = errorLine();
  const button = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Create our family');
  return h('form', {
    class: 'panel wizard',
    'aria-label': heading,
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      if (pin.value !== pin2.value) return fail(error, new Error('The two PINs don’t match.'));
      button.disabled = true;
      try {
        await submit({
          deviceName: guessDeviceName(),
          // The next step can change it, from the town or by hand.
          household: { name: family.value, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
          admin: { name: name.value, pin: pin.value, color: color.value() },
        });
      } catch (err) {
        fail(error, err);
        button.disabled = false;
      }
    },
  },
  ...wizardHead(1, heading),
  ...intro.map((line) => h('p', { class: 'muted' }, line)),
  field('Family name', family), field('Your name', name), field('Your colour', color.node),
  field('Your 4-digit PIN', pin), field('PIN again', pin2), error, button);
}

function setupView() {
  return familyForm({
    heading: 'Let’s set up your family',
    intro: ['You’ll be the admin. Next you’ll add your town, everyone else and a first routine. It takes about 10 minutes.'],
    submit: async (body) => {
      await api('/setup', { method: 'POST', body });
      await refresh();
    },
  });
}

// --- An invite to host a family here -----------------------------------------

const inviteToken = () => location.hash.match(/^#\/invite\/([\w-]{1,128})$/)?.[1] ?? null;

// Where this device is in the invite: emailing a code, typing it, then naming the family.
let inviteStep = null;

function leaveInvite() {
  inviteStep = null;
  history.replaceState(null, '', '#today');
  ({ section, sub } = parseSection('today'));
  render().catch(() => {});
}

const invitePanel = (heading, ...body) => h('section', { class: 'panel', 'aria-label': 'Invite' }, h('h2', {}, heading), ...body);

async function inviteView(token) {
  if (state.device) {
    return invitePanel('This device already has a family',
      h('p', { class: 'muted' }, 'An invite sets up a new family. Open the link on a phone or computer that isn’t set up in Family Flow yet.'),
      h('button', { class: 'btn', type: 'button', onclick: leaveInvite }, 'Go to Family Flow'));
  }
  if (inviteStep?.token !== token) {
    let invite;
    try {
      invite = await api(`/invites/${encodeURIComponent(token)}`);
    } catch (err) {
      return invitePanel('Can’t open this invite', h('p', { class: 'muted' }, err.message));
    }
    if (!invite.live) {
      return invitePanel('This invite link doesn’t work any more',
        h('p', { class: 'muted' }, 'It was already used, it expired, or it was taken back. Ask whoever sent it for a new link.'));
    }
    inviteStep = { token, step: 'send', email: invite.email };
  }
  const path = `/invites/${encodeURIComponent(token)}`;
  const go = (next) => { Object.assign(inviteStep, next); render().catch(() => {}); };
  const error = errorLine();

  if (inviteStep.step === 'send') {
    const button = h('button', {
      class: 'btn btn-primary', type: 'button',
      onclick: async () => {
        error.hidden = true;
        button.disabled = true;
        try {
          await api(`${path}/code`, { method: 'POST' });
          go({ step: 'code' });
        } catch (err) {
          fail(error, err);
          button.disabled = false;
        }
      },
    }, 'Email me a code');
    return invitePanel('You’re invited to Family Flow',
      h('p', { class: 'muted' }, `This invite was sent to ${inviteStep.email}. To check it’s you, we’ll email a 6-digit code there.`),
      error, button);
  }

  if (inviteStep.step === 'code') {
    const code = h('input', { required: true, inputMode: 'numeric', pattern: '\\d{6}', maxLength: 6, autocomplete: 'one-time-code' });
    const note = h('p', { class: 'muted small', role: 'status' });
    const resend = h('button', {
      class: 'btn', type: 'button',
      onclick: async () => {
        error.hidden = true;
        note.textContent = '';
        try {
          await api(`${path}/code`, { method: 'POST' });
          note.textContent = 'A new code is on its way.';
        } catch (err) {
          fail(error, err);
        }
      },
    }, 'Send a new code');
    return h('form', {
      class: 'panel',
      'aria-label': 'Invite code',
      onsubmit: async (event) => {
        event.preventDefault();
        error.hidden = true;
        try {
          const { invitedBy } = await api(`${path}/verify`, { method: 'POST', body: { code: code.value.trim() } });
          go({ step: 'form', code: code.value.trim(), invitedBy });
        } catch (err) {
          fail(error, err);
        }
      },
    },
    h('h2', {}, 'Check your email'),
    h('p', { class: 'muted' }, `We sent a 6-digit code to ${inviteStep.email}. It works for 30 minutes.`),
    field('Code from the email', code), error, note,
    h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Continue'), resend));
  }

  return familyForm({
    heading: inviteStep.invitedBy ? `You’re invited by ${inviteStep.invitedBy}` : 'You’re invited to Family Flow',
    intro: ['Name your family and set yourself up. Your family’s things stay yours: nobody else on this server sees them.',
      'You’ll be the admin. Next you’ll add your town, everyone else and a first routine. It takes about 10 minutes.'],
    submit: async (body) => {
      await api(`${path}/accept`, { method: 'POST', body: { ...body, code: inviteStep.code } });
      inviteStep = null;
      history.replaceState(null, '', '#today');
      ({ section, sub } = parseSection('today'));
      await refresh();
    },
  });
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
      h('p', { class: 'muted' }, `On their own device, an admin opens Settings › Devices, picks Add a device and types it in. Then you sign in here with your PIN.`),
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

// The section in the address wins, so a link like #settings/devices opens it. Otherwise the
// section last opened in this browser, kept as a convenience.
let { section, sub } = parseSection(location.hash || (() => {
  try {
    return localStorage.getItem('ff.section') || 'today';
  } catch {
    return 'today';
  }
})());
if (!section) section = 'today';
let drawerOpened = false;
function openNotifications() {
  goSection('notifications');
}

function goSection(key) {
  ({ section, sub } = parseSection(key));
  try {
    localStorage.setItem('ff.section', key);
  } catch {
    // A private window keeps no storage; the section just resets next time.
  }
  if (location.hash !== `#${key}`) history.replaceState(null, '', `#${key}`);
  screen = { name: 'picker' };
  // A new page starts at its top, so its back link is in view.
  window.scrollTo(0, 0);
  render().catch(() => {});
}

/** A section this person can't open, from the address or an old visit, shows Today and says so in the address. */
function fallBackToToday() {
  section = 'today';
  sub = '';
  history.replaceState(null, '', '#today');
}

window.addEventListener('hashchange', () => {
  const key = location.hash.slice(1);
  if (inviteToken()) render().catch(() => {});
  else if (key && key !== [section, sub].filter(Boolean).join('/')) goSection(key);
});

function openForm(form, toSection) {
  if (toSection) {
    section = toSection;
    sub = '';
    // Without this the hash still names the old section, and going back to it does nothing.
    history.replaceState(null, '', `#${toSection}`);
  }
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
  const nav = navOf(window.innerWidth);
  document.body.classList.toggle('shell', shell);
  document.body.classList.add('framed');
  const rerender = () => { if (!screen.form) render().catch(() => {}); };
  const notices = await bell({ openNotifications });
  const signOutNow = async () => {
    await api('/session', { method: 'DELETE' });
    screen = { name: 'picker' };
    await refresh();
  };
  const signOut = h('button', { class: 'btn', type: 'button', onclick: signOutNow }, 'Sign out');
  const devices = me.role === 'admin' ? await api('/devices').then((r) => r.devices).catch(() => []) : [];
  const ctx = {
    state,
    layout,
    shell,
    sub,
    devices,
    tasks: await loadTasks({ yesterday: state.member.role !== 'kid' }),
    form: screen.form,
    openForm,
    closeForm: () => { screen = { name: 'picker' }; },
    rerender,
    refresh,
    goSection,
    openNotifications,
  };
  // In the Android app, Firebase may have given this phone a new token since last time.
  syncAppPush(me);
  if (!shell) return narrowView(ctx, notices, signOut, layout, nav);

  if (!sectionsFor(me.role).some((s) => s.key === section)) fallBackToToday();
  const waiting = ctx.tasks.tasks.filter((t) => t.review === 'pending').length;
  const content = section === 'today' ? await parentToday(ctx)
    : section === 'settings' ? await settingsPage(ctx)
      : section === 'help' ? helpPage(ctx)
      : section === 'rewards' ? await rewardsPage(ctx)
      : columns(section === 'notifications' ? await notificationsPage(ctx, notices.data) : await sectionPanels(section, ctx, layout),
      layout, { full: section === 'calendar' || section === 'activity' });
  // Today carries its own greeting in its grid; other sections get the bar.
  const top = section === 'rewards' ? h('header', { class: 'topbar page-bar' }, h('h1', {}, 'Rewards'), ...rewardsActions(ctx), notices.button)
    : section !== 'today' && h('header', { class: 'topbar' },
    h('div', { class: 'topbar-hello' },
      h('span', { class: 'muted small block' }, new Date(`${ctx.tasks.today}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })),
      h('h1', {}, `Hi, ${me.name}`)),
    h('span', { class: 'grow' }),
    notices.button);
  return [h('div', { class: `frame with-nav app-shell${screen.form ? ' drawer-open' : ''}${section === 'calendar' || section === 'settings' ? ' overlay-drawer' : ''}` },
    sideNav({
      role: me.role, current: section, household: state.household.name, onPick: goSection,
      badges: { today: waiting, notifications: notices.data.unread, settings: waitingCount(devices) },
      onSignOut: signOutNow,
    }),
    h('main', { class: `shell-main${section === 'today' ? ' today-main' : ''}` }, top, content))];
}

const TABS = [['today', '🏠', 'Today'], ['calendar', '📅', 'Calendar'], ['routines', '✅', 'Routines'], ['rewards', '⭐', 'Rewards'], ['more', '☰', 'More']];

/** A kid's stars; a tap opens their rewards. */
async function starsChip(ctx) {
  const { points } = await api(`/rewards/members/${ctx.state.member.id}`).catch(() => ({ points: 0 }));
  return h('button', { class: 'top-chip stars-chip', type: 'button', 'aria-label': `${points} stars, open rewards`, onclick: () => goSection('rewards') }, `★ ${points}`);
}

function tabBar(current, badges) {
  return h('nav', { class: 'tabbar', 'aria-label': 'Sections' }, TABS.map(([key, emoji, label]) => h('button', {
    type: 'button', 'aria-current': key === current ? 'page' : false, onclick: () => goSection(key),
  }, menuEmoji(emoji), h('span', {}, label), badges[key] ? h('span', { class: 'tab-badge' }, String(badges[key])) : null)));
}

function moreMenu(role, signOut, badges) {
  const inTabs = new Set(TABS.map(([key]) => key));
  return h('section', { class: 'panel' },
    h('h2', {}, 'More'),
    sectionsFor(role).filter((s) => !inTabs.has(s.key)).map((s) => h('button', {
      class: 'list-link', type: 'button', 'aria-label': badges[s.key] ? `${s.label}, ${badges[s.key]} waiting` : s.label, onclick: () => goSection(s.key),
    }, menuEmoji(s.emoji), h('span', { class: 'grow' }, s.label), badges[s.key] ? h('span', { class: 'chip chip-accent' }, String(badges[s.key])) : null, h('span', { 'aria-hidden': 'true' }, '›'))),
    signOut);
}

/**
 * Phones, tablets, and kids on any screen: Today on one page, everything else a tap away.
 * The menu is a tab bar under 600 px and a rail from there.
 */
async function narrowView(ctx, notices, signOut, layout, nav) {
  const me = ctx.state.member;
  const kid = me.role === 'kid';
  const allowed = kid ? KID_SECTIONS.map((s) => s.key) : [...sectionsFor(me.role).map((s) => s.key), 'more'];
  if (!allowed.includes(section)) fallBackToToday();
  // Fixed for this render: a tap may change the section while it awaits.
  const current = section;
  const waiting = ctx.tasks.tasks.filter((t) => t.review === 'pending').length;
  const wide = layout === 'laptop' || layout === 'wide';
  const rail = nav !== 'tabs';
  const board = kid ? await loadBoard(me.id).catch(() => ({ jobs: [] })) : null;
  if (kid) signOut.textContent = 'Done';
  // A kid's rail carries the avatar, the bell and Done, so the header drops them.
  // A parent's Today has the date in its Now card, so its header greets instead.
  const greets = !kid && current === 'today';
  const onKidToday = kid && current === 'today';
  const stars = kid ? await starsChip(ctx) : null;
  const head = current === 'rewards' ? h('header', { class: 'page-bar' },
    kid && !rail && avatar(me, 'avatar-lg'),
    h('h1', {}, 'Rewards'),
    !(kid && rail) && notices.button,
    kid ? !rail && signOut : rewardsActions(ctx))
    : !(rail && onKidToday && wide) && h('header', { class: `narrow-head${kid ? ' kid-head' : ''}` },
    kid && !rail && avatar(me, 'avatar-lg'),
    h('div', { class: 'grow' },
      h('span', { class: `muted small block${greets ? ' keep' : ''}` }, greets
        ? greeting(Date.parse(ctx.tasks.now) || Date.now(), ctx.state.household.timezone)
        : new Date(`${ctx.tasks.today}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })),
      h('h1', { class: 'hello' }, onKidToday ? kidGreeting(Date.parse(ctx.tasks.now) || Date.now(), ctx.state.household.timezone, me.name) : `Hi, ${me.name}`)),
    stars,
    !(kid && rail) && notices.button,
    kid && !rail && signOut);

  let body;
  if (onKidToday) {
    body = await kidToday(ctx, { wide, jobs: await jobsEntry(ctx, board) });
    // Under 600 px a kid's tabs have no room for Help, so it closes Today instead.
    if (!rail) body = [...[body].flat(), h('a', { class: 'help-foot', href: '#help', onclick: (e) => { e.preventDefault(); goSection('help'); } }, h('span', { 'aria-hidden': 'true' }, '❓ '), 'Help')];
  } else if (current === 'today') {
    body = await parentTodayPhone(ctx);
  } else if (current === 'notifications') {
    body = [columns(await notificationsPage(ctx, notices.data), layout)];
  } else if (current === 'more') {
    body = [moreMenu(me.role, signOut, { settings: waitingCount(ctx.devices) })];
  } else if (current === 'settings') {
    body = [await settingsPage(ctx)];
  } else if (current === 'help') {
    body = [helpPage(ctx)];
  } else if (kid && current === 'jobs') {
    body = await jobBoardPage(ctx, board);
  } else if (kid && current === 'rewards') {
    body = (await Promise.all([myRewardsPanel(ctx), emailPanel(ctx)])).filter(Boolean);
  } else if (kid) {
    body = [columns([await calendarPanel(ctx)], layout)];
  } else if (current === 'rewards') {
    body = [await rewardsPage(ctx)];
  } else {
    body = [columns(await sectionPanels(current, ctx, layout), layout, { full: current === 'calendar' || current === 'activity' })];
  }

  const flow = (...parts) => h('div', { class: 'frame-flow' }, ...parts.filter(Boolean));
  if (kid) {
    const badges = { jobs: board.jobs.filter((j) => j.status === 'open').length, notifications: notices.data.unread };
    if (rail) {
      const menu = kidRail({
        me: [avatar(me, 'avatar-lg'), h('b', {}, me.name), h('span', { class: 'rail-stars' }, stars.textContent)],
        current, onPick: goSection, badges, onDone: () => signOut.click(),
      });
      return [h('div', { class: 'frame with-nav kid-frame' }, menu,
        wide ? h('div', { class: `kid-main${onKidToday ? ' kid-today' : ''}` }, head, ...body) : flow(head, ...body))];
    }
    return [h('div', { class: 'frame' }, flow(head, ...body), kidTabBar({ current, onPick: goSection, badges }))];
  }
  if (rail) {
    const menu = sideNav({
      role: me.role, current, household: ctx.state.household.name, onPick: goSection,
      badges: { today: waiting, notifications: notices.data.unread, settings: waitingCount(ctx.devices) },
      onSignOut: () => signOut.click(),
    });
    return [h('div', { class: 'frame with-nav' }, menu, flow(head, ...body))];
  }
  const inMore = ['settings', 'claude', 'activity', 'notifications', 'help'].includes(current);
  return [h('div', { class: 'frame' }, flow(head, ...body), tabBar(inMore ? 'more' : current, { today: waiting, more: waitingCount(ctx.devices) }))];
}

/** What each section shows. Only that section's data is fetched. */
async function sectionPanels(key, ctx, layout) {
  switch (key) {
    case 'calendar': return [await calendarPanel(ctx)];
    case 'routines': {
      const { from, to } = daysRange(ctx.tasks.today);
      const [routines, days] = await Promise.all([api('/routines').then((r) => r.routines), api(`/days?from=${from}&to=${to}`).then((r) => r.days)]);
      return [routinesPanel(ctx, routines), daysPanel(ctx, days)];
    }
    case 'claude': return Promise.all([claudePanel(ctx), emailPanel(ctx)]);
    case 'activity': return [activityPanel((await api('/audit')).entries)];
    default: return [];
  }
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
    case 'invite.created': return `${actor} made an invite link for “${target}”`;
    case 'invite.revoked': return `${actor} revoked the invite link for “${target}”`;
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
    case 'household.setup.done': return `${actor} finished setting up the family`;
    case 'household.timezone': return `${actor} set the time zone to ${entry.detail?.timezone}`;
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
  if (state?.member && !typing() && !inWizard()) render().catch(() => {});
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
  if (screen.form || typing() || inWizard() || pinOpen() || document.visibilityState !== 'visible') return;
  if (state?.screen && !state.member) {
    refresh().then(() => { lastOk = Date.now(); }).catch((err) => {
      if (err.offline && !view.querySelector('.offline')) view.prepend(offlineBanner(lastOk));
    });
    return;
  }
  if (state?.member && !state.screen) render().catch(() => {});
}, 15_000);
