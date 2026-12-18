// How long it would take to get one of an item from where the player stands: buy it, make it from what is in
// the bank, farm it from an enemy, dungeon or chest at the rate the player's own loadouts kill things, or gather
// and steal it at the rate the skill models give with the player's tools and bonuses.

import type { GameDataPackage } from '../gamedata/game-data.ts';
import { itemIndex, rankedSources, sourceKey, type ItemIndex, type RankedSource } from '../gamedata/item-sources.ts';
import type { ProgressContext } from '../gamedata/requirements.ts';
import { short } from './data.ts';

export interface Acquisition {
  item: string;
  /** Hours to get one, or null when it cannot be worked out (quest rewards, locked or unpriced sources). */
  hours: number | null;
  /** How to get it, in a few words. */
  how: string;
  status: 'owned' | 'now' | 'farm' | 'locked' | 'unknown';
  source: { kind: string; type: string; id: string; name: string } | null;
  /** Why there is no time, in a few words, when the source is open but cannot be timed. */
  blocker?: string;
}

/** Kills or runs per hour for an enemy or dungeon, with the player's best saved loadout; 0 when it cannot be done. */
export type RateFinder = (kind: 'enemy' | 'dungeon', id: string) => number;

/**
 * A skill action's actions per hour and main product per hour with the player's bonuses, and which item the main
 * product is; null when the skill models do not cover it. `skill` tells apart skills that share a recipe type.
 */
export type ActionRateFinder = (type: string, id: string, skill: string | null) => { actions: number; products: number; product: string | null } | null;

/** One source of an item, with how long some number of them take from it. `key` matches `sourceKey` of the source. */
export type SourceTiming = Acquisition & { key: string };

/** Actions per hour assumed when the skill models do not cover an action: one every three seconds. */
const ACTIONS_PER_HOUR = 1200;
const MAX_DEPTH = 2;

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function averageQuantity(text: string): number {
  const numbers = text.split(/[–-]/).map((part) => Number(part.replace(/[^0-9.]/g, ''))).filter((value) => Number.isFinite(value) && value > 0);
  if (numbers.length === 0) return 1;
  return numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
}

function formatChance(chance: number): string {
  if (chance >= 0.995) return 'always';
  if (chance >= 0.1) return `${Math.round(chance * 100)}%`;
  return `1 in ${Math.round(1 / chance).toLocaleString('en-US')}`;
}

const gp = (value: number) => `${Math.round(value).toLocaleString('en-US')} GP`;

export class Acquirer {
  private readonly index: ItemIndex;
  private readonly memo = new Map<string, Acquisition>();

  constructor(
    data: GameDataPackage,
    private readonly context: ProgressContext,
    private readonly owned: Record<string, number>,
    private readonly gold: number,
    private readonly rate: RateFinder,
    private readonly actions: ActionRateFinder = () => null,
  ) {
    this.index = itemIndex(data);
  }

  name(item: string): string {
    return this.index.itemName(item);
  }

  /** Whether anything in the game gives this item at all. */
  obtainable(item: string): boolean {
    return this.index.sources(item).length > 0;
  }

  /**
   * Every source of an item in the order `rankedSources` gives, each with how long `count` more take from it: the
   * bank's materials, chests and gold go as far as they go, and the rest is farmed. Sources that cannot be timed
   * (quests, locked ones) say why in `how`.
   */
  sources(item: string, count = 1): SourceTiming[] {
    const id = short(item);
    const want = Math.max(1, Math.round(count));
    return rankedSources(this.index, id, this.context).map((source) => ({
      ...(this.option(id, source, 0, want) ?? { item: id, hours: null, how: describe(source), status: 'unknown' as const, source: ref(source), blocker: this.untimed(source) }),
      key: sourceKey(source),
    }));
  }

  /** Why an open source has no time, when `option` could not give one. */
  private untimed(source: RankedSource): string {
    if (source.kind !== 'chest') return 'Cannot be timed';
    return this.get(source.id, 1, true).status === 'locked' ? 'The chest is not open to you yet' : 'The chest cannot be timed';
  }

  /** How to get one; with `more`, one more than the bank already holds. */
  get(item: string, depth = 0, more = false): Acquisition {
    const id = short(item);
    const key = `${id}@${depth}${more ? '+' : ''}`;
    const cached = this.memo.get(key);
    if (cached) return cached;
    // Guard against loops (an item made from itself through an upgrade chain).
    this.memo.set(key, { item: id, hours: null, how: 'Not found', status: 'unknown', source: null });
    const result = this.compute(id, depth, more);
    this.memo.set(key, result);
    return result;
  }

