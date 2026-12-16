import { h, minutesTime } from './dom.js';

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The family's local date and minute of the day for an instant. */
export function localTime(iso, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/**
 * One day's events laid out for a time grid: all-day ones apart, timed ones as
 * minutes from midnight with side-by-side lanes where they overlap.
 */
export function placeDay(occurrences, date, tz) {
  const allDay = [];
  const timed = [];
  for (const o of occurrences) {
    if (o.startDate > date || o.endDate < date) continue;
    if (o.allDay) { allDay.push(o); continue; }
    const start = localTime(o.start, tz);
    const end = localTime(o.end, tz);
    const from = start.date === date ? start.minutes : 0;
    const to = end.date === date ? end.minutes : 24 * 60;
    // A zero-length event still gets a slot tall enough to read.
    timed.push({ o, from, to: Math.max(to, from + 30) });
  }
  timed.sort((a, b) => a.from - b.from || b.to - a.to);
  // Clusters of overlapping events share the width; each gets the first free lane.
  let cluster = [];
  let clusterEnd = -1;
  const close = () => { const lanes = Math.max(0, ...cluster.map((p) => p.lane)) + 1; cluster.forEach((p) => { p.lanes = lanes; }); };
  for (const p of timed) {
    if (p.from >= clusterEnd && cluster.length) { close(); cluster = []; }
    const used = new Set(cluster.filter((q) => q.to > p.from).map((q) => q.lane));
    p.lane = 0;
    while (used.has(p.lane)) p.lane += 1;
    cluster.push(p);
    clusterEnd = Math.max(clusterEnd, p.to);
  }
  if (cluster.length) close();
  return { allDay, timed };
}

/** The hours a week shows: 7 to 21, stretched to fit anything earlier or later. */
export function hourRange(days, [first, last] = [7, 21]) {
  const timed = days.flatMap((d) => d.timed);
  const earliest = Math.min(first * 60, ...timed.map((p) => p.from));
  const latest = Math.max(last * 60, ...timed.map((p) => p.to));
  return [Math.floor(earliest / 60), Math.min(24, Math.ceil(latest / 60))];
}

const pad = (n) => String(n).padStart(2, '0');
const hhmm = (minutes) => `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}`;

/**
 * A week as a time grid. Parents drag down a day to pick a time for a new
 * event, or press a day's name for the keyboard.
 */
export function weekGrid({ from, today, occurrences, tz, hourPx = 80, colorsOf, labelOf, timeOf, startOf, onSlot, onEvent, dayName }) {
  const dates = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const days = dates.map((date) => ({ date, ...placeDay(occurrences, date, tz) }));
  const [startHour, endHour] = hourRange(days);
  const height = (endHour - startHour) * hourPx;
  const y = (minutes) => ((minutes - startHour * 60) / 60) * hourPx;
  const now = localTime(new Date().toISOString(), tz);

  // Under about 34 px there's room for one line: the start time, then the title.
  const block = (o, style, { cls = 'wg-event', short = false, tall = false, start = null } = {}) => {
    const clickable = Boolean(onEvent) && o.source === 'family';
    const props = { class: `${cls}${short ? ' short' : ''}${tall ? ' tall' : ''}`, style: `${style};background:${colorsOf(o)[0]}`, title: labelOf(o) };
    if (clickable) Object.assign(props, { type: 'button', 'aria-label': `Edit ${labelOf(o)}`, onclick: (e) => { e.stopPropagation(); onEvent(o); } });
    const body = cls !== 'wg-event' ? [h('span', { class: 'wg-title' }, o.title)]
      : short ? [h('span', { class: 'wg-time' }, start), h('span', { class: 'wg-title' }, o.title)]
        : [h('span', { class: 'wg-title' }, o.title), h('span', { class: 'wg-time' }, timeOf(o))];
    return h(clickable ? 'button' : 'div', props, body);
  };

  const column = (day) => {
    const col = h('div', { class: `wg-col${day.date === today ? ' today' : ''}`, style: `height:${height}px` },
      day.timed.map((p) => {
        const tall = Math.max(24, y(p.to) - y(p.from) - 2);
        return block(p.o, `top:${y(p.from)}px;height:${tall}px;left:calc(${(p.lane / p.lanes) * 100}% + 2px);width:calc(${100 / p.lanes}% - 4px)`, { short: tall < 34, tall: tall >= 56, start: startOf ? startOf(p.o) : minutesTime(p.from) });
      }),
      day.date === now.date && now.minutes >= startHour * 60 && now.minutes <= endHour * 60 && h('span', { class: 'wg-now', style: `top:${y(now.minutes)}px`, 'aria-hidden': 'true' }));
    if (onSlot) {
      col.classList.add('drag');
      attachDrag(col, day.date);
    }
    return col;
  };

  // Drag picks a span in half hours; a plain press gives one hour.
  const attachDrag = (col, date) => {
    const slotAt = (event) => {
      const top = col.getBoundingClientRect().top;
      const minutes = startHour * 60 + ((event.clientY - top) / hourPx) * 60;
      return Math.max(startHour * 60, Math.min(endHour * 60 - 30, Math.floor(minutes / 30) * 30));
    };
    col.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target !== col) return;
      event.preventDefault();
      const first = slotAt(event);
      let last = first;
      const ghost = h('span', { class: 'wg-ghost' });
      const paint = () => {
        const a = Math.min(first, last);
        const b = Math.max(first, last) + 30;
        ghost.style.cssText = `top:${y(a)}px;height:${y(b) - y(a)}px`;
        ghost.textContent = `${minutesTime(a)}–${minutesTime(b)}`;
      };
      paint();
      col.append(ghost);
      col.setPointerCapture(event.pointerId);
      const move = (e) => { last = slotAt(e); paint(); };
      const up = () => {
        col.removeEventListener('pointermove', move);
        ghost.remove();
        const a = Math.min(first, last);
        const b = last === first ? a + 60 : Math.max(first, last) + 30;
        onSlot({ date, startTime: hhmm(a), endTime: hhmm(Math.min(b, 24 * 60 - 1)) });
      };
      col.addEventListener('pointermove', move);
      col.addEventListener('pointerup', up, { once: true });
    });
  };

  return h('div', { class: 'wg', style: `--wg-hour:${hourPx}px` },
    h('div', { class: 'wg-head' }),
    days.map((d) => (onSlot
      ? h('button', { class: `wg-head wg-day${d.date === today ? ' today' : ''}`, type: 'button', 'aria-label': `Add an event on ${dayName(d.date, true)}`, onclick: () => onSlot({ date: d.date, startTime: '09:00', endTime: '10:00' }) }, dayName(d.date))
      : h('div', { class: `wg-head wg-day${d.date === today ? ' today' : ''}` }, dayName(d.date)))),
    h('div', { class: 'wg-hours wg-allday-label small muted' }, 'All day'),
    days.map((d) => h('div', { class: 'wg-allday' }, d.allDay.map((o) => block(o, '', { cls: 'wg-chip' })))),
    h('div', { class: 'wg-hours', style: `height:${height}px` },
      Array.from({ length: endHour - startHour }, (_, i) => h('span', { style: `height:${hourPx}px` }, minutesTime((startHour + i) * 60, { short: true })))),
    days.map(column));
}
