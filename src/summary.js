import { expandEvent, feedOccurrences } from './calendar.js';
import { notify } from './notify.js';
import { dateIn } from './time.js';
import { dayTypesFor, plannedRoutines } from './tasks.js';
import { summarize as weatherSummary } from './weather.js';

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const TYPE = { school: 'school', work: 'work', weekend: 'weekend', holiday: 'holiday' };

function clock(iso, tz) {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz });
}

/**
 * The evening summary for one parent: how the kids did today, what's waiting
 * for them, and what tomorrow brings. Plain text, for the bell and for email.
 */
export function buildSummary(app, household, today = dateIn(household.timezone, app.now())) {
  const { db } = app;
  const tz = household.timezone;
  const tomorrow = addDays(today, 1);
  const members = db.prepare('SELECT * FROM members WHERE household_id = ? ORDER BY created_at').all(household.id);
  const name = (id) => members.find((m) => m.id === id)?.name ?? 'Someone';
  const lines = [];

  const kids = members.filter((m) => m.role === 'kid');
  const todayLines = kids.map((k) => {
    const tasks = db.prepare("SELECT * FROM tasks WHERE member_id = ? AND date = ? AND kind = 'required'").all(k.id, today);
    if (!tasks.length) return null;
    const onTime = tasks.filter((t) => t.done_at && !t.done_late).length;
    const missed = tasks.filter((t) => !t.done_at && Date.parse(t.expires_at) <= app.now()).length;
    const points = db.prepare(`SELECT IFNULL(SUM(l.amount), 0) AS n FROM ledger l LEFT JOIN tasks t ON t.id = l.task_id
      WHERE l.member_id = ? AND l.kind = 'points' AND ((l.reason = 'task' AND t.date = ?) OR (l.reason = 'bonus' AND l.bonus_date = ?))`).get(k.id, today, today).n;
    return `- ${k.name}: ${onTime} of ${tasks.length} on time${missed ? `, ${missed} missed` : ''}${points ? `, ★ ${points}` : ''}`;
  }).filter(Boolean);
  if (todayLines.length) lines.push('Today', ...todayLines, '');

  const approvals = db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE household_id = ? AND review = 'pending'").get(household.id).n;
  const requests = db.prepare("SELECT COUNT(*) AS n FROM redemptions WHERE household_id = ? AND status = 'pending'").get(household.id).n;
  if (approvals || requests) {
    lines.push('Waiting for you', ...[
      approvals && `- ${approvals} ${approvals === 1 ? 'task' : 'tasks'} to approve`,
      requests && `- ${requests} ${requests === 1 ? 'reward request' : 'reward requests'}`,
    ].filter(Boolean), '');
  }

  lines.push(`Tomorrow, ${new Date(`${tomorrow}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' })}`);
  const shared = dayTypesFor(db, household.id, tomorrow, null);
  lines.push(`- A ${shared.map((t) => TYPE[t]).join(' and ') || 'day off'} day`);
  const weatherRow = db.prepare('SELECT data FROM weather WHERE household_id = ?').get(household.id);
  if (weatherRow) {
    const w = weatherSummary(JSON.parse(weatherRow.data), today).days[tomorrow];
    if (w) lines.push(`- Weather: ${w.text}, ${w.lo}° to ${w.hi}°`);
  }
  const events = db.prepare('SELECT * FROM events WHERE household_id = ? AND start_date <= ?').all(household.id, tomorrow)
    .flatMap((e) => expandEvent(e, db.prepare('SELECT member_id FROM event_members WHERE event_id = ?').all(e.id).map((r) => r.member_id), tomorrow, tomorrow, tz))
    .concat(feedOccurrences(db, household.id, tomorrow, tomorrow, tz))
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || (a.start ?? '').localeCompare(b.start ?? ''));
  for (const e of events) {
    const who = e.source === 'feed' ? e.feedName : e.memberIds.length ? e.memberIds.map(name).join(', ') : 'everyone';
    lines.push(`- ${e.allDay ? 'All day' : clock(e.start, tz)}: ${e.title} (${who})${e.location ? ` at ${e.location}` : ''}`);
  }
  for (const k of kids) {
    const planned = plannedRoutines(db, household.id, tomorrow).filter((p) => p.memberId === k.id);
    if (planned.length) lines.push(`- ${k.name}: ${planned.length} ${planned.length === 1 ? 'task' : 'tasks'}, from ${planned[0].routine.show_at} (${planned.slice(0, 3).map((p) => p.routine.title).join(', ')}${planned.length > 3 ? ', …' : ''})`);
  }

  const shopping = db.prepare(`SELECT COUNT(*) AS n FROM list_items i JOIN lists l ON l.id = i.list_id
    WHERE l.household_id = ? AND l.kind = 'shopping' AND i.done_at IS NULL`).get(household.id).n;
  if (shopping) lines.push('', `Shopping list: ${shopping} ${shopping === 1 ? 'item' : 'items'}`);

  return { title: `${household.name}: tomorrow and today`, body: lines.join('\n').trim(), date: today };
}

/**
 * Sends today's summary to each parent once, at or after the family's summary
 * time: in the bell, as a push, and by email to a confirmed address.
 */
export function sendSummaries(app, householdId) {
  const { db } = app;
  const household = db.prepare('SELECT * FROM households WHERE id = ?').get(householdId);
  const now = app.now();
  const today = dateIn(household.timezone, now);
  const hhmm = new Date(now).toLocaleTimeString('en-GB', { timeZone: household.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  if (hhmm < household.summary_time) return 0;
  const parents = db.prepare("SELECT * FROM members WHERE household_id = ? AND role IN ('admin', 'parent')").all(householdId)
    .filter((m) => !db.prepare('SELECT 1 FROM summary_log WHERE member_id = ? AND date = ?').get(m.id, today));
  if (!parents.length) return 0;
  const summary = buildSummary(app, household, today);
  for (const m of parents) {
    db.prepare('INSERT INTO summary_log (member_id, date, sent_at) VALUES (?, ?, ?)').run(m.id, today, app.nowIso());
    notify(app, { householdId, to: [m.id], kind: 'summary', title: summary.title, body: summary.body });
    if (app.mailer && m.email && m.email_verified_at && m.summary_email) {
      app.mailer({ to: m.email, subject: summary.title, text: `${summary.body}\n\nYou get this because you confirmed this address in Family Flow. Turn it off under “Your email”.` })
        .catch((err) => app.log.warn({ err: err.message }, 'summary email failed'));
    }
  }
  return parents.length;
}
