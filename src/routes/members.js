import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { publicMember } from '../auth.js';
import { hashPin, PIN_PATTERN } from '../pin.js';
import { DATE_PATTERN, isRealDate } from '../time.js';

const fields = {
  name: { type: 'string', minLength: 1, maxLength: 40 },
  role: { enum: ['admin', 'parent', 'kid'] },
  color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
  avatar: { type: ['string', 'null'], maxLength: 8 },
  pin: { type: 'string', pattern: PIN_PATTERN.source },
  birthday: { type: ['string', 'null'], pattern: DATE_PATTERN },
};
const createBody = { type: 'object', required: ['name', 'role', 'color', 'pin'], additionalProperties: false, properties: fields };
const updateBody = { type: 'object', minProperties: 1, additionalProperties: false, properties: fields };

export default async function memberRoutes(app) {
  const { db } = app;
  const find = (request) => db.prepare('SELECT * FROM members WHERE id = ? AND household_id = ?').get(request.params.id, request.member.household_id);
  const isLastAdmin = (member) => member.role === 'admin'
    && db.prepare("SELECT COUNT(*) AS n FROM members WHERE household_id = ? AND role = 'admin'").get(member.household_id).n === 1;
  const changed = (member) => app.events.publish('member.changed', { householdId: member.household_id, id: member.id });

  app.get('/api/v1/members', { config: { access: 'members.read' } }, async (request) => ({
    members: db.prepare('SELECT * FROM members WHERE household_id = ? ORDER BY created_at').all(request.member.household_id).map(publicMember),
  }));

  app.post('/api/v1/members', { config: { access: 'members.manage' }, schema: { body: createBody } }, async (request, reply) => {
    const { role, color, pin } = request.body;
    const name = request.body.name.trim();
    if (!name) return reply.code(400).send({ error: 'The name can’t be blank.' });
    if (request.body.birthday && !isRealDate(request.body.birthday)) return reply.code(400).send({ error: 'That birthday isn’t a real date.' });
    const member = { id: randomUUID(), household_id: request.member.household_id, name, role, color, avatar: request.body.avatar || null, birthday: request.body.birthday || null };
    db.prepare('INSERT INTO members (id, household_id, name, role, color, avatar, birthday, pin_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(member.id, member.household_id, name, role, color, member.avatar, member.birthday, await hashPin(pin), app.nowIso());
    recordAudit(app, member.household_id, { member: request.member, action: 'member.created', target: { type: 'member', id: member.id, name }, detail: { role } });
    changed(member);
    return reply.code(201).send({ member: publicMember(member) });
  });

  app.patch('/api/v1/members/:id', { config: { access: 'members.manage' }, schema: { body: updateBody } }, async (request, reply) => {
    const member = find(request);
    if (!member) return reply.code(404).send({ error: 'No such member.' });
    const { role, color, pin } = request.body;
    const name = request.body.name?.trim();
    if (request.body.name !== undefined && !name) return reply.code(400).send({ error: 'The name can’t be blank.' });
    if (role && role !== 'admin' && isLastAdmin(member)) return reply.code(409).send({ error: 'A family needs at least one admin.' });
    if (request.body.birthday && !isRealDate(request.body.birthday)) return reply.code(400).send({ error: 'That birthday isn’t a real date.' });

    const next = {
      name: name ?? member.name,
      role: role ?? member.role,
      color: color ?? member.color,
      avatar: request.body.avatar === undefined ? member.avatar : request.body.avatar || null,
      birthday: request.body.birthday === undefined ? member.birthday : request.body.birthday || null,
    };
    db.prepare('UPDATE members SET name = ?, role = ?, color = ?, avatar = ?, birthday = ? WHERE id = ?').run(next.name, next.role, next.color, next.avatar, next.birthday, member.id);
    const detail = Object.fromEntries(['name', 'role', 'color', 'avatar', 'birthday'].filter((k) => next[k] !== member[k]).map((k) => [k, next[k]]));

    if (pin) {
      db.prepare('UPDATE members SET pin_hash = ?, failed_pin_attempts = 0, locked_until = NULL WHERE id = ?').run(await hashPin(pin), member.id);
      // A new PIN signs the member out everywhere else.
      db.prepare('DELETE FROM sessions WHERE member_id = ? AND id IS NOT ?').run(member.id, request.sessionId);
      detail.pin = 'changed';
    }
    recordAudit(app, member.household_id, { member: request.member, action: 'member.updated', target: { type: 'member', id: member.id, name: next.name }, detail });
    changed(member);
    return { member: publicMember({ ...member, ...next }) };
  });

  app.delete('/api/v1/members/:id', { config: { access: 'members.manage' } }, async (request, reply) => {
    const member = find(request);
    if (!member) return reply.code(404).send({ error: 'No such member.' });
    if (member.id === request.member.id) return reply.code(409).send({ error: 'You can’t remove yourself.' });
    if (isLastAdmin(member)) return reply.code(409).send({ error: 'A family needs at least one admin.' });
    db.prepare('DELETE FROM members WHERE id = ?').run(member.id);
    recordAudit(app, member.household_id, { member: request.member, action: 'member.removed', target: { type: 'member', id: member.id, name: member.name } });
    changed(member);
    return reply.code(204).send();
  });
}
