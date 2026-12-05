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
  const [{ tokens }, mail, { messages }, { facts }] = await Promise.all([api('/agent/tokens'), api('/mail/settings'), api('/mail'), api('/mail/facts')]);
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
    h('p', { class: 'muted small' }, 'Let Claude add events, tasks and routines for you. It acts as you, but it never ticks tasks, approves anything, or changes rewards, people or devices. Its changes show in Activity.'),
    freshBox,
    list,
    ctx.form === 'claude' ? connectForm(ctx, admin) : h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('claude') }, 'Connect Claude'),
    error,
    mailSection(ctx, mail, messages),
    memorySection(ctx, facts));
}

/** What Claude learned from the family's emails. It reads these with every new email; a parent removes a wrong one. */
function memorySection(ctx, facts) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const remove = (f) => async (e) => {
    if (!confirm(`Forget “${f.text}”? Claude won’t use it for new emails.`)) return;
    e.currentTarget.disabled = true;
    try {
      await api(`/mail/facts/${f.id}`, { method: 'DELETE' });
      await ctx.refresh();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    }
  };
  return h('section', { class: 'mail', 'aria-label': 'What Claude remembers' },
    h('h3', {}, 'What Claude remembers'),
    h('p', { class: 'muted small' }, facts.length
      ? 'Learned from your emails, and used to read new ones. Tell it in an email when something changes, or remove it here.'
      : 'Nothing yet. Claude keeps lasting facts from your emails here, like which school each kid goes to, and uses them to read new ones.'),
    facts.map((f) => h('div', { class: 'item' },
      h('div', { class: 'grow' },
        h('span', { class: 'block' }, f.text),
        h('span', { class: 'muted small block' }, [f.from && `From ${f.from}’s email`, timeAgo(f.at)].filter(Boolean).join(' · '))),
      h('button', { class: 'btn', type: 'button', 'aria-label': `Forget: ${f.text}`, onclick: remove(f) }, 'Forget'))),
    error);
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
