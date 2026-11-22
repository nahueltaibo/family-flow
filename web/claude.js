import { api, h, timeAgo } from './dom.js';
import { usageSection } from './usage.js';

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
  const [{ tokens }, mail, { messages }, usage] = await Promise.all([api('/agent/tokens'), api('/mail/settings'), api('/mail'), usageSection(ctx)]);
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
    error,
    mailSection(ctx, mail, messages),
    usage);
}

const STATUS = { done: 'Done', nothing: 'Nothing to do', undone: 'Undo', failed: 'Couldn’t read it' };

function mailSection(ctx, mail, messages) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const undo = (m) => async (e) => {
    e.currentTarget.disabled = true;
    try {
      await api(`/mail/${m.id}/undo`, { method: 'POST' });
      await ctx.refresh();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    }
  };
  return h('div', { class: 'mail' },
    h('h3', {}, 'Email'),
    mail.enabled
      ? h('p', { class: 'small' }, 'Email or forward things to ', h('b', {}, mail.address), ' from your own address, like a school note or “add milk”. Claude does it as you and replies with what it did. Reply “undo” to take it back.')
      : h('p', { class: 'muted small' }, 'Email isn’t set up on the server yet.'),
    h('p', { class: 'muted small' }, 'Each person adds and confirms their own address under “Your email”. Mail from any other address is ignored.'),
    messages.map((m) => h('div', { class: 'item' },
      h('div', { class: 'grow' },
        h('b', {}, m.subject || '(no subject)'),
        h('span', { class: 'muted small block' }, `${m.fromMember ?? m.from} · ${STATUS[m.status] ?? m.status} · ${timeAgo(m.at)}`),
        m.steps.map((s) => h('span', { class: `small block${s.undone ? ' struck' : ''}` }, s.summary)),
        m.summary && h('span', { class: 'muted small block' }, m.summary)),
      m.canUndo && h('button', { class: 'btn', type: 'button', onclick: undo(m) }, 'Undo'))),
    error);
}
