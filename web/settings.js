import { api, avatar, h, timeAgo } from './dom.js';
import { STALE_DAYS, groupDevices, icon, settingsTabs, waitingCount } from './layout.js';
import { weatherCard } from './calendar.js';
import { claudePanel } from './claude.js';
import { emailPanel } from './me.js';
import { familyClaudePanel } from './usage.js';

export const COLORS = { '#6ca8ff': 'Blue', '#f2a65a': 'Orange', '#7fd1ae': 'Green', '#d7a6f5': 'Purple', '#f4e3a1': 'Yellow', '#f28b82': 'Red' };
const ROLE_LABEL = { admin: 'Admin', parent: 'Parent', kid: 'Kid' };
const KIND_LABEL = { phone: 'Phone', tablet: 'Tablet', laptop: 'Laptop' };
const THEMES = [['system', 'Same as device'], ['light', 'Light'], ['dark', 'Dark']];
const LINK_LABEL = { approved: 'Can use it', pending: 'Asked to use it', rejected: 'Turned off' };

let fieldCount = 0;
function field(label, input) {
  // Explicit ids: wrapping alone doesn't name the input for every screen reader.
  if (!input.matches('input, select')) return h('div', { class: 'field' }, h('span', {}, label), input);
  input.id = `settings-field-${++fieldCount}`;
  return h('div', { class: 'field' }, h('label', { htmlFor: input.id }, label), input);
}
const errorLine = () => h('p', { class: 'error', role: 'alert', hidden: true });
function fail(line, err) {
  line.textContent = err.message;
  line.hidden = false;
}
const pinInput = (props = {}) => h('input', { inputMode: 'numeric', pattern: '\\d{4}', maxLength: 4, autocomplete: 'off', ...props });
const shortDate = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Runs an action from a button, then redraws. `close` also shuts the open form. */
function act(ctx, fn, { close = true } = {}) {
  return async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await fn();
      if (close) ctx.closeForm();
      await ctx.refresh();
    } catch (err) {
      button.disabled = false;
      alert(err.message);
    }
  };
}

const memberOf = (ctx, id) => ctx.state.members.find((m) => m.id === id);
const nameOf = (ctx, id) => memberOf(ctx, id)?.name ?? 'Someone';

/** People asking to join a device. It leads an admin's Today and Settings › Devices. */
export function requestsPanel(ctx, devices) {
  const waiting = devices.flatMap((d) => d.members.filter((l) => l.status === 'pending').map((l) => ({ device: d, link: l })));
  if (!waiting.length) return null;
  const decide = (w, decision) => act(ctx, () => api(`/devices/${w.device.id}/members/${w.link.memberId}`, { method: 'POST', body: { decision } }), { close: false });
  return h('section', { class: 'panel accent' },
    h('h2', {}, 'Waiting for you'),
    waiting.map((w) => h('div', { class: 'item' },
      h('div', { class: 'grow' }, h('b', {}, `${nameOf(ctx, w.link.memberId)} on “${w.device.name}”`), h('span', { class: 'muted small block' }, `Asked ${timeAgo(w.link.requestedAt)}`)),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: decide(w, 'approve') }, 'Approve'),
      h('button', { class: 'btn', type: 'button', onclick: decide(w, 'reject') }, 'Reject'))));
}

function backLink(ctx, label, to) {
  return h('a', { class: 'back', href: `#${to}`, onclick: (e) => { e.preventDefault(); ctx.goSection(to); } }, `‹ ${label}`);
}

/**
 * Settings, admins only. Four tabs from a tablet up; on a phone a list of the
 * four, each its own page. `ctx.sub` is the part of the address after #settings/.
 */
