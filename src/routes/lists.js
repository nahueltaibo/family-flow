import { randomUUID } from 'node:crypto';
import { recordAudit } from '../audit.js';
import { buyAgain, CATEGORIES, DEFAULT_LISTS, guessCategory, parseItem, remember } from '../lists.js';

const KINDS = ['shopping', 'todo', 'packing', 'other'];
const listBody = {
  type: 'object', required: ['name'], additionalProperties: false,
  properties: { name: { type: 'string', minLength: 1, maxLength: 40 }, kind: { enum: KINDS } },
};
const listPatch = { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', minLength: 1, maxLength: 40 } } };
const itemBody = {
  type: 'object', required: ['text'], additionalProperties: false,
  properties: { text: { type: 'string', minLength: 1, maxLength: 120 }, category: { enum: CATEGORIES } },
};
const itemPatch = {
  type: 'object', minProperties: 1, additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 100 },
    quantity: { type: ['string', 'null'], maxLength: 30 },
    category: { enum: CATEGORIES },
    note: { type: ['string', 'null'], maxLength: 200 },
    done: { type: 'boolean' },
  },
};

export default async function listRoutes(app) {
  const { db } = app;
  const changed = (householdId, id) => app.events.publish('lists.changed', { householdId, id });
  const findList = (request, id = request.params.id) => db.prepare('SELECT * FROM lists WHERE id = ? AND household_id = ?').get(id, request.member.household_id);
  const findItem = (request) => db.prepare('SELECT * FROM list_items WHERE id = ? AND household_id = ?').get(request.params.id, request.member.household_id);
  const nameOf = (id) => db.prepare('SELECT name FROM members WHERE id = ?').get(id)?.name ?? null;
  const publicItem = (i) => ({
    id: i.id, listId: i.list_id, name: i.name, quantity: i.quantity, category: i.category, note: i.note,
    done: Boolean(i.done_at), doneAt: i.done_at, addedBy: nameOf(i.added_by), createdAt: i.created_at,
  });
  const counts = (listId) => db.prepare('SELECT COUNT(*) FILTER (WHERE done_at IS NULL) AS open, COUNT(*) FILTER (WHERE done_at IS NOT NULL) AS done FROM list_items WHERE list_id = ?').get(listId);
  const publicList = (l) => ({ id: l.id, name: l.name, kind: l.kind, ...counts(l.id) });

  // A family starts with a shopping list and a to-do list.
  const listsOf = (householdId) => {
    let rows = db.prepare('SELECT * FROM lists WHERE household_id = ? ORDER BY position, created_at').all(householdId);
    if (rows.length === 0) {
      DEFAULT_LISTS.forEach(([name, kind], i) => db.prepare('INSERT INTO lists (id, household_id, name, kind, position, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(randomUUID(), householdId, name, kind, i, app.nowIso()));
      rows = db.prepare('SELECT * FROM lists WHERE household_id = ? ORDER BY position, created_at').all(householdId);
    }
    return rows;
  };

  app.get('/api/v1/lists', { config: { access: 'lists.read' } }, async (request) => ({
    lists: listsOf(request.member.household_id).map(publicList),
    categories: CATEGORIES,
  }));

  app.get('/api/v1/lists/:id', { config: { access: 'lists.read' } }, async (request, reply) => {
    const list = findList(request);
    if (!list) return reply.code(404).send({ error: 'No such list.' });
    const items = db.prepare('SELECT * FROM list_items WHERE list_id = ? ORDER BY done_at IS NOT NULL, created_at').all(list.id).map(publicItem);
    return { list: publicList(list), items, buyAgain: list.kind === 'shopping' ? buyAgain(db, list.id, list.household_id) : [] };
  });

  app.post('/api/v1/lists', { config: { access: 'lists.manage' }, schema: { body: listBody } }, async (request, reply) => {
    const householdId = request.member.household_id;
    const name = request.body.name.trim();
    if (!name) return reply.code(400).send({ error: 'The name can’t be blank.' });
    const id = randomUUID();
    const position = db.prepare('SELECT IFNULL(MAX(position), -1) + 1 AS n FROM lists WHERE household_id = ?').get(householdId).n;
    db.prepare('INSERT INTO lists (id, household_id, name, kind, position, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, householdId, name, request.body.kind ?? 'other', position, app.nowIso());
    recordAudit(app, householdId, { member: request.member, action: 'list.created', target: { type: 'list', id, name } });
    changed(householdId, id);
    return reply.code(201).send({ list: publicList(db.prepare('SELECT * FROM lists WHERE id = ?').get(id)) });
  });

  app.patch('/api/v1/lists/:id', { config: { access: 'lists.manage' }, schema: { body: listPatch } }, async (request, reply) => {
    const list = findList(request);
    if (!list) return reply.code(404).send({ error: 'No such list.' });
    const name = request.body.name.trim();
    if (!name) return reply.code(400).send({ error: 'The name can’t be blank.' });
    db.prepare('UPDATE lists SET name = ? WHERE id = ?').run(name, list.id);
    recordAudit(app, list.household_id, { member: request.member, action: 'list.renamed', target: { type: 'list', id: list.id, name }, detail: { from: list.name } });
    changed(list.household_id, list.id);
    return { list: publicList({ ...list, name }) };
  });

  app.delete('/api/v1/lists/:id', { config: { access: 'lists.manage' } }, async (request, reply) => {
    const list = findList(request);
    if (!list) return reply.code(404).send({ error: 'No such list.' });
    if (db.prepare('SELECT COUNT(*) AS n FROM lists WHERE household_id = ?').get(list.household_id).n === 1) {
      return reply.code(409).send({ error: 'Keep at least one list.' });
    }
    db.prepare('DELETE FROM lists WHERE id = ?').run(list.id);
    recordAudit(app, list.household_id, { member: request.member, action: 'list.deleted', target: { type: 'list', id: list.id, name: list.name } });
    changed(list.household_id, list.id);
    return reply.code(204).send();
  });

  app.post('/api/v1/lists/:id/items', { config: { access: 'lists.edit' }, schema: { body: itemBody } }, async (request, reply) => {
    const list = findList(request);
    if (!list) return reply.code(404).send({ error: 'No such list.' });
    const { name, quantity } = parseItem(request.body.text);
    if (!name.trim()) return reply.code(400).send({ error: 'Type what to add.' });
    // Adding something already on the list updates it instead of listing it twice.
    const existing = db.prepare('SELECT * FROM list_items WHERE list_id = ? AND done_at IS NULL AND lower(name) = lower(?)').get(list.id, name);
    if (existing) {
      if (quantity) db.prepare('UPDATE list_items SET quantity = ? WHERE id = ?').run(quantity, existing.id);
      changed(list.household_id, list.id);
      return { item: publicItem(db.prepare('SELECT * FROM list_items WHERE id = ?').get(existing.id)), merged: true };
    }
    const category = list.kind === 'shopping' ? request.body.category ?? guessCategory(db, list.household_id, name) : null;
    const id = randomUUID();
    db.prepare('INSERT INTO list_items (id, list_id, household_id, name, quantity, category, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, list.id, list.household_id, name, quantity, category, request.member.id, app.nowIso());
    changed(list.household_id, list.id);
    return reply.code(201).send({ item: publicItem(db.prepare('SELECT * FROM list_items WHERE id = ?').get(id)) });
  });

  app.patch('/api/v1/items/:id', { config: { access: 'lists.edit' }, schema: { body: itemPatch } }, async (request, reply) => {
    const item = findItem(request);
    if (!item) return reply.code(404).send({ error: 'No such item.' });
    const list = findList(request, item.list_id);
    const b = request.body;
    const next = {
      name: b.name === undefined ? item.name : b.name.trim(),
      quantity: b.quantity === undefined ? item.quantity : b.quantity?.trim() || null,
      category: b.category ?? item.category,
      note: b.note === undefined ? item.note : b.note?.trim() || null,
    };
    if (!next.name) return reply.code(400).send({ error: 'The name can’t be blank.' });
    let doneAt = item.done_at;
    let doneBy = item.done_by;
    if (b.done === true && !item.done_at) {
      doneAt = app.nowIso();
      doneBy = request.member.id;
    } else if (b.done === false) {
      doneAt = null;
      doneBy = null;
    }
    db.prepare('UPDATE list_items SET name = ?, quantity = ?, category = ?, note = ?, done_at = ?, done_by = ? WHERE id = ?')
      .run(next.name, next.quantity, next.category, next.note, doneAt, doneBy, item.id);
    if (list.kind === 'shopping') {
      // Picking an aisle teaches it; ticking an item counts as buying it.
      if (b.category) remember(app, item.household_id, { ...next });
      if (b.done === true && !item.done_at) remember(app, item.household_id, { ...next }, { bought: true });
    }
    changed(item.household_id, item.list_id);
    return { item: publicItem(db.prepare('SELECT * FROM list_items WHERE id = ?').get(item.id)) };
  });

  app.delete('/api/v1/items/:id', { config: { access: 'lists.edit' } }, async (request, reply) => {
    const item = findItem(request);
    if (!item) return reply.code(404).send({ error: 'No such item.' });
    db.prepare('DELETE FROM list_items WHERE id = ?').run(item.id);
    changed(item.household_id, item.list_id);
    return reply.code(204).send();
  });

  app.post('/api/v1/lists/:id/clear-done', { config: { access: 'lists.edit' } }, async (request, reply) => {
    const list = findList(request);
    if (!list) return reply.code(404).send({ error: 'No such list.' });
    const removed = db.prepare('DELETE FROM list_items WHERE list_id = ? AND done_at IS NOT NULL').run(list.id).changes;
    if (removed) {
      recordAudit(app, list.household_id, { member: request.member, action: 'list.cleared', target: { type: 'list', id: list.id, name: list.name }, detail: { count: removed } });
      changed(list.household_id, list.id);
    }
    return { removed };
  });
}
