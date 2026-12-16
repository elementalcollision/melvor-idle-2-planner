// Expected drops: enemy drop tables, dungeon rewards and what a chest is worth when opened.

import type { CombatData, DropTable } from './data.ts';
import type { Totals } from './fighter.ts';

export interface Drops {
  items: Map<string, number>;
  currencies: Map<string, number>;
}

export const emptyDrops = (): Drops => ({ items: new Map(), currencies: new Map() });

export function addDrops(into: Drops, from: Drops, times = 1) {
  for (const [item, quantity] of from.items) into.items.set(item, (into.items.get(item) ?? 0) + quantity * times);
  for (const [currency, quantity] of from.currencies) into.currencies.set(currency, (into.currencies.get(currency) ?? 0) + quantity * times);
}

/** Average drops from one roll of a table, with the chance to double items or currency. */
export function expectedDrops(table: DropTable, misc: Totals | null): Drops {
  const itemDoubling = Math.min(1, Math.max(0, misc?.any('CombatLoot', 'ItemDoublingChance') ?? 0));
  const currencyDoubling = Math.min(1, Math.max(0, misc?.any('CombatLoot', 'CurrencyDoublingChance') ?? 0));
  const drops = emptyDrops();
  const add = (item: string, quantity: number) => drops.items.set(item, (drops.items.get(item) ?? 0) + quantity * (1 + itemDoubling));
  for (const entry of table.fixed) add(entry.item, (entry.min + entry.max) / 2);
  for (const group of table.tables) {
    const total = group.entries.reduce((sum, entry) => sum + entry.weight, 0);
    if (total <= 0) continue;
    for (const entry of group.entries) add(entry.item, group.chance * (entry.weight / total) * (entry.min + entry.max) / 2);
  }
  for (const entry of table.currencies) {
    drops.currencies.set(entry.currency, (drops.currencies.get(entry.currency) ?? 0) + (entry.min + entry.max) / 2 * (1 + currencyDoubling));
  }
  return drops;
}

/** Gold an item sells for; a chest is worth the average of what it holds. */
export function itemValue(data: CombatData, item: string, depth = 0): number {
  const chest = data.chests.get(item);
  if (chest && depth < 2) {
    let value = 0;
    const contents = expectedDrops(chest, null);
    for (const [content, quantity] of contents.items) value += quantity * itemValue(data, content, depth + 1);
    return Math.max(value, data.sellPrices.get(item) ?? 0);
  }
  return data.sellPrices.get(item) ?? 0;
}

export function dropsValue(data: CombatData, drops: Drops): number {
  let value = drops.currencies.get('GoldPieces') ?? 0;
  for (const [item, quantity] of drops.items) value += quantity * itemValue(data, item);
  return value;
}
