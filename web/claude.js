import { api, h, timeAgo } from './dom.js';

let fieldCount = 0;
function field(label, input) {
  input.id = `claude-field-${++fieldCount}`;
  return h('div', { class: 'field' }, h('label', { htmlFor: input.id }, label), input);
}

// The token shows once, right after it's made, and survives a live redraw until closed.
let fresh = null;

function copyButton(text) {
  return h('button', {
    class: 'btn', type: 'button',
    onclick: async (e) => {
      const button = e.currentTarget;
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = 'Copied';
      } catch {
        button.textContent = 'Select and copy it';
      }
    },
  }, 'Copy');
}

export async function claudePanel(ctx) {
  const { tokens } = await api('/agent/tokens');
  const admin = ctx.state.member.role === 'admin';
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const command = (token) => `claude mcp add --transport http family-flow ${location.origin}/mcp --header "Authorization: Bearer ${token}"`;

  const freshBox = fresh && h('div', { class: 'panel accent inner' },
    h('b', {}, `“${fresh.name}” is ready. Copy this now: it won’t show again.`),
    h('p', { class: 'small' }, 'In a terminal with Claude Code, run:'),
    h('code', { class: 'secret' }, command(fresh.token)),
    h('div', { class: 'row' }, copyButton(command(fresh.token)), h('button', { class: 'btn', type: 'button', onclick: () => { fresh = null; ctx.rerender(); } }, 'Done')),
    h('p', { class: 'muted small' }, 'For other MCP clients, the address is ', h('code', {}, `${location.origin}/mcp`), ' and the token goes in an Authorization: Bearer header.'));

  const list = tokens.map((t) => h('div', { class: 'item' },
    h('div', { class: 'grow' },
      h('b', {}, t.name),
      h('span', { class: 'muted small block' }, [
        t.onItsOwn ? 'Claude on its own' : 'Acts as you',
        `made ${timeAgo(t.createdAt)}`,
        t.lastUsedAt ? `used ${timeAgo(t.lastUsedAt)}` : 'not used yet',
      ].join(' · '))),
    h('button', {
      class: 'btn btn-danger', type: 'button',
      onclick: async (e) => {
        if (!confirm(`Disconnect “${t.name}”? Claude can’t use it any more.`)) return;
        e.currentTarget.disabled = true;
        try {
          await api(`/agent/tokens/${t.id}`, { method: 'DELETE' });
          await ctx.refresh();
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
        }
      },
    }, 'Disconnect')));

  return h('section', { class: 'panel' },
    h('h2', {}, 'Claude'),
    h('p', { class: 'muted small' }, 'Let Claude add events, tasks, routines and list items for you. It acts as you, but it never ticks tasks, approves anything, or changes rewards, people or devices. Its changes show in Activity.'),
    freshBox,
    list,
    ctx.form === 'claude' ? connectForm(ctx, admin) : h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('claude') }, 'Connect Claude'),
    error);
}

function connectForm(ctx, admin) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const name = h('input', { required: true, maxLength: 40, placeholder: `${ctx.state.member.name}’s laptop` });
  const onItsOwn = admin && h('input', { type: 'checkbox' });
  return h('form', {
    class: 'subform',
    onsubmit: async (e) => {
      e.preventDefault();
      error.hidden = true;
      try {
        fresh = await api('/agent/tokens', { method: 'POST', body: { name: name.value, onItsOwn: Boolean(onItsOwn?.checked) } });
        ctx.closeForm();
        await ctx.refresh();
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      }
    },
  },
  field('Name this connection', name),
  onItsOwn && h('label', { class: 'check' }, onItsOwn, 'Claude on its own (for automations): only events, one-off tasks with no reward, and list items'),
  error,
  h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', type: 'submit' }, 'Make a token'),
    h('button', { class: 'btn', type: 'button', onclick: () => { ctx.closeForm(); ctx.refresh(); } }, 'Cancel')));
}
