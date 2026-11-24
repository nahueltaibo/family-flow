// Layout primitives as h() helpers. Each takes props (any attribute, plus the layout
// options below) and children, and returns the element with its primitive's class.
import { avatar, h } from './dom.js';

const PRIMITIVES = {
  stack: ['gap'],
  cluster: ['gap'],
  autogrid: ['gap', 'min'],
  scroller: ['gap'],
  lanes: ['cols'],
  lane: [],
};

/**
 * The class and style a primitive gets: its own class first, then the caller's, and each
 * layout option as a custom property. `{ gap: '12px' }` on a stack sets `--gap:12px`.
 */
export function layoutProps(kind, props = {}) {
  const options = PRIMITIVES[kind];
  if (!options) throw new Error(`Unknown layout primitive: ${kind}`);
  const { class: cls, style, tag, ...rest } = props;
  const vars = options.filter((o) => rest[o] != null).map((o) => `--${o}:${rest[o]}`);
  for (const o of options) delete rest[o];
  return {
    tag: tag ?? 'div',
    props: {
      ...rest,
      class: [kind, cls].filter(Boolean).join(' '),
      style: [...vars, style].filter(Boolean).join(';') || null,
    },
  };
}

const make = (kind) => (props, ...children) => {
  const { tag, props: attrs } = layoutProps(kind, props);
  return h(tag, attrs, ...children);
};

/** A column with a gap. */
export const stack = make('stack');
/** A row that wraps: headers and button rows. A `.grow` child takes the spare room. */
export const cluster = make('cluster');
/** As many columns as fit `min` wide (260px unless set). */
export const autogrid = make('autogrid');
/** A sideways list that snaps, inside its own box. */
export const scroller = make('scroller');
/** One column per kid, `cols` across. */
export const lanes = make('lanes');
/** One kid's card. It reads its own width, not the window's. */
export const lane = make('lane');

/** How many lanes across: one per kid up to three, four as two by two, then three across in rows. */
export const laneCols = (kids) => (kids <= 3 ? Math.max(kids, 1) : kids === 4 ? 2 : 3);

/** A member's avatar inside a ring that fills as their tasks get done. */
export function ring(member, done, total, props = {}) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return h('span', {
    class: 'kid-ring', style: `--p:${pct}`, role: 'progressbar', 'aria-label': `${member.name}: ${done} of ${total} done`,
    'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(done), ...props,
  }, avatar(member));
}
