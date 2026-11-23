import { api, h } from './dom.js';

// Which list is open survives redraws, like a live update.
let openListId = null;
let manageOpen = false;
const cartOpen = new Set();

const errorLine = () => h('p', { class: 'error', role: 'alert', hidden: true });
const showError = (line, err) => { line.textContent = err.message; line.hidden = false; };

let fieldCount = 0;
function field(label, input) {
  input.id = `list-field-${++fieldCount}`;
  return h('div', { class: 'field' }, h('label', { htmlFor: input.id }, label), input);
}

/** Opens this list next time the Lists panel draws. */
export function showList(id) { openListId = id; }

/** Each list's name and what's left on it, for the laptop's Today page. */
export async function listsSummary(ctx) {
  const { lists } = await api('/lists');
  return h('section', { class: 'panel' },
    h('h2', {}, 'Lists'),
    lists.map((l) => h('button', {
      class: 'list-link', type: 'button',
      onclick: () => { showList(l.id); ctx.goSection('lists'); },
    }, h('span', { class: 'grow' }, l.name),
    h('span', { class: 'muted' }, l.open ? `${l.open} ${l.kind === 'shopping' ? (l.open === 1 ? 'item' : 'items') : 'open'}` : 'Empty'), h('span', { 'aria-hidden': 'true' }, '›'))));
}

export async function listsPanel(ctx) {
  const { lists } = await api('/lists');
  if (!lists.some((l) => l.id === openListId)) openListId = lists[0].id;
  const { list, items, buyAgain } = await api(`/lists/${openListId}`);
  const parent = ['admin', 'parent'].includes(ctx.state.member.role);
  const error = errorLine();

  const run = (fn) => async (event) => {
    const button = event?.currentTarget;
    if (button) button.disabled = true;
    try {
      await fn();
      await ctx.refresh();
    } catch (err) {
      showError(error, err);
      if (button) button.disabled = false;
    }
  };

  const tabs = h('div', { class: 'seg seg-wrap', role: 'tablist', 'aria-label': 'Lists' },
    lists.map((l) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(l.id === list.id), 'aria-pressed': String(l.id === list.id),
      onclick: () => { openListId = l.id; ctx.closeForm(); ctx.rerender(); },
    }, l.open ? `${l.name} · ${l.open}` : l.name)));

  const input = h('input', {
    required: true, maxLength: 120, autocomplete: 'off', enterKeyHint: 'done', 'data-focus-key': `add-${list.id}`,
    placeholder: list.kind === 'shopping' ? 'Add, like “2 avocados”' : 'Add something to do',
    'aria-label': `Add to ${list.name}`,
  });
  const add = h('form', {
    class: 'row add-item',
    onsubmit: async (e) => {
      e.preventDefault();
      error.hidden = true;
      const text = input.value.trim();
      if (!text) return;
      try {
        await api(`/lists/${list.id}/items`, { method: 'POST', body: { text } });
        input.value = '';
        // The redraw keeps focus here, so the next item can be typed straight away.
        await ctx.refresh();
      } catch (err) {
        showError(error, err);
      }
    },
  }, input, h('button', { class: 'btn btn-primary', type: 'submit', 'aria-label': 'Add' }, '+'));

  const open = items.filter((i) => !i.done);
  const done = items.filter((i) => i.done);

  const row = (item) => {
    if (ctx.form === `item:${item.id}`) return itemForm(ctx, item);
    const meta = [item.quantity, item.note, item.addedBy && item.addedBy !== ctx.state.member.name && `added by ${item.addedBy}`].filter(Boolean).join(' · ');
    return h('div', { class: `list-item${item.done ? ' done' : ''}` },
      h('label', { class: 'tick' }, h('input', {
        type: 'checkbox', checked: item.done, 'aria-label': `${item.done ? 'Not done' : 'Done'}: ${item.name}`,
        onchange: run(() => api(`/items/${item.id}`, { method: 'PATCH', body: { done: !item.done } })),
      })),
      h('button', { class: 'item-name', type: 'button', onclick: () => ctx.openForm(`item:${item.id}`), 'aria-label': `Edit ${item.name}` },
        h('span', {}, item.name), meta && h('span', { class: 'muted small block' }, meta)));
  };

  const body = open.map(row);

  return h('section', { class: 'panel' },
    h('h2', {}, 'Lists'),
    tabs,
    add,
    error,
    open.length === 0 && h('p', { class: 'muted' }, list.kind === 'shopping' ? 'Nothing to buy.' : 'All done.'),
    body,
    buyAgain.length > 0 && h('div', { class: 'buy-again' },
      h('span', { class: 'muted small' }, 'Buy again'),
      h('div', { class: 'chips' }, buyAgain.map((b) => h('button', {
        class: 'chip-btn', type: 'button',
        onclick: run(() => api(`/lists/${list.id}/items`, { method: 'POST', body: { text: b.quantity ? `${b.quantity} ${b.name}` : b.name } })),
      }, `+ ${b.name}`)))),
    done.length > 0 && h('details', {
      class: 'history', open: cartOpen.has(list.id),
      ontoggle: (e) => (e.currentTarget.open ? cartOpen.add(list.id) : cartOpen.delete(list.id)),
    },
      h('summary', {}, list.kind === 'shopping' ? `In the cart (${done.length})` : `Done (${done.length})`),
      done.map(row),
      h('button', { class: 'btn', type: 'button', onclick: run(() => api(`/lists/${list.id}/clear-done`, { method: 'POST' })) }, `Clear ${done.length}`)),
    parent && manageSection(ctx, lists, list));
}