export async function settingsPage(ctx) {
  const devices = ctx.devices;
  const [tab, deviceId] = ctx.sub.split('/');
  const phone = ctx.layout === 'phone';
  const tabs = settingsTabs(ctx.state.member);
  if (phone && !tabs.some((t) => t.key === tab)) return phoneIndex(ctx, devices);
  const current = tabs.find((t) => t.key === tab) ?? tabs[0];

  if (current.key === 'devices' && deviceId && !ctx.shell) {
    const device = devices.find((d) => d.id === deviceId);
    if (device) return h('div', { class: 'settings' }, backLink(ctx, 'Devices', 'settings/devices'), devicePanel(ctx, device, { page: true }));
  }

  const waiting = waitingCount(devices);
  const head = phone
    ? [backLink(ctx, 'Settings', 'settings'), h('h1', { class: 'settings-title' }, current.label)]
    : [h('div', { class: 'set-head' }, h('h1', { class: 'settings-title' }, 'Settings'),
      h('p', { class: 'muted small' }, 'Only admins see this. Make someone an admin with Edit › Role.')),
    h('nav', { class: 'stabs', 'aria-label': 'Settings' }, tabs.map((t) => {
      const count = t.key === 'devices' ? waiting : 0;
      return h('a', {
        href: `#settings/${t.key}`, 'aria-current': t.key === current.key ? 'page' : false,
        'aria-label': count ? `${t.label}, ${count} waiting` : t.label,
        onclick: (e) => { e.preventDefault(); ctx.goSection(`settings/${t.key}`); },
      }, h('span', { class: 'em', 'aria-hidden': 'true' }, t.emoji), t.label, count ? h('span', { class: 'n', 'aria-hidden': 'true' }, String(count)) : null);
    }))];
  const body = current.key === 'family' ? familyTab(ctx, devices)
    : current.key === 'devices' ? devicesTab(ctx, devices)
      : current.key === 'home' ? await homeTab(ctx)
        : current.key === 'families' ? await familiesTab(ctx)
          : await claudeTab(ctx);
  return h('div', { class: 'settings' }, head, body);
}

function phoneIndex(ctx, devices) {
  const { stale } = groupDevices(devices);
  const waiting = waitingCount(devices);
  const admins = ctx.state.members.filter((m) => m.role === 'admin').map((m) => m.name);
  const people = ctx.state.members.length;
  const lines = {
    family: `${people} ${people === 1 ? 'person' : 'people'} · ${admins.join(', ')} ${admins.length === 1 ? 'is the admin' : 'are admins'}`,
    devices: `${devices.length} ${devices.length === 1 ? 'device' : 'devices'}${stale.length ? ` · ${stale.length} not seen for ${STALE_DAYS} days` : ''}`,
    home: `Night ${ctx.state.nightStart ?? '20:30'}–${ctx.state.nightEnd ?? '06:30'} · screens, town, holidays, evening summary`,
    claude: 'Use, monthly limit, and your own email',
    families: 'The families on this server, and invites',
  };
  return h('div', { class: 'settings' },
    backLink(ctx, 'More', 'more'),
    h('div', {}, h('h1', { class: 'settings-title' }, 'Settings'), h('p', { class: 'muted small' }, 'Only admins see this.')),
    requestsPanel(ctx, devices),
    h('div', { class: 'plist' }, settingsTabs(ctx.state.member).map((t) => {
      const count = t.key === 'devices' ? waiting : 0;
      return h('a', {
        class: 'prow', href: `#settings/${t.key}`, 'aria-label': count ? `${t.label}, ${count} waiting` : t.label,
        onclick: (e) => { e.preventDefault(); ctx.goSection(`settings/${t.key}`); },
      }, h('span', { class: 'em', 'aria-hidden': 'true' }, t.emoji), h('span', {}, h('b', {}, t.label), h('small', {}, lines[t.key])),
      h('span', { class: 'row' }, count ? h('span', { class: 'chip chip-warn' }, `${count} waiting`) : null, h('span', { class: 'go', 'aria-hidden': 'true' }, '›')));
    })));
}

// --- Family -------------------------------------------------------------------

