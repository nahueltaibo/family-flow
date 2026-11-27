import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { notify } from '../notify.js';
import { availablePoints, balance, memberRewards, settleDay, weekChange, weekStart, weekSummary } from '../rewards.js';
import { todayFor } from '../tasks.js';
import { DATE_PATTERN, isRealDate } from '../time.js';
import { ICON_ERROR, iconSchema, isIcon } from './tasks.js';

const itemFields = {
  title: { type: 'string', minLength: 1, maxLength: 60 },
  icon: iconSchema,
  cost: { type: 'integer', minimum: 1, maximum: 100000 },
};
const itemBody = { type: 'object', required: ['title', 'cost'], additionalProperties: false, properties: itemFields };
const itemPatch = { type: 'object', minProperties: 1, additionalProperties: false, properties: itemFields };
const requestBody = { type: 'object', required: ['catalogId'], additionalProperties: false, properties: { catalogId: { type: 'string', maxLength: 64 } } };
const decisionBody = { type: 'object', required: ['decision'], additionalProperties: false, properties: { decision: { enum: ['approve', 'reject'] } } };
const entryBody = {
  type: 'object',
  required: ['memberId', 'amount'],
  additionalProperties: false,
  properties: {
    memberId: { type: 'string', maxLength: 64 },
    amount: { type: 'integer', minimum: -100000, maximum: 100000 },
    note: { type: ['string', 'null'], maxLength: 80 },
  },
};
const ruleFields = {
  title: { type: 'string', minLength: 1, maxLength: 60 },
  cost: { type: 'integer', minimum: 1, maximum: 100000 },
};
const ruleBody = { type: 'object', required: ['title', 'cost'], additionalProperties: false, properties: ruleFields };
const rulePatch = { type: 'object', minProperties: 1, additionalProperties: false, properties: ruleFields };
// A house rule by id, or "something else" with a title and cost, saved as a rule unless save is false.
const penaltyBody = {
  type: 'object',
  required: ['memberId'],
  additionalProperties: false,
  properties: {
    memberId: { type: 'string', maxLength: 64 },
    ruleId: { type: 'string', maxLength: 64 },
    ...ruleFields,
    save: { type: 'boolean' },
    note: { type: ['string', 'null'], maxLength: 80 },
  },
};
const settingsBody = { type: 'object', required: ['bonusPoints'], additionalProperties: false, properties: { bonusPoints: { type: 'integer', minimum: 0, maximum: 1000 } } };
const weekQuery = { type: 'object', additionalProperties: false, properties: { start: { type: 'string', pattern: DATE_PATTERN } } };