function itemForm(ctx, item) {
  const error = errorLine();
  const name = h('input', { required: true, maxLength: 100, value: item.name });
  const quantity = h('input', { maxLength: 30, value: item.quantity ?? '', placeholder: '2, 1 kg, a box' });
  const note = h('input', { maxLength: 200, value: item.note ?? '', placeholder: 'The brand, a size…' });
  const close = () => { ctx.closeForm(); return ctx.refresh(); };
  return h('form', {
    class: 'subform',
    onsubmit: async (e) => {
      e.preventDefault();
      error.hidden = true;
      const body = { name: name.value, quantity: quantity.value || null, note: note.value || null };
      try {
        await api(`/items/${item.id}`, { method: 'PATCH', body });
        await close();
      } catch (err) {
        showError(error, err);
      }
    },
  },
  field('Item', name), field('How many', quantity), field('Note', note), error,
  h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save'),
    h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'),
    h('button', {
      class: 'btn btn-danger', type: 'button',
      onclick: async () => {
        try {
          await api(`/items/${item.id}`, { method: 'DELETE' });
          await close();
        } catch (err) {
          showError(error, err);
        }
      },
    }, 'Remove')));
}

function manageSection(ctx, lists, current) {
  const error = errorLine();
  const name = h('input', { required: true, maxLength: 40, placeholder: 'Packing for the cottage' });
  const kind = h('select', {}, [['packing', 'Packing'], ['todo', 'To-do'], ['shopping', 'Shopping'], ['other', 'Other']].map(([v, l]) => h('option', { value: v }, l)));
  const rename = h('input', { required: true, maxLength: 40, value: current.name });
  return h('details', { class: 'history', open: manageOpen, ontoggle: (e) => { manageOpen = e.currentTarget.open; } },
    h('summary', {}, 'Manage lists'),
    h('form', {
      class: 'row',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api(`/lists/${current.id}`, { method: 'PATCH', body: { name: rename.value } });
          await ctx.refresh();
        } catch (err) {
          showError(error, err);
        }
      },
    }, h('div', { class: 'grow' }, field(`Rename “${current.name}”`, rename)), h('button', { class: 'btn', type: 'submit' }, 'Rename')),
    lists.length > 1 && h('button', {
      class: 'btn btn-danger', type: 'button',
      onclick: async () => {
        if (!confirm(`Delete “${current.name}” and everything on it?`)) return;
        try {
          await api(`/lists/${current.id}`, { method: 'DELETE' });
          openListId = null;
          await ctx.refresh();
        } catch (err) {
          showError(error, err);
        }
      },
    }, `Delete “${current.name}”`),
    h('form', {
      class: 'subform keep-inline',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          const { list } = await api('/lists', { method: 'POST', body: { name: name.value, kind: kind.value } });
          openListId = list.id;
          await ctx.refresh();
        } catch (err) {
          showError(error, err);
        }
      },
    }, h('b', {}, 'New list'), field('Name', name), field('Kind', kind), h('button', { class: 'btn btn-primary', type: 'submit' }, 'Add list')),
    error);
}
