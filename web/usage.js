import { api, h } from './dom.js';

let fieldCount = 0;
function field(label, input) {
  input.id = `usage-field-${++fieldCount}`;
  return h('div', { class: 'field' }, h('label', { htmlFor: input.id }, label), input);
}

const tokens = (n) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} M` : n >= 1000 ? `${Math.round(n / 1000)} k` : String(n));
const dollars = (n) => `$${n.toFixed(2)}`;

/** The family's part of Claude and email, in Settings: this month's use, the limit and the credential. */
export async function familyClaudePanel(ctx) {
  return h('section', { class: 'panel' }, h('h2', {}, 'The family’s Claude'), await usageSection(ctx));
}

/** What the server's Claude calls used this month, who used it, and whose credential paid. */
export async function usageSection(ctx) {
  const u = await api('/ai/usage');
  const admin = ctx.state.member.role === 'admin';
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const fail = (err) => { error.textContent = err.message; error.hidden = false; };
  const used = u.total.inputTokens + u.total.outputTokens;
  const month = new Date(`${u.month}-15T12:00:00Z`).toLocaleDateString(undefined, { month: 'long', timeZone: 'UTC' });
  const run = (fn) => async (e) => {
    e?.preventDefault?.();
    error.hidden = true;
    try {
      await fn();
      ctx.closeForm();
      await ctx.refresh();
    } catch (err) {
      fail(err);
    }
  };

  return h('div', { class: 'mail' },
    h('h3', {}, `Claude use in ${month}`),
    h('p', { class: 'small' }, u.total.requests
      ? `${u.total.requests} ${u.total.requests === 1 ? 'email' : 'emails'} · ${tokens(used)} tokens · about ${dollars(u.total.costUsd)} at list prices`
      : 'Nothing yet this month.'),
    u.limitTokens && h('div', {
      class: 'progress', role: 'progressbar', 'aria-label': `${tokens(used)} of ${tokens(u.limitTokens)} tokens`,
      'aria-valuemin': '0', 'aria-valuemax': String(u.limitTokens), 'aria-valuenow': String(Math.min(used, u.limitTokens)),
    }, h('span', { style: `width:${Math.min(100, Math.round((used / u.limitTokens) * 100))}%;background:var(--accent)` })),
    u.limitTokens && h('p', { class: 'muted small' }, `Limit: ${tokens(u.limitTokens)} tokens a month. Email stops when it’s reached.`),
    u.byMember.map((r) => h('div', { class: 'item' },
      h('span', { class: 'grow small' }, r.name),
      h('span', { class: 'small nowrap' }, `${r.requests} · ${tokens(r.inputTokens + r.outputTokens)} · ${dollars(r.costUsd)}`))),
    h('p', { class: 'muted small' }, u.credential
      ? `Paid by your family’s own ${u.credential.kind === 'api_key' ? 'API key' : 'Claude subscription'}, ending …${u.credential.hint}.`
      : 'Paid by this server’s Claude account.'),
    admin && adminControls(ctx, u, run),
    error);
}

function adminControls(ctx, u, run) {
  if (ctx.form === 'ai-limit') {
    const limit = h('input', { type: 'number', min: 1000, step: 1000, value: u.limitTokens ?? 500000 });
    return h('form', { class: 'subform', onsubmit: run(() => api('/ai/limit', { method: 'PUT', body: { tokens: Math.round(Number(limit.value)) } })) },
      field('Monthly limit, in tokens', limit),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save'),
        u.limitTokens && h('button', { class: 'btn', type: 'button', onclick: run(() => api('/ai/limit', { method: 'PUT', body: { tokens: null } })) }, 'No limit'),
        h('button', { class: 'btn', type: 'button', onclick: () => { ctx.closeForm(); ctx.refresh(); } }, 'Cancel')));
  }
  if (ctx.form === 'ai-credential') {
    const kind = h('select', {}, h('option', { value: 'subscription' }, 'Claude subscription token (claude setup-token)'), h('option', { value: 'api_key' }, 'Anthropic API key'));
    const secret = h('input', { type: 'password', required: true, minLength: 20, autocomplete: 'off', placeholder: 'sk-ant-…' });
    return h('form', { class: 'subform', onsubmit: run(() => api('/ai/credential', { method: 'PUT', body: { kind: kind.value, secret: secret.value } })) },
      h('p', { class: 'muted small' }, 'Your family’s email then runs on your own Claude account instead of this server’s. It’s stored encrypted and never shown again.'),
      field('Kind', kind), field('Token or key', secret),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save'),
        h('button', { class: 'btn', type: 'button', onclick: () => { ctx.closeForm(); ctx.refresh(); } }, 'Cancel')));
  }
  return h('div', { class: 'row' },
    h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('ai-limit') }, u.limitTokens ? 'Change limit' : 'Set a monthly limit'),
    h('button', { class: 'btn', type: 'button', onclick: () => ctx.openForm('ai-credential') }, u.credential ? 'Replace credential' : 'Use our own Claude account'),
    u.credential && h('button', {
      class: 'btn btn-danger', type: 'button',
      onclick: (e) => confirm('Remove your family’s credential? Email goes back to this server’s Claude account.') && run(() => api('/ai/credential', { method: 'DELETE' }))(e),
    }, 'Remove credential'));
}
