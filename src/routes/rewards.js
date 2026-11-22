import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { notify } from '../notify.js';
import { availablePoints, formatAmount, KINDS, memberRewards, settleDay, weekStart, weekSummary } from '../rewards.js';
import { todayFor } from '../tasks.js';
import { DATE_PATTERN, isRealDate } from '../time.js';

const itemFields = {
  title: { type: 'string', minLength: 1, maxLength: 60 },
  icon: { type: ['string', 'null'], maxLength: 8 },
  cost: { type: 'integer', minimum: 1, maximum: 100000 },
};
const itemBody = { type: 'object', required: ['title', 'cost'], additionalProperties: false, properties: itemFields };
const itemPatch = { type: 'object', minProperties: 1, additionalProperties: false, properties: itemFields };
const requestBody = { type: 'object', required: ['catalogId'], additionalProperties: false, properties: { catalogId: { type: 'string', maxLength: 64 } } };
const decisionBody = { type: 'object', required: ['decision'], additionalProperties: false, properties: { decision: { enum: ['approve', 'reject'] } } };
const entryBody = {
  type: 'object',
  required: ['memberId', 'kind', 'type', 'amount'],
  additionalProperties: false,
  properties: {
    memberId: { type: 'string', maxLength: 64 },
    kind: { enum: KINDS },
    // payout: a positive amount used or paid out. correction: any non-zero change.
    type: { enum: ['payout', 'correction'] },
    amount: { type: 'integer', minimum: -100000, maximum: 100000 },
    note: { type: ['string', 'null'], maxLength: 80 },
  },
};
const settingsBody = { type: 'object', required: ['bonusPoints'], additionalProperties: false, properties: { bonusPoints: { type: 'integer', minimum: 0, maximum: 1000 } } };
const weekQuery = { type: 'object', additionalProperties: false, properties: { start: { type: 'string', pattern: DATE_PATTERN } } };

const publicItem = (r) => ({ id: r.id, title: r.title, icon: r.icon, cost: r.cost });
const publicRequest = (r) => ({
  id: r.id, memberId: r.member_id, title: r.title, icon: r.icon, cost: r.cost, status: r.status, requestedAt: r.requested_at, decidedAt: r.decided_at,
});
const publicEntry = (e) => ({ id: e.id, kind: e.kind, amount: e.amount, reason: e.reason, note: e.note, at: e.created_at, date: e.bonus_date });