  private compute(item: string, depth: number, more: boolean): Acquisition {
    if (!more && (this.owned[item] ?? 0) > 0) return { item, hours: 0, how: 'In your bank', status: 'owned', source: null };
    const sources = rankedSources(this.index, item, this.context);
    if (sources.length === 0) return { item, hours: null, how: 'No known source', status: 'unknown', source: null };
    let best: Acquisition | null = null;
    let locked: Acquisition | null = null;
    for (const source of sources) {
      const option = this.option(item, source, depth);
      if (!option) continue;
      if (option.status === 'locked') { locked ??= option; continue; }
      if (!best || (option.hours !== null && (best.hours === null || option.hours < best.hours))) best = option;
    }
    return best ?? locked ?? { item, hours: null, how: describe(sources[0]), status: 'unknown', source: ref(sources[0]) };
  }

  private option(item: string, source: RankedSource, depth: number, count = 1): Acquisition | null {
    const base = { item, source: ref(source) };
    if (source.access.status === 'unmet') {
      const reason = source.access.groups.find((group) => group.status === 'unmet')?.options[0]?.label;
      return { ...base, hours: null, how: `${describe(source)} (needs ${reason ?? 'more progress'})`, status: 'locked' };
    }
    const quantity = averageQuantity(source.quantity);
    const chance = source.chance ?? 1;
    switch (source.kind) {
      case 'combat': {
        const perHour = this.rate('enemy', source.id);
        if (perHour <= 0) return { ...base, hours: null, how: `Drops from ${source.name} (${formatChance(chance)}), but your loadouts cannot beat it`, status: 'unknown', blocker: 'Your loadouts cannot beat it' };
        return { ...base, hours: count / (chance * quantity * perHour), how: `Drops from ${source.name} (${formatChance(chance)})`, status: 'farm' };
      }
      case 'dungeon': {
        const perHour = this.rate('dungeon', source.id);
        if (perHour <= 0) return { ...base, hours: null, how: `Reward from ${source.name} (${formatChance(chance)}), but your loadouts cannot clear it`, status: 'unknown', blocker: 'Your loadouts cannot clear it' };
        return { ...base, hours: count / (chance * quantity * perHour), how: `Reward from ${source.name} (${formatChance(chance)})`, status: 'farm' };
      }
      case 'chest': {
        // The chests in the bank give their share first; the rest come from new chests.
        const short_ = count - (this.owned[source.id] ?? 0) * chance * quantity;
        if (short_ <= 0) return { ...base, hours: 0, how: `Open the ${source.name} you have (${formatChance(chance)})`, status: 'now' };
        if (depth >= MAX_DEPTH) return null;
        const chest = this.get(source.id, depth + 1, true);
        if (chest.hours === null) return null;
        return { ...base, hours: chest.hours * short_ / (chance * quantity), how: `Inside ${source.name} (${formatChance(chance)}): ${lower(chest.how)}`, status: 'farm' };
      }
      case 'shop': {
        const purchase = this.context.object('ShopPurchase', source.id);
        const costs = record(purchase?.Costs);
        const buys = Math.ceil(count / quantity);
        const price = buys * list(costs.Currencies).map(record).filter((entry) => short(entry.Currency) === 'GoldPieces')
          .reduce((sum, entry) => sum + (typeof entry.Quantity === 'number' ? entry.Quantity : 0), 0);
        const missing = this.missingItems(costs, buys);
        if (missing.length === 0 && this.gold >= price) return { ...base, hours: 0, how: price > 0 ? `Buy it for ${gp(price)}` : 'Buy it in the shop', status: 'now' };
        if (this.gold < price) return { ...base, hours: null, how: `Buy it for ${gp(price)} (you have ${gp(this.gold)})`, status: 'unknown', blocker: 'Not enough GP' };
        const hours = this.hoursFor(missing, depth);
        return { ...base, hours, how: `Buy it once you have ${missingText(this, missing)}`, status: hours === null ? 'unknown' : 'farm' };
      }
      case 'make':
      case 'upgrade': {
        const recipe = this.context.object(source.type, source.id);
        const inputs = record(recipe?.Ingredients ?? recipe?.Costs);
        const missing = this.missingItems(inputs, count / quantity);
        const verb = source.kind === 'upgrade' ? 'Upgrade' : source.skill ? `Make it with ${source.skill}` : 'Make it';
        const craft = count * this.craftHours(item, source, quantity);
        if (missing.length === 0) return { ...base, hours: craft, how: `${verb}: you have the materials`, status: 'now' };
        const hours = this.hoursFor(missing, depth);
        return { ...base, hours: hours === null ? null : hours + craft, how: `${verb}: needs ${missingText(this, missing)}`, status: hours === null ? 'unknown' : 'farm' };
      }
      case 'gather':
      case 'thieving': {
        const how = `${describe(source)}${source.chance && source.chance < 1 ? ` (${formatChance(source.chance)})` : ''}`;
        const rate = this.actions(source.type, source.id, source.skill);
        // The main product's rate already counts doubling and extra quantity; anything else comes per action.
        const main = rate !== null && rate.product === item && chance >= 1;
        const perHour = main ? rate.products : (rate?.actions ?? ACTIONS_PER_HOUR) * chance * quantity;
        if (!(perHour > 0)) return { ...base, hours: null, how, status: 'unknown', blocker: 'No rate for this action' };
        // Some actions cost items to start, such as an Arena's entry tickets: their share is added.
        const entry = record(this.context.object(source.type, source.id)?.EntryCost);
        const missing = this.missingItems(entry, count / (chance * quantity));
        if (missing.length === 0) return { ...base, hours: count / perHour, how, status: 'farm' };
        const entryHours = this.hoursFor(missing, depth);
        return { ...base, hours: entryHours === null ? null : count / perHour + entryHours, how: `${how}, which needs ${missingText(this, missing)}`, status: entryHours === null ? 'unknown' : 'farm' };
      }
      case 'quest':
        return { ...base, hours: null, how: `Quest reward: ${source.name}`, status: 'unknown', blocker: 'Quest reward' };
      default:
        return null;
    }
  }

