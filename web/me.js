import { api, h } from './dom.js';

let fieldCount = 0;
function field(label, input) {
  input.id = `me-field-${++fieldCount}`;
  return h('div', { class: 'field' }, h('label', { htmlFor: input.id }, label), input);
}

/** Each person adds the address they'll email Claude from, and confirms it with a code sent there. */
export async function emailPanel(ctx) {
  const me = await api('/me/email');
  if (!me.mailEnabled && !me.email) return null;
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const fail = (err) => { error.textContent = err.message; error.hidden = false; };
  const run = (fn) => async (e) => {
    e?.preventDefault();
    error.hidden = true;
    const button = e?.submitter ?? e?.currentTarget;
    if (button?.disabled !== undefined) button.disabled = true;
    try {
      await fn();
      await ctx.refresh();
    } catch (err) {
      fail(err);
      if (button?.disabled !== undefined) button.disabled = false;
    }
  };

  let body;
  if (me.pending) {
    const code = h('input', {
      required: true, inputMode: 'numeric', pattern: '\\d{6}', maxLength: 6, autocomplete: 'one-time-code', 'data-focus-key': 'email-code',
    });
    body = [
      h('p', { class: 'small' }, 'We sent a 6-digit code to ', h('b', {}, me.pending), '. It works for 30 minutes.'),
      h('form', { class: 'row', onsubmit: run(() => api('/me/email/verify', { method: 'POST', body: { code: code.value } })) },
        h('div', { class: 'grow' }, field('Code', code)),
        h('button', { class: 'btn btn-primary', type: 'submit' }, 'Confirm')),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: run(() => api('/me/email', { method: 'POST', body: { email: me.pending } })) }, 'Send it again'),
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: run(() => api('/me/email', { method: 'DELETE' })) }, 'Use a different address')),
    ];
  } else if (me.verified) {
    body = [
      h('p', { class: 'small' }, '✓ ', h('b', {}, me.email), ' is confirmed. ', me.address ? ['Email or forward things to ', h('b', {}, me.address), ' from it, and Claude does them as you.'] : ''),
      h('button', {
        class: 'btn btn-danger', type: 'button',
        onclick: (e) => confirm(`Remove ${me.email}? Mail from it won’t be read any more.`) && run(() => api('/me/email', { method: 'DELETE' }))(e),
      }, 'Remove'),
    ];
  } else {
    const email = h('input', { type: 'email', required: true, maxLength: 120, autocomplete: 'email', placeholder: 'you@example.com' });
    body = [
      h('p', { class: 'small' }, `Add the address you’ll email ${me.address ?? 'Family Flow'} from. We’ll send a code there to check it’s yours. Mail from any other address is ignored.`),
      h('form', { class: 'row', onsubmit: run(() => api('/me/email', { method: 'POST', body: { email: email.value } })) },
        h('div', { class: 'grow' }, field('Your email', email)),
        h('button', { class: 'btn btn-primary', type: 'submit' }, 'Send code')),
    ];
  }
  return h('section', { class: 'panel' }, h('h2', {}, 'Your email'), body, error);
}