export default async function rewardRoutes(app) {
  const { db } = app;
  const isParent = (m) => m.role === 'admin' || m.role === 'parent';
  const memberOf = (householdId, id) => db.prepare('SELECT * FROM members WHERE id = ? AND household_id = ?').get(id, householdId);
  const changed = (householdId, id) => app.events.publish('rewards.changed', { householdId, id });

  // A kid sees their own; parents see anyone's.
  app.get('/api/v1/rewards/members/:id', { config: { access: 'rewards.read' } }, async (request, reply) => {
    const member = memberOf(request.member.household_id, request.params.id);
    if (!member || (!isParent(request.member) && member.id !== request.member.id)) return reply.code(404).send({ error: 'No such member.' });
    const today = todayFor(app, member.household_id);
    return {
      ...memberRewards(app, member, today),
      ledger: db.prepare('SELECT * FROM ledger WHERE member_id = ? ORDER BY id DESC LIMIT 30').all(member.id).map(publicEntry),
      requests: db.prepare("SELECT * FROM redemptions WHERE member_id = ? AND (status = 'pending' OR requested_at >= ?) ORDER BY requested_at DESC, rowid DESC LIMIT 10")
        .all(member.id, new Date(app.now() - 7 * 86_400_000).toISOString()).map(publicRequest),
    };
  });

  app.get('/api/v1/rewards/overview', { config: { access: 'rewards.manage' } }, async (request) => {
    const householdId = request.member.household_id;
    const today = todayFor(app, householdId);
    return {
      bonusPoints: db.prepare('SELECT bonus_points FROM households WHERE id = ?').get(householdId).bonus_points,
      members: db.prepare('SELECT * FROM members WHERE household_id = ? ORDER BY created_at').all(householdId).map((m) => memberRewards(app, m, today)),
      requests: db.prepare("SELECT * FROM redemptions WHERE household_id = ? AND status = 'pending' ORDER BY requested_at").all(householdId).map(publicRequest),
    };
  });

  app.get('/api/v1/rewards/week', { config: { access: 'rewards.manage' }, schema: { querystring: weekQuery } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const start = request.query.start ?? weekStart(todayFor(app, householdId));
    if (!isRealDate(start)) return reply.code(400).send({ error: 'Not a real date.' });
    return weekSummary(app, householdId, weekStart(start));
  });

  app.patch('/api/v1/rewards/settings', { config: { access: 'rewards.manage' }, schema: { body: settingsBody } }, async (request) => {
    const householdId = request.member.household_id;
    db.prepare('UPDATE households SET bonus_points = ? WHERE id = ?').run(request.body.bonusPoints, householdId);
    recordAudit(app, householdId, { member: request.member, action: 'rewards.settings', target: null, detail: { bonusPoints: request.body.bonusPoints } });
    // Today's bonus follows the new value if it isn't earned yet.
    settleDay(app, householdId, todayFor(app, householdId), request.member.id);
    changed(householdId);
    return { bonusPoints: request.body.bonusPoints };
  });

  // --- Catalog ----------------------------------------------------------------

  app.get('/api/v1/rewards/catalog', { config: { access: 'rewards.read' } }, async (request) => ({
    items: db.prepare('SELECT * FROM catalog WHERE household_id = ? ORDER BY cost, title').all(request.member.household_id).map(publicItem),
  }));

  app.post('/api/v1/rewards/catalog', { config: { access: 'rewards.manage' }, schema: { body: itemBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const title = request.body.title.trim();
    if (!title) return reply.code(400).send({ error: 'The title can’t be blank.' });
    const item = { id: randomUUID(), title, icon: request.body.icon || null, cost: request.body.cost };
    db.prepare('INSERT INTO catalog (id, household_id, title, icon, cost, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(item.id, householdId, item.title, item.icon, item.cost, app.nowIso());
    recordAudit(app, householdId, { member: request.member, action: 'catalog.created', target: { type: 'catalog', id: item.id, name: title }, detail: { cost: item.cost } });
    changed(householdId);
    return reply.code(201).send({ item });
  });

  app.patch('/api/v1/rewards/catalog/:id', { config: { access: 'rewards.manage' }, schema: { body: itemPatch } }, async (request, reply) => {
    const item = db.prepare('SELECT * FROM catalog WHERE id = ? AND household_id = ?').get(request.params.id, request.member.household_id);
    if (!item) return reply.code(404).send({ error: 'No such reward.' });
    const title = (request.body.title ?? item.title).trim();
    if (!title) return reply.code(400).send({ error: 'The title can’t be blank.' });
    const next = { title, icon: request.body.icon === undefined ? item.icon : request.body.icon || null, cost: request.body.cost ?? item.cost };
    db.prepare('UPDATE catalog SET title = ?, icon = ?, cost = ? WHERE id = ?').run(next.title, next.icon, next.cost, item.id);
    recordAudit(app, item.household_id, { member: request.member, action: 'catalog.updated', target: { type: 'catalog', id: item.id, name: title }, detail: { cost: next.cost } });
    changed(item.household_id);
    return { item: publicItem({ ...item, ...next }) };
  });

  app.delete('/api/v1/rewards/catalog/:id', { config: { access: 'rewards.manage' } }, async (request, reply) => {
    const item = db.prepare('SELECT * FROM catalog WHERE id = ? AND household_id = ?').get(request.params.id, request.member.household_id);
    if (!item) return reply.code(404).send({ error: 'No such reward.' });
    db.prepare('DELETE FROM catalog WHERE id = ?').run(item.id);
    recordAudit(app, item.household_id, { member: request.member, action: 'catalog.deleted', target: { type: 'catalog', id: item.id, name: item.title } });
    changed(item.household_id);
    return reply.code(204).send();
  });

  // --- Requests ---------------------------------------------------------------

  app.post('/api/v1/rewards/requests', { config: { access: 'rewards.request' }, schema: { body: requestBody } }, async (request, reply) => {
    const me = request.member;
    const item = db.prepare('SELECT * FROM catalog WHERE id = ? AND household_id = ?').get(request.body.catalogId, me.household_id);
    if (!item) return reply.code(404).send({ error: 'No such reward.' });
    const available = availablePoints(db, me.id);
    if (available < item.cost) return reply.code(409).send({ error: `You need ${item.cost - available} more points.`, available });
    const id = randomUUID();
    db.prepare("INSERT INTO redemptions (id, household_id, member_id, catalog_id, title, icon, cost, status, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)")
      .run(id, me.household_id, me.id, item.id, item.title, item.icon, item.cost, app.nowIso());
    recordAudit(app, me.household_id, { member: me, action: 'reward.requested', target: { type: 'redemption', id, name: item.title }, detail: { cost: item.cost } });
    notify(app, { householdId: me.household_id, to: 'parents', except: me.id, kind: 'reward', title: `${me.name} asks for “${item.title}”`, body: `★ ${item.cost}` });
    changed(me.household_id, me.id);
    return reply.code(201).send({ request: publicRequest(db.prepare('SELECT * FROM redemptions WHERE id = ?').get(id)) });
  });

  app.delete('/api/v1/rewards/requests/:id', { config: { access: 'rewards.request' } }, async (request, reply) => {
    const r = db.prepare("SELECT * FROM redemptions WHERE id = ? AND member_id = ? AND status = 'pending'").get(request.params.id, request.member.id);
    if (!r) return reply.code(404).send({ error: 'No such request.' });
    db.prepare("UPDATE redemptions SET status = 'cancelled', decided_at = ?, decided_by = ? WHERE id = ?").run(app.nowIso(), request.member.id, r.id);
    recordAudit(app, r.household_id, { member: request.member, action: 'reward.cancelled', target: { type: 'redemption', id: r.id, name: r.title } });
    changed(r.household_id, r.member_id);
    return reply.code(204).send();
  });

  app.post('/api/v1/rewards/requests/:id/decision', { config: { access: 'rewards.manage' }, schema: { body: decisionBody } }, async (request, reply) => {
    const r = db.prepare("SELECT * FROM redemptions WHERE id = ? AND household_id = ? AND status = 'pending'").get(request.params.id, request.member.household_id);
    if (!r) return reply.code(404).send({ error: 'No such request.' });
    const approve = request.body.decision === 'approve';
    const kid = memberOf(r.household_id, r.member_id);
    // Undos since the request can have lowered the balance.
    if (approve && (db.prepare("SELECT IFNULL(SUM(amount), 0) AS n FROM ledger WHERE member_id = ? AND kind = 'points'").get(r.member_id).n < r.cost)) {
      return reply.code(409).send({ error: `${kid.name} doesn’t have ${r.cost} points any more.` });
    }
    db.prepare('UPDATE redemptions SET status = ?, decided_at = ?, decided_by = ? WHERE id = ?').run(approve ? 'approved' : 'rejected', app.nowIso(), request.member.id, r.id);
    if (approve) {
      db.prepare(`INSERT INTO ledger (household_id, member_id, kind, amount, reason, redemption_id, note, created_at, created_by)
        VALUES (?, ?, 'points', ?, 'redeem', ?, ?, ?, ?)`).run(r.household_id, r.member_id, -r.cost, r.id, r.title, app.nowIso(), request.member.id);
    }
    recordAudit(app, r.household_id, {
      member: request.member, action: approve ? 'reward.approved' : 'reward.rejected', target: { type: 'redemption', id: r.id, name: r.title }, detail: { for: kid.name, cost: r.cost },
    });
    notify(app, { householdId: r.household_id, to: [r.member_id], kind: 'reward', title: approve ? `“${r.title}” is approved` : `Not now for “${r.title}”`, body: approve ? `★ ${r.cost} spent` : 'Your points are back.' });
    changed(r.household_id, r.member_id);
    return { request: publicRequest(db.prepare('SELECT * FROM redemptions WHERE id = ?').get(r.id)) };
  });

  // --- Payouts and corrections ------------------------------------------------

  app.post('/api/v1/rewards/ledger', { config: { access: 'rewards.manage' }, schema: { body: entryBody } }, async (request, reply) => {
    const { kind, type, amount } = request.body;
    const member = memberOf(request.member.household_id, request.body.memberId);
    if (!member) return reply.code(404).send({ error: 'No such member.' });
    if (amount === 0) return reply.code(400).send({ error: 'The amount can’t be 0.' });
    if (type === 'payout') {
      if (amount < 0) return reply.code(400).send({ error: 'Pay out a positive amount.' });
      const balance = db.prepare('SELECT IFNULL(SUM(amount), 0) AS n FROM ledger WHERE member_id = ? AND kind = ?').get(member.id, kind).n;
      if (amount > balance) return reply.code(409).send({ error: `${member.name} only has ${formatAmount(kind, balance)}.`, balance });
    }
    const note = request.body.note?.trim() || null;
    db.prepare(`INSERT INTO ledger (household_id, member_id, kind, amount, reason, note, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(member.household_id, member.id, kind, type === 'payout' ? -amount : amount, type, note, app.nowIso(), request.member.id);
    recordAudit(app, member.household_id, {
      member: request.member, action: `rewards.${type}`, target: { type: 'member', id: member.id, name: member.name }, detail: { kind, amount, note },
    });
    changed(member.household_id, member.id);
    return reply.code(201).send(memberRewards(app, member, todayFor(app, member.household_id)));
  });
}