  /** Hours the action itself takes to make one, when the skill models cover it; 0 when they do not (upgrades, unmodelled recipes). */
  private craftHours(item: string, source: RankedSource, quantity: number): number {
    if (source.kind !== 'make') return 0;
    const rate = this.actions(source.type, source.id, source.skill);
    if (!rate) return 0;
    if (rate.product === item && rate.products > 0) return 1 / rate.products;
    return rate.actions > 0 ? 1 / (rate.actions * quantity) : 0;
  }

  /** Items a cost list needs beyond what the bank holds. */
  private missingItems(costs: Record<string, unknown>, scale: number): { item: string; quantity: number }[] {
    return list(costs.Items).map(record).flatMap((entry) => {
      const item = short(entry.Item);
      const need = Math.ceil((typeof entry.Quantity === 'number' ? entry.Quantity : 1) * scale);
      const short_ = need - (this.owned[item] ?? 0);
      return item && short_ > 0 ? [{ item, quantity: short_ }] : [];
    });
  }

  private hoursFor(missing: { item: string; quantity: number }[], depth: number): number | null {
    if (depth >= MAX_DEPTH) return null;
    let hours = 0;
    for (const { item, quantity } of missing) {
      // The bank's own copies are already counted in the shortfall, so each one still needed is a new one.
      const part = this.get(item, depth + 1, true);
      if (part.hours === null) return null;
      hours += part.hours * quantity;
    }
    return hours;
  }
}

function ref(source: RankedSource) {
  return { kind: source.kind, type: source.type, id: source.id, name: source.name };
}

function describe(source: RankedSource): string {
  switch (source.kind) {
    case 'combat': return `Drops from ${source.name}`;
    case 'dungeon': return `Reward from ${source.name}`;
    case 'chest': return `Inside ${source.name}`;
    case 'shop': return 'Shop';
    case 'make': return source.skill ? `Make it with ${source.skill}` : 'Make it';
    case 'upgrade': return 'Upgrade';
    case 'thieving': return `Steal from ${source.name}`;
    case 'gather': return source.skill ? `${source.skill}: ${source.name}` : source.name;
    case 'quest': return `Quest reward: ${source.name}`;
    default: return source.name;
  }
}

function missingText(acquirer: Acquirer, missing: { item: string; quantity: number }[]): string {
  return missing.slice(0, 3).map(({ item, quantity }) => `${quantity.toLocaleString('en-US')}× ${acquirer.name(item)}`).join(', ')
    + (missing.length > 3 ? ` and ${missing.length - 3} more` : '');
}

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
