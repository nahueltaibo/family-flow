/** Aisles, in the order a typical shop walks them. */
export const CATEGORIES = ['Produce', 'Bakery', 'Dairy & eggs', 'Meat & fish', 'Pantry', 'Frozen', 'Drinks', 'Snacks', 'Household', 'Personal care', 'Other'];

// A starting guess for an aisle: the longest matching word wins, so "popcorn" isn't "corn".
// The family's own choices win once an item has one.
const KEYWORDS = {
  Produce: ['apple', 'banana', 'avocado', 'lettuce', 'spinach', 'tomato', 'potato', 'onion', 'garlic', 'carrot', 'cucumber', 'pepper', 'lemon', 'lime', 'orange', 'grape', 'berr', 'broccoli', 'mushroom', 'celery', 'pear', 'melon', 'kale', 'herb', 'cilantro', 'parsley', 'zucchini', 'corn', 'fruit', 'salad'],
  Bakery: ['bread', 'bagel', 'bun', 'tortilla', 'wrap', 'croissant', 'muffin', 'pita', 'naan', 'cake'],
  Snacks: ['chips', 'chip', 'cracker', 'cookie', 'chocolate', 'candy', 'popcorn', 'granola', 'pretzel', 'nut'],
  Pantry: ['rice', 'pasta', 'flour', 'sugar', 'salt', 'oil', 'vinegar', 'sauce', 'cereal', 'oat', 'bean', 'lentil', 'spice', 'honey', 'jam', 'peanut butter', 'soup', 'stock', 'taco', 'coffee', 'tea', 'can '],
  'Dairy & eggs': ['milk', 'cheese', 'yogurt', 'yoghurt', 'butter', 'cream', 'egg', 'kefir'],
  'Meat & fish': ['chicken', 'beef', 'pork', 'turkey', 'ham', 'bacon', 'sausage', 'salmon', 'fish', 'shrimp', 'tuna', 'mince', 'steak'],
  Frozen: ['frozen', 'ice cream', 'pizza', 'fries'],
  Drinks: ['orange juice', 'apple juice', 'juice', 'water', 'soda', 'pop', 'beer', 'wine', 'sparkling'],
  Household: ['soap', 'detergent', 'paper towel', 'toilet paper', 'tissue', 'bag', 'foil', 'wrap', 'sponge', 'bleach', 'battery', 'batteries', 'trash', 'dish'],
  'Personal care': ['shampoo', 'toothpaste', 'toothbrush', 'deodorant', 'conditioner', 'lotion', 'sunscreen', 'razor', 'floss', 'diaper', 'wipes'],
};

export const nameKey = (name) => name.trim().toLowerCase().replace(/\s+/g, ' ');

/** "2 avocados" → { quantity: "2", name: "avocados" }; "milk 2%" stays whole. */
export function parseItem(text) {
  const clean = text.trim().replace(/\s+/g, ' ');
  const m = clean.match(/^(\d+(?:[.,]\d+)?\s*(?:kg|g|l|ml|lb|lbs|oz|x|pack|packs|box|boxes|bag|bags|bottle|bottles|can|cans|dozen)?)\s+(.+)$/i);
  return m ? { quantity: m[1].replace(/\s+/g, ' '), name: m[2] } : { quantity: null, name: clean };
}

export function guessCategory(db, householdId, name) {
  const known = db.prepare('SELECT category FROM item_memory WHERE household_id = ? AND name_key = ?').get(householdId, nameKey(name));
  if (known?.category) return known.category;
  const lower = ` ${name.toLowerCase()} `;
  let best = { category: 'Other', length: 0 };
  for (const [category, words] of Object.entries(KEYWORDS)) {
    for (const w of words) if (w.length > best.length && lower.includes(w)) best = { category, length: w.length };
  }
  return best.category;
}

/** Remembers an item's aisle and quantity; `bought` also counts a purchase. */
export function remember(app, householdId, item, { bought = false } = {}) {
  app.db.prepare(`INSERT INTO item_memory (household_id, name_key, name, category, quantity, times_bought, last_bought_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (household_id, name_key) DO UPDATE SET name = excluded.name, category = excluded.category, quantity = excluded.quantity,
      times_bought = item_memory.times_bought + excluded.times_bought,
      last_bought_at = COALESCE(excluded.last_bought_at, item_memory.last_bought_at)`)
    .run(householdId, nameKey(item.name), item.name, item.category, item.quantity ?? null, bought ? 1 : 0, bought ? app.nowIso() : null);
}

/** Things bought before and not on the list now, most often bought first. */
export function buyAgain(db, listId, householdId, limit = 12) {
  const onList = new Set(db.prepare('SELECT name FROM list_items WHERE list_id = ? AND done_at IS NULL').all(listId).map((r) => nameKey(r.name)));
  return db.prepare('SELECT * FROM item_memory WHERE household_id = ? AND times_bought > 0 ORDER BY times_bought DESC, last_bought_at DESC LIMIT 60')
    .all(householdId)
    .filter((m) => !onList.has(m.name_key))
    .slice(0, limit)
    .map((m) => ({ name: m.name, quantity: m.quantity, category: m.category }));
}

export const DEFAULT_LISTS = [['Shopping', 'shopping'], ['To-do', 'todo']];