function familyTab(ctx, devices) {
  const { members } = ctx.state;
  const screens = devices.some((d) => d.display && !d.readOnly);
  const signedIn = (m) => {
    const n = devices.filter((d) => d.members.some((l) => l.memberId === m.id && l.status === 'approved')).length;
    const own = n ? `${n} ${n === 1 ? 'device' : 'devices'}` : 'No device of their own';
    return screens && m.role === 'kid' ? `${own}, and the shared screen` : own;
  };
  const birthday = (m) => (m.birthday ? new Date(`${m.birthday}T12:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }) : 'Not set');
  const open = (form) => () => ctx.openForm(form);
  const editing = ctx.form === 'new' ? memberForm(ctx, null) : members.some((m) => m.id === ctx.form) ? memberForm(ctx, memberOf(ctx, ctx.form)) : null;
  return [
    h('div', { class: 'set-row' },
      h('h2', { class: 'grow' }, `Family · ${members.length} ${members.length === 1 ? 'person' : 'people'}`),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: open('new') }, h('span', { 'aria-hidden': 'true' }, '+ '), 'Add someone')),
    editing,
    h('div', { class: 'member-cards' },
      members.map((m) => h('article', { class: 'member-card', 'aria-label': m.name },
        h('header', { class: 'row' }, avatar(m),
          h('span', { class: 'grow' }, h('b', { class: 'block' }, m.name),
            h('span', { class: 'muted small' }, `${ROLE_LABEL[m.role]}${m.id === ctx.state.member.id ? ' · you' : ''}`)),
          h('button', { class: 'btn', type: 'button', 'aria-label': `Edit ${m.name}`, onclick: open(m.id) }, 'Edit')),
        h('dl', {}, h('dt', {}, 'Signed in on'), h('dd', {}, signedIn(m)), h('dt', {}, 'Birthday'), h('dd', {}, birthday(m))))),
      h('button', { class: 'member-add', type: 'button', onclick: open('new') },
        h('span', { class: 'big', 'aria-hidden': 'true' }, '＋'), 'Add someone',
        h('span', { class: 'muted small' }, 'A parent, a kid, or a grandparent who helps'))),
    h('p', { class: 'muted small' }, 'Edit opens the form: name, role, colour, birthday, a new PIN, and Remove.'),
  ];
}

function memberForm(ctx, member) {
  const { state } = ctx;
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
  const close = () => { ctx.closeForm(); return ctx.refresh(); };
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
  h('b', {}, member ? `Edit ${member.name}` : 'Add someone'),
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

// --- Devices ------------------------------------------------------------------

const iconOf = (d) => (d.display ? (d.readOnly ? 'display' : 'screen') : d.kind ?? 'tablet');
const kindLine = (d) => (d.display ? (d.readOnly ? 'Shared screen · read-only' : 'Shared screen · kids sign in with their PIN')
  : `${KIND_LABEL[d.kind] ?? 'Device'} · added ${shortDate(d.createdAt)}`);
const themeLabel = (d) => THEMES.find(([v]) => v === (d.theme ?? 'system'))[1];
const deviceIcon = (d) => h('span', { class: `dev-ic${d.display ? ' shared' : ''}` }, icon(iconOf(d)));

function seen(d, stale) {
  const minutes = (Date.now() - Date.parse(d.lastSeenAt)) / 60000;
  const text = minutes < 1 ? 'Now' : stale ? `${Math.floor(minutes / 1440)} days ago` : timeAgo(d.lastSeenAt);
  return h('span', { class: `seen${stale ? ' old' : ''}` }, h('span', { class: `dot${stale ? ' old' : minutes < 30 ? ' on' : ''}`, 'aria-hidden': 'true' }), text);
}

function whoUses(ctx, d) {
  if (d.display) return h('span', { class: 'dev-who' }, h('span', { class: 't' }, d.readOnly ? 'Nobody signs in' : 'Kids, with their PIN'));
  const links = d.members.filter((l) => memberOf(ctx, l.memberId));
  const using = links.filter((l) => l.status === 'approved');
  const asking = links.filter((l) => l.status === 'pending');
  const off = links.filter((l) => l.status === 'rejected');
  const faces = [...using, ...asking, ...off].slice(0, 4);
  const names = using.map((l) => nameOf(ctx, l.memberId)).join(', ');
  const text = names || (off.length ? `Nobody · ${off.map((l) => nameOf(ctx, l.memberId)).join(', ')} turned off` : 'Nobody yet');
  return h('span', { class: 'dev-who' },
    faces.length > 0 && h('span', { class: 'faces', 'aria-hidden': 'true' }, faces.map((l) => {
      const face = avatar(memberOf(ctx, l.memberId));
      if (l.status === 'pending') face.classList.add('ask');
      if (l.status === 'rejected') face.classList.add('off');
      return face;
    })),
    h('span', { class: 't' }, text),
    asking.map((l) => h('span', { class: 'chip chip-warn' }, `${nameOf(ctx, l.memberId)} asks`)));
}

function devicesTab(ctx, devices) {
  const groups = groupDevices(devices);
  const manage = (d) => () => (ctx.shell ? ctx.openForm(`device:${d.id}`) : ctx.goSection(`settings/devices/${d.id}`));
  const selected = ctx.form?.startsWith('device:') ? ctx.form.slice(7) : null;
  const row = (d, stale = false) => h('div', {
    class: `dev-cols dev-row${stale ? ' stale' : ''}${d.id === selected ? ' sel' : ''}`,
    // The Manage button is the keyboard's way in; a tap anywhere on the row does the same.
    onclick: (e) => { if (!e.target.closest('button')) manage(d)(); },
  },
  h('span', { class: 'dev-name' }, deviceIcon(d),
    h('span', {}, h('b', {}, d.name, d.current ? h('span', { class: 'chip chip-accent this-device' }, 'This device') : null), h('small', {}, kindLine(d)))),
  whoUses(ctx, d),
  seen(d, stale),
  h('span', { class: 'theme-t' }, themeLabel(d)),
  h('button', { class: 'btn', type: 'button', 'aria-label': `Manage ${d.name}`, onclick: manage(d) }, 'Manage'));
  const group = (label, list, note, stale = false) => (list.length ? [
    h('div', { class: 'dev-group' }, h('span', { class: 'lbl' }, `${label} · ${list.length}`), note && h('span', { class: 'muted small' }, note)),
    ...list.map((d) => row(d, stale)),
  ] : []);
  const open = selected && devices.find((d) => d.id === selected);
  return [
    requestsPanel(ctx, devices),
    h('div', { class: 'set-row' },
      h('h2', { class: 'grow' }, `${devices.length} ${devices.length === 1 ? 'device' : 'devices'}`),
      h('span', { class: 'muted small hide-phone' }, 'Sorted by last seen'),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.openForm('pair') }, h('span', { 'aria-hidden': 'true' }, '+ '), 'Add a device')),
    ctx.form === 'pair' && pairForm(ctx),
    h('section', { class: 'panel dev-list', 'aria-label': 'Devices' },
      h('div', { class: 'dev-cols dev-th lbl', 'aria-hidden': 'true' }, h('span', {}, 'Device'), h('span', {}, 'Who uses it'), h('span', {}, 'Last seen'), h('span', {}, 'Theme'), h('span', {})),
      group('Shared screens', groups.shared, 'Anyone there sees the family’s day; kids open their own with a PIN'),
      group('In use', groups.inUse),
      group(`Not seen for ${STALE_DAYS} days`, groups.stale, 'Revoke one you no longer have, so nobody can sign in on it', true)),
    open && devicePanel(ctx, open),
  ];
}

/** One device's controls: in the side panel on a laptop, its own page on a phone or tablet. */
function devicePanel(ctx, d, { page = false } = {}) {
  const name = h('input', { required: true, maxLength: 40, value: d.name });
  const error = errorLine();
  const keep = (fn) => act(ctx, fn, { close: false });
  const decide = (memberId, decision) => keep(() => api(`/devices/${d.id}/members/${memberId}`, { method: 'POST', body: { decision } }));
  const close = () => { ctx.closeForm(); return ctx.refresh(); };

  const theme = h('div', { class: 'seg', role: 'group', 'aria-label': `Theme on ${d.name}` }, THEMES.map(([value, label]) => h('button', {
    type: 'button', 'aria-pressed': String((d.theme ?? 'system') === value),
    onclick: keep(() => api(`/devices/${d.id}`, { method: 'PATCH', body: { theme: value } })),
  }, label)));

  let people;
  if (d.display) {
    const readOnly = h('input', {
      type: 'checkbox', checked: d.readOnly,
      onchange: (event) => keep(() => api(`/devices/${d.id}`, { method: 'PATCH', body: { readOnly: event.currentTarget.checked } }))(event),
    });
    people = h('div', { class: 'field' },
      h('label', { class: 'check' }, readOnly, h('span', {}, h('b', { class: 'block' }, 'Read-only'),
        h('span', { class: 'muted small' }, 'For a screen nobody touches. It shows the family’s day, and no PIN opens anything.'))),
      h('p', { class: 'muted small' }, d.readOnly
        ? 'Nobody signs in here.'
        : 'Anyone there sees the family’s day. A kid taps their name and types their PIN for their own screen, which closes by itself.'));
  } else {
    const links = d.members.filter((l) => memberOf(ctx, l.memberId))
      .sort((a, b) => (a.status === 'pending' ? -1 : 0) - (b.status === 'pending' ? -1 : 0));
    const using = links.filter((l) => l.status === 'approved').length;
    const asking = links.filter((l) => l.status === 'pending').length;
    const others = ctx.state.members.filter((m) => !links.some((l) => l.memberId === m.id && l.status === 'approved'));
    const pick = h('select', { 'aria-label': `Who else may use ${d.name}` }, others.map((m) => h('option', { value: m.id }, m.name)));
    people = h('div', { class: 'field' },
      h('span', {}, `Who uses it · ${using}${asking ? `, and ${asking} asking` : ''}`),
      links.map((l) => {
        const me = d.current && l.memberId === ctx.state.member.id;
        const who = memberOf(ctx, l.memberId);
        const label = l.status === 'pending' ? `Asked ${timeAgo(l.requestedAt)}` : me ? 'You, right now' : LINK_LABEL[l.status];
        return h('div', { class: 'person-row' },
          avatar(who),
          h('span', { class: 'grow' }, h('b', { class: 'block' }, who.name), h('span', { class: 'muted small' }, label)),
          l.status !== 'approved' && h('button', { class: 'btn btn-primary', type: 'button', onclick: decide(l.memberId, 'approve') }, l.status === 'pending' ? 'Approve' : 'Allow again'),
          l.status !== 'rejected' && !me && h('button', {
            class: 'btn', type: 'button', 'aria-label': `${l.status === 'pending' ? 'Reject' : 'Turn off'} ${who.name} on ${d.name}`,
            onclick: (event) => (l.status === 'pending' || confirm(`Turn off ${who.name} on “${d.name}”? They’re signed out there; everyone else keeps it.`)) && decide(l.memberId, 'reject')(event),
          }, l.status === 'pending' ? 'Reject' : 'Turn off'));
      }),
      others.length > 0 && h('div', { class: 'row' }, pick,
        h('button', { class: 'btn', type: 'button', onclick: (event) => decide(pick.value, 'approve')(event) }, 'Allow')));
  }

  const revoke = async (event) => {
    if (!confirm(`Revoke “${d.name}”? Everyone is signed out of it, and it has to ask again.`)) return;
    await act(ctx, async () => {
      await api(`/devices/${d.id}`, { method: 'DELETE' });
      if (page) ctx.goSection('settings/devices');
    })(event);
  };

  return h('form', {
    class: `subform device-panel${page ? ' keep-inline' : ''}`, 'aria-label': d.name,
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      try {
        await api(`/devices/${d.id}`, { method: 'PATCH', body: { name: name.value } });
        await ctx.refresh();
      } catch (err) {
        fail(error, err);
      }
    },
  },
  h('div', { class: 'row device-head' }, deviceIcon(d),
    h('span', { class: 'grow' }, h(page ? 'h1' : 'b', { class: 'block device-title' }, d.name),
      h('span', { class: 'muted small' }, `${kindLine(d)} · seen ${timeAgo(d.lastSeenAt)}`)),
    !page && h('button', { class: 'btn btn-ghost', type: 'button', 'aria-label': 'Close', onclick: close }, '✕')),
  h('div', { class: 'field' }, h('label', { htmlFor: `device-name-${d.id}` }, 'Name'),
    h('div', { class: 'row' }, Object.assign(name, { id: `device-name-${d.id}` }), h('button', { class: 'btn', type: 'submit' }, 'Save'))),
  error,
  h('div', { class: 'field' }, h('span', {}, 'Theme on this device'), theme),
  people,
  h('div', { class: 'device-end' }, d.current
    ? h('p', { class: 'muted small' }, 'This is the device you’re using. Revoke it from another one.')
    : [h('button', { class: 'btn btn-danger', type: 'button', onclick: revoke }, 'Revoke device'),
      h('p', { class: 'muted small' }, 'Everyone is signed out of it, and it has to ask again with a new code.')]));
}

/** Approves a new device by the code it shows, for chosen people or as a shared screen, touch or read-only. */
function pairForm(ctx) {
  const { state } = ctx;
  const code = h('input', { required: true, inputMode: 'numeric', autocomplete: 'off', pattern: '\\d{3} ?\\d{3}', maxLength: 7, placeholder: '123 456' });
  const display = h('input', { type: 'checkbox' });
  const readOnly = h('input', { type: 'checkbox', disabled: true });
  const people = state.members.map((m) => ({ m, box: h('input', { type: 'checkbox' }) }));
  const sync = () => {
    people.forEach(({ box }) => { box.disabled = display.checked; });
    readOnly.disabled = !display.checked;
    if (!display.checked) readOnly.checked = false;
  };
  display.addEventListener('change', sync);
  const error = errorLine();
  const close = () => { ctx.closeForm(); return ctx.refresh(); };
  const check = (box, ...label) => h('label', { class: 'check' }, box, ...label);
  return h('form', {
    class: 'subform',
    'aria-label': 'Add a device',
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      const body = { code: code.value.replace(/\s/g, '') };
      if (display.checked) Object.assign(body, { display: true, readOnly: readOnly.checked });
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
  h('p', { class: 'muted small' }, 'Open Family Flow on the new device and choose Ask to join. A shared screen opens /display and shows its code by itself. Type the code here.'),
  field('Code on the new device', code),
  h('fieldset', { class: 'field' }, h('legend', {}, 'Who uses it'), h('div', { class: 'checks' },
    people.map(({ m, box }) => check(box, avatar(m), m.name)),
    check(display, 'A shared screen: anyone there sees the family’s day'),
    check(readOnly, 'Read-only: nobody touches it, and no PIN opens anything'))),
  error,
  h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', type: 'submit' }, 'Approve'),
    h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel')));
}

// --- Home and schedule --------------------------------------------------------

async function homeTab(ctx) {
  const [weather, holidays, notices] = await Promise.all([weatherCard(ctx), api('/household/holidays'), api('/notifications')]);
  const save = (fn, error) => async (e) => {
    e.preventDefault?.();
    error.hidden = true;
    try {
      await fn();
      await ctx.refresh();
    } catch (err) {
      fail(error, err);
    }
  };

  const holidayError = errorLine();
  const region = h('select', {},
    h('option', { value: '' }, 'No holidays'),
    holidays.regions.map((r) => h('option', { value: r.code, selected: r.code === holidays.region }, r.name)));
  region.onchange = save(() => api('/household/holidays', { method: 'PUT', body: { region: region.value || null } }), holidayError);
  const holidayPanel = h('section', { class: 'panel' },
    h('h2', {}, 'Public holidays'),
    h('p', { class: `small${holidays.error ? ' error' : ' muted'}` }, holidays.region
      ? (holidays.error ? `Couldn’t update: ${holidays.error}` : `${holidays.count} holidays · they become holiday days for everyone`)
      : 'Off. Set your town, or pick a region.'),
    field('Holiday region', region), holidayError);

  const start = h('input', { type: 'time', required: true, value: ctx.state.nightStart ?? '20:30' });
  const end = h('input', { type: 'time', required: true, value: ctx.state.nightEnd ?? '06:30' });
  const nightError = errorLine();
  const nightPanel = h('section', { class: 'panel' },
    h('h2', {}, 'Night for screens'),
    h('p', { class: 'muted small' }, 'Shared screens go dark and show bedtime lists and tomorrow between these times.'),
    h('form', { class: 'row night-form', onsubmit: save(() => api('/household/night', { method: 'PUT', body: { nightStart: start.value, nightEnd: end.value } }), nightError) },
      h('div', { class: 'grow' }, field('Night from', start)), h('div', { class: 'grow' }, field('until', end)), h('button', { class: 'btn', type: 'submit' }, 'Save')),
    nightError);

  const offStart = h('input', { type: 'time', required: true, value: ctx.state.offStart ?? '00:00' });
  const offEnd = h('input', { type: 'time', required: true, value: ctx.state.offEnd ?? '06:00' });
  const idle = h('select', {}, [10, 15, 30, 60].map((n) => h('option', { value: String(n), selected: n === (ctx.state.wallIdleSeconds ?? 15) }, `${n} s`)));
  const screensError = errorLine();
  const screensPanel = h('section', { class: 'panel' },
    h('h2', {}, 'Shared screens'),
    h('p', { class: 'muted small' }, 'Screens go black while they’re off, and a touch wakes a touch screen for 15 s. A kid’s own screen there closes after this long with no touch.'),
    h('form', {
      class: 'row night-form wrap', 'aria-label': 'Shared screens',
      onsubmit: save(() => api('/household/screens', { method: 'PUT', body: { offStart: offStart.value, offEnd: offEnd.value, idleSeconds: Number(idle.value) } }), screensError),
    },
    h('div', { class: 'grow' }, field('Screens off from', offStart)), h('div', { class: 'grow' }, field('until', offEnd)),
    h('div', { class: 'grow' }, field('Sign kids out after', idle)), h('button', { class: 'btn', type: 'submit' }, 'Save')),
    screensError);

  const time = h('input', { type: 'time', required: true, value: notices.summaryTime });
  const summaryError = errorLine();
  const summaryPanel = h('section', { class: 'panel' },
    h('h2', {}, 'Evening summary'),
    h('p', { class: 'muted small' }, 'Each parent who asks for it in Notifications gets it by email at this time.'),
    h('form', { class: 'row night-form', onsubmit: save(() => api('/household/summary', { method: 'PUT', body: { time: time.value } }), summaryError) },
      h('div', { class: 'grow' }, field('Send it at', time)), h('button', { class: 'btn', type: 'submit' }, 'Save')),
    summaryError);

  return h('div', { class: 'settings-grid' }, weather, holidayPanel, nightPanel, screensPanel, summaryPanel);
}

// --- Claude and email ---------------------------------------------------------

async function claudeTab(ctx) {
  const panels = await Promise.all([familyClaudePanel(ctx), claudePanel(ctx), emailPanel(ctx)]);
  return h('div', { class: 'settings-grid' }, panels);
}

// --- Families -----------------------------------------------------------------

// The address the last invite from this page went to, to say it was sent.
let lastSent = null;
// The family whose delete form is open, and the name of the last one deleted.
let confirming = null;
let lastDeleted = null;

const INVITE_STATUS = {
  waiting: ['Waiting', 'chip-warn'],
  used: ['Used', 'chip-ok'],
  expired: ['Expired', ''],
  revoked: ['Revoked', ''],
};

function inviteLine(invite) {
  switch (invite.status) {
    case 'waiting': return `Sent ${shortDate(invite.createdAt)} · works until ${shortDate(invite.expiresAt)}`;
    case 'used': return invite.family ? `${invite.family.name} set up ${shortDate(invite.usedAt)}` : `Set up ${shortDate(invite.usedAt)} · family since deleted`;
    case 'expired': return `Not used by ${shortDate(invite.expiresAt)}`;
    default: return `Revoked ${shortDate(invite.revokedAt)}`;
  }
}

function familyRow(ctx, family) {
  const since = `Since ${shortDate(family.createdAt)} · ${family.members} ${family.members === 1 ? 'person' : 'people'}`;
  const info = h('div', { class: 'grow' }, h('b', {}, family.name), h('span', { class: 'muted small block' }, family.yours ? `${since} · yours` : since));
  if (family.yours || family.hasOwner) return h('div', { class: 'item' }, info);
  if (confirming !== family.id) {
    return h('div', { class: 'item' }, info,
      h('button', { class: 'btn btn-danger', type: 'button', onclick: () => { confirming = family.id; ctx.refresh(); } }, 'Delete'));
  }

  // Typing the name proves which family is meant: there's no undo.
  const typed = h('input', { type: 'text', autocomplete: 'off', spellcheck: false, maxLength: 120 });
  const error = errorLine();
  const button = h('button', { class: 'btn btn-critical', type: 'submit', disabled: true }, 'Delete family');
  typed.addEventListener('input', () => { button.disabled = typed.value.trim() !== family.name; });
  const form = h('form', {
    class: 'grow stack',
    style: '--gap: var(--s3)',
    'aria-label': `Delete ${family.name}`,
    onsubmit: async (e) => {
      e.preventDefault();
      error.hidden = true;
      button.disabled = true;
      try {
        await api(`/families/${family.id}`, { method: 'DELETE', body: { name: typed.value.trim() } });
        confirming = null;
        lastDeleted = family.name;
        await ctx.refresh();
      } catch (err) {
        fail(error, err);
        button.disabled = false;
      }
    },
  },
  h('p', { class: 'small' }, `This deletes ${family.name} for good: its people, devices, tasks, routines, rewards, calendar and mail. Their devices are signed out and they get no more emails. There’s no undo.`),
  field(`Type “${family.name}” to confirm`, typed),
  error,
  h('div', { class: 'row' }, button,
    h('button', { class: 'btn', type: 'button', onclick: () => { confirming = null; ctx.refresh(); } }, 'Cancel')));
  queueMicrotask(() => typed.focus());
  return h('div', { class: 'item' }, h('div', { class: 'grow' }, info, form));
}

async function familiesTab(ctx) {
  const [{ invites }, { families }] = await Promise.all([api('/invites'), api('/families')]);
  if (!families.some((f) => f.id === confirming)) confirming = null;
  const familiesPanel = h('section', { class: 'panel', 'aria-label': 'Families on this server' },
    h('h2', {}, `Families · ${families.length}`),
    h('p', { class: 'muted small' }, 'Every family on this server. You see only their names, never what’s inside.'),
    h('p', { class: 'muted small', role: 'status' }, lastDeleted ? `${lastDeleted} was deleted.` : ''),
    families.map((family) => familyRow(ctx, family)));

  const email = h('input', { type: 'email', required: true, maxLength: 120, autocomplete: 'off', placeholder: 'friend@example.com' });
  const error = errorLine();
  const sent = h('p', { class: 'muted small', role: 'status' }, lastSent ? `Invite sent to ${lastSent}.` : '');
  const button = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Send invite');
  const createPanel = h('section', { class: 'panel' },
    h('h2', {}, 'Invite a family'),
    h('p', { class: 'muted small' }, 'We email them a one-time link. When they open it, a code goes to the same address, so only they can use it. They name their family and set it up. Their people, tasks and events stay apart from yours, and you can’t see them. The link works for 7 days.'),
    h('form', {
      class: 'row night-form',
      'aria-label': 'Invite a family',
      onsubmit: async (e) => {
        e.preventDefault();
        error.hidden = true;
        button.disabled = true;
        try {
          const made = await api('/invites', { method: 'POST', body: { email: email.value.trim() } });
          lastSent = made.invite.email;
          await ctx.refresh();
        } catch (err) {
          fail(error, err);
          button.disabled = false;
        }
      },
    },
    h('div', { class: 'grow' }, field('Their email', email)), button),
    error, sent);

  const revoke = (invite) => act(ctx, async () => {
    const who = invite.email ?? invite.label;
    if (!confirm(`Revoke the invite for ${who}? The link stops working at once.`)) return;
    await api(`/invites/${invite.id}`, { method: 'DELETE' });
    if (lastSent === invite.email) lastSent = null;
  }, { close: false });
  const listPanel = h('section', { class: 'panel', 'aria-label': 'Invites' },
    h('h2', {}, `Invites · ${invites.length}`),
    invites.length ? null : h('p', { class: 'muted small' }, 'No invites yet. Only you see this, as the one who runs this server.'),
    invites.map((invite) => {
      const [text, chip] = INVITE_STATUS[invite.status];
      return h('div', { class: 'item' },
        h('div', { class: 'grow' }, h('b', {}, invite.email ?? invite.label), h('span', { class: 'muted small block' }, inviteLine(invite))),
        h('span', { class: `chip ${chip}` }, text),
        invite.status === 'waiting' ? h('button', { class: 'btn', type: 'button', onclick: revoke(invite) }, 'Revoke') : null);
    }));

  return h('div', { class: 'settings-grid' }, familiesPanel, createPanel, listPanel);
}
