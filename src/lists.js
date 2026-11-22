export const nameKey = (name) => name.trim().toLowerCase().replace(/\s+/g, ' ');

/** "2 avocados" → { quantity: "2", name: "avocados" }; "milk 2%" stays whole. */
export function parseItem(text) {
  const clean = text.trim().replace(/\s+/g, ' ');
  const m = clean.match(/^(\d+(?:[.,]\d+)?\s*(?:kg|g|l|ml|lb|lbs|oz|x|pack|packs|box|boxes|bag|bags|bottle|bottles|can|cans|dozen)?)\s+(.+)$/i);
  return m ? { quantity: m[1].replace(/\s+/g, ' '), name: m[2] } : { quantity: null, name: clean };
}

/** Counts a purchase of an item and keeps its last quantity, for "buy again". */
export function rememberBought(app, householdId, item) {
  app.db.prepare(`INSERT INTO item_memory (household_id, name_key, name, quantity, times_bought, last_bought_at)
    VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT (household_id, name_key) DO UPDATE SET name = excluded.name, quantity = excluded.quantity,
      times_bought = item_memory.times_bought + 1, last_bought_at = excluded.last_bought_at`)
    .run(householdId, nameKey(item.name), item.name, item.quantity ?? null, app.nowIso());
}

/** Things bought before and not on the list now, ticked or not, most often bought first. */
export function buyAgain(db, listId, householdId, limit = 12) {
  const onList = new Set(db.prepare('SELECT name FROM list_items WHERE list_id = ?').all(listId).map((r) => nameKey(r.name)));
  return db.prepare('SELECT * FROM item_memory WHERE household_id = ? ORDER BY times_bought DESC, last_bought_at DESC LIMIT 60')
    .all(householdId)
    .filter((m) => !onList.has(m.name_key))
    .slice(0, limit)
    .map((m) => ({ name: m.name, quantity: m.quantity }));
}

export const DEFAULT_LISTS = [['Shopping', 'shopping'], ['To-do', 'todo']];
