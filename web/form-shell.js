import { h } from './dom.js';

// The small pieces the forms on the Rewards page share.

export function errorLine() {
  return h('p', { class: 'error', role: 'alert', hidden: true });
}

/** A button's work: closes the form and redraws, or says what went wrong. */
export function act(ctx, errorEl, fn) {
  return async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await fn();
      ctx.closeForm();
      await ctx.refresh();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
      button.disabled = false;
    }
  };
}

let fieldCount = 0;
/** An id no other field on the page has. */
export const fieldId = () => `reward-field-${++fieldCount}`;
/** A label over its input. */
export function field(label, input) {
  input.id = fieldId();
  return h('div', { class: 'field' }, h('label', { htmlFor: input.id }, label), input);
}

export const cancel = (ctx) => () => { ctx.closeForm(); ctx.refresh(); };

/** A form with Save, Cancel and an error line. */
export function formShell(ctx, children, onSubmit, submitLabel, extra) {
  const error = errorLine();
  return h('form', {
    class: 'subform',
    // What the server refused no longer holds once something changes.
    oninput: () => { error.hidden = true; },
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      try {
        await onSubmit();
        ctx.closeForm();
        await ctx.refresh();
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      }
    },
  },
  children, error,
  h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', type: 'submit' }, submitLabel),
    h('button', { class: 'btn', type: 'button', onclick: cancel(ctx) }, 'Cancel'),
    extra));
}