const publicItem = (r) => ({ id: r.id, title: r.title, icon: r.icon, cost: r.cost });
const publicRequest = (r) => ({
  id: r.id, memberId: r.member_id, catalogId: r.catalog_id, title: r.title, icon: r.icon, cost: r.cost, status: r.status, requestedAt: r.requested_at, decidedAt: r.decided_at,
});
const publicRule = (r) => ({ id: r.id, title: r.title, cost: r.cost, uses: r.uses, lastUsedAt: r.last_used_at });
/** "Not sharing the tablet" reads as "…: not sharing the tablet" mid-sentence, but "TV" stays "TV". */
const midSentence = (text) => (/^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text);
const publicEntry = (e) => ({ id: e.id, amount: e.amount, reason: e.reason, note: e.note, at: e.created_at, date: e.bonus_date });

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
      members: db.prepare('SELECT * FROM members WHERE household_id = ? ORDER BY created_at').all(householdId)
        .map((m) => ({ ...memberRewards(app, m, today), weekChange: weekChange(app, m.id, householdId, today) })),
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
    // Like a task's: one emoji, or none.
    if (!isIcon(request.body.icon)) return reply.code(400).send({ error: ICON_ERROR });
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
    if (!isIcon(request.body.icon)) return reply.code(400).send({ error: ICON_ERROR });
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
    if (available < item.cost) return reply.code(409).send({ error: `You need ${item.cost - available} more stars.`, available });
    const id = randomUUID();
    db.prepare("INSERT INTO redemptions (id, household_id, member_id, catalog_id, title, icon, cost, status, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)")
      .run(id, me.household_id, me.id, item.id, item.title, item.icon, item.cost, app.nowIso());
    recordAudit(app, me.household_id, { member: me, action: 'reward.requested', target: { type: 'redemption', id, name: item.title }, detail: { cost: item.cost } });
    notify(app, { householdId: me.household_id, to: 'parents', except: me.id, kind: 'request', title: `${me.name} asks for “${item.title}”`, body: `★ ${item.cost}` });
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
    if (approve && balance(db, r.member_id) < r.cost) {
      return reply.code(409).send({ error: `${kid.name} doesn’t have ${r.cost} stars any more.` });
    }
    db.prepare('UPDATE redemptions SET status = ?, decided_at = ?, decided_by = ? WHERE id = ?').run(approve ? 'approved' : 'rejected', app.nowIso(), request.member.id, r.id);
    if (approve) {
      db.prepare(`INSERT INTO ledger (household_id, member_id, kind, amount, reason, redemption_id, note, created_at, created_by)
        VALUES (?, ?, 'points', ?, 'redeem', ?, ?, ?, ?)`).run(r.household_id, r.member_id, -r.cost, r.id, r.title, app.nowIso(), request.member.id);
    }
    recordAudit(app, r.household_id, {
      member: request.member, action: approve ? 'reward.approved' : 'reward.rejected', target: { type: 'redemption', id: r.id, name: r.title }, detail: { for: kid.name, cost: r.cost },
    });
    notify(app, { householdId: r.household_id, to: [r.member_id], kind: 'reward', title: approve ? `“${r.title}” is approved` : `Not now for “${r.title}”`, body: approve ? `★ ${r.cost} spent` : 'Your stars are back.' });
    changed(r.household_id, r.member_id);
    return { request: publicRequest(db.prepare('SELECT * FROM redemptions WHERE id = ?').get(r.id)) };
  });

  // --- Corrections -------------------------------------------------------------

  app.post('/api/v1/rewards/ledger', { config: { access: 'rewards.manage' }, schema: { body: entryBody } }, async (request, reply) => {
    const { amount } = request.body;
    const member = memberOf(request.member.household_id, request.body.memberId);
    if (!member) return reply.code(404).send({ error: 'No such member.' });
    if (amount === 0) return reply.code(400).send({ error: 'The amount can’t be 0.' });
    const have = balance(db, member.id);
    if (have + amount < 0) return reply.code(409).send({ error: `${member.name} only has ${have} stars.`, balance: have });
    const note = request.body.note?.trim() || null;
    db.prepare(`INSERT INTO ledger (household_id, member_id, kind, amount, reason, note, created_at, created_by) VALUES (?, ?, 'points', ?, 'correction', ?, ?, ?)`)
      .run(member.household_id, member.id, amount, note, app.nowIso(), request.member.id);
    recordAudit(app, member.household_id, {
      member: request.member, action: 'rewards.correction', target: { type: 'member', id: member.id, name: member.name }, detail: { amount, note },
    });
    changed(member.household_id, member.id);
    return reply.code(201).send(memberRewards(app, member, todayFor(app, member.household_id)));
  });

  // --- House rules and taking stars --------------------------------------------

  const rulesOf = (householdId) => db.prepare('SELECT * FROM house_rules WHERE household_id = ? ORDER BY uses DESC, title').all(householdId);
  const findRule = (householdId, id) => db.prepare('SELECT * FROM house_rules WHERE id = ? AND household_id = ?').get(id, householdId);
  const addRule = (householdId, title, cost) => {
    const rule = { id: randomUUID(), household_id: householdId, title, cost, uses: 0, last_used_at: null };
    db.prepare('INSERT INTO house_rules (id, household_id, title, cost, created_at) VALUES (?, ?, ?, ?, ?)').run(rule.id, householdId, title, cost, app.nowIso());
    return rule;
  };

  app.get('/api/v1/rewards/rules', { config: { access: 'rewards.manage' } }, async (request) => ({ rules: rulesOf(request.member.household_id).map(publicRule) }));

  app.post('/api/v1/rewards/rules', { config: { access: 'rewards.manage' }, schema: { body: ruleBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const title = request.body.title.trim();
    if (!title) return reply.code(400).send({ error: 'The rule needs a name.' });
    const rule = addRule(householdId, title, request.body.cost);
    recordAudit(app, householdId, { member: request.member, action: 'rule.created', target: { type: 'rule', id: rule.id, name: title }, detail: { cost: rule.cost } });
    changed(householdId);
    return reply.code(201).send({ rule: publicRule(rule) });
  });

  app.patch('/api/v1/rewards/rules/:id', { config: { access: 'rewards.manage' }, schema: { body: rulePatch } }, async (request, reply) => {
    const rule = findRule(request.member.household_id, request.params.id);
    if (!rule) return reply.code(404).send({ error: 'No such rule.' });
    const title = (request.body.title ?? rule.title).trim();
    if (!title) return reply.code(400).send({ error: 'The rule needs a name.' });
    const cost = request.body.cost ?? rule.cost;
    db.prepare('UPDATE house_rules SET title = ?, cost = ? WHERE id = ?').run(title, cost, rule.id);
    recordAudit(app, rule.household_id, { member: request.member, action: 'rule.updated', target: { type: 'rule', id: rule.id, name: title }, detail: { cost } });
    changed(rule.household_id);
    return { rule: publicRule({ ...rule, title, cost }) };
  });

  app.delete('/api/v1/rewards/rules/:id', { config: { access: 'rewards.manage' } }, async (request, reply) => {
    const rule = findRule(request.member.household_id, request.params.id);
    if (!rule) return reply.code(404).send({ error: 'No such rule.' });
    db.prepare('DELETE FROM house_rules WHERE id = ?').run(rule.id);
    recordAudit(app, rule.household_id, { member: request.member, action: 'rule.deleted', target: { type: 'rule', id: rule.id, name: rule.title } });
    changed(rule.household_id);
    return reply.code(204).send();
  });

  // Takes stars by a house rule. A kid never drops below 0: with fewer stars than the rule costs, it takes what's there.
  app.post('/api/v1/rewards/penalties', { config: { access: 'rewards.manage' }, schema: { body: penaltyBody } }, async (request, reply) => {
    const me = request.member;
    const b = request.body;
    const member = memberOf(me.household_id, b.memberId);
    if (!member) return reply.code(404).send({ error: 'No such member.' });
    let rule = null;
    if (b.ruleId) {
      rule = findRule(me.household_id, b.ruleId);
      if (!rule) return reply.code(404).send({ error: 'No such rule.' });
    } else {
      const title = b.title?.trim();
      if (!title || !b.cost) return reply.code(400).send({ error: 'Pick a rule, or say what happened and how many stars.' });
      rule = { id: null, title, cost: b.cost };
    }
    const have = balance(db, member.id);
    if (have <= 0) return reply.code(409).send({ error: `${member.name} has no stars to take.`, balance: have });
    if (!rule.id && b.save !== false) rule = addRule(me.household_id, rule.title, rule.cost);
    const amount = Math.min(rule.cost, have);
    const note = b.note?.trim() || null;
    if (rule.id) db.prepare('UPDATE house_rules SET uses = uses + 1, last_used_at = ? WHERE id = ?').run(app.nowIso(), rule.id);
    db.prepare(`INSERT INTO ledger (household_id, member_id, kind, amount, reason, house_rule_id, note, created_at, created_by)
      VALUES (?, ?, 'points', ?, 'penalty', ?, ?, ?, ?)`).run(member.household_id, member.id, -amount, rule.id, note ? `${rule.title}: ${note}` : rule.title, app.nowIso(), me.id);
    recordAudit(app, member.household_id, {
      member: me, action: 'rewards.penalty', target: { type: 'member', id: member.id, name: member.name }, detail: { amount: -amount, rule: rule.title },
    });
    notify(app, {
      householdId: member.household_id, to: [member.id], kind: 'reward',
      title: `${me.name} took ${amount} ${amount === 1 ? 'star' : 'stars'}: ${midSentence(rule.title)}`, body: note,
    });
    changed(member.household_id, member.id);
    return reply.code(201).send({ taken: amount, rule: rule.id ? publicRule(findRule(me.household_id, rule.id)) : null, ...memberRewards(app, member, todayFor(app, member.household_id)) });
  });
}
