// Every lasting bonus a character has, read from the game data and the save.
//
// The game gives all its bonuses one shape: a stat (`WoodcuttingAction.DoublingChance`),
// a value, and a local context saying which skill and, optionally, which
// recipe, category or item it applies to. Gear and potions in each skill's
// toolbelt, Mastery Guild rank rewards, Astrology nodes, shop upgrades and pets
// all use it, so one reader covers them and keeps working when an update adds
// new items or changes numbers. Nothing here is tied to a save version.

import type { GameObject } from './game-data.ts';
import { describeBonus } from './modifiers.ts';
import { evaluateRequirements, shortId, type ProgressContext } from './requirements.ts';

export type BonusSourceKind = 'gear' | 'potion' | 'guild' | 'astrology' | 'shop' | 'pet';

export interface BonusSource {
  kind: BonusSourceKind;
  /** Short id of the item, guild bonus, node, purchase or pet. */
  id: string;
  name: string;
  /** Toolbelt slot, for gear and potions. */
  slot?: string;
}

export interface ActiveBonus {
  /** Stats type and stat, e.g. `WoodcuttingAction.DoublingChance`; global bonuses are `Global.<group>`. */
  stat: string;
  value: number;
  /** The skill it applies to (`MelvorBase:Woodcutting`), or null for a global bonus. */
  entity: string | null;
  /** Narrower scope from the bonus's local context, by key (`Recipe`, `Category`, `Item`…) and short id. */
  scope: Record<string, string>;
  /** True when the bonus only applies under a condition (in a Slayer area, with a prayer active…). */
  conditional: boolean;
  text: string;
  source: BonusSource;
}

interface RawBonus {
  Stat?: { StatsType?: string; Name?: string } | string;
  StatGroup?: string;
  Value?: number;
  LocalContext?: Record<string, unknown> | null;
  FromContext?: Record<string, unknown> | null;
  Condition?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const nameOf = (object: GameObject | undefined, fallback: string) => (typeof object?.DisplayName === 'string' ? object.DisplayName : fallback);

/** Reads a `{ Global: [], Component: [] }` block into bonuses from one source. */
export function readBonusBlock(block: unknown, source: BonusSource, context: ProgressContext): ActiveBonus[] {
  if (!isRecord(block)) return [];
  const out: ActiveBonus[] = [];
  for (const raw of (Array.isArray(block.Global) ? block.Global : []) as RawBonus[]) {
    const group = typeof raw.StatGroup === 'string' ? raw.StatGroup : typeof raw.Stat === 'string' ? raw.Stat : '';
    if (!group || typeof raw.Value !== 'number') continue;
    out.push({
      stat: `Global.${shortId(group)}`, value: raw.Value, entity: null, scope: {}, conditional: !!raw.Condition,
      text: describeBonus(raw, context, 'global'), source,
    });
  }
  for (const raw of (Array.isArray(block.Component) ? block.Component : []) as RawBonus[]) {
    const stat = isRecord(raw.Stat) ? raw.Stat : null;
    if (!stat?.StatsType || !stat.Name || typeof raw.Value !== 'number') continue;
    const local = isRecord(raw.LocalContext) ? raw.LocalContext : {};
    const component = isRecord(local.Component) ? local.Component : {};
    const scope: Record<string, string> = {};
    for (const [key, value] of Object.entries(local)) {
      if (key !== 'Component' && typeof value === 'string' && value) scope[key] = shortId(value);
    }
    out.push({
      stat: `${shortId(stat.StatsType)}.${stat.Name}`,
      value: raw.Value,
      entity: typeof component.Entity === 'string' ? component.Entity : null,
      scope,
      conditional: !!raw.Condition || !!raw.FromContext,
      text: describeBonus(raw, context),
      source,
    });
  }
  return out;
}

/** The toolbelt bonuses an item gives when equipped, or null when it does not go in a toolbelt. */
export function toolbeltItem(context: ProgressContext, item: string): { slotType: string; requirements: unknown[]; bonuses: unknown; consumable: boolean } | null {
  const object = context.object('Item', item);
  const capabilities = isRecord(object?.Capabilities) ? object.Capabilities : null;
  const toolbelt = capabilities && isRecord(capabilities['MelvorBase:Toolbelt']) ? capabilities['MelvorBase:Toolbelt'] : null;
  if (!toolbelt || typeof toolbelt.FitsInSlot !== 'string') return null;
  return {
    slotType: shortId(toolbelt.FitsInSlot),
    requirements: Array.isArray(toolbelt.Requirements) ? toolbelt.Requirements : [],
    bonuses: toolbelt.Bonuses,
    consumable: Array.isArray(toolbelt.ConsumesOn) && toolbelt.ConsumesOn.length > 0,
  };
}

/** Whether a toolbelt slot type holds potions (the game's own slot category). */
export function isPotionSlot(context: ProgressContext, slotType: string): boolean {
  const type = context.object('ToolbeltSlotType', slotType);
  return shortId(String(type?.Category ?? '')) === 'Potion';
}

/** The bonuses one item would give in a toolbelt slot. */
export function itemBonuses(context: ProgressContext, item: string, slot: string): ActiveBonus[] {
  const info = toolbeltItem(context, item);
  if (!info) return [];
  const source: BonusSource = {
    kind: isPotionSlot(context, info.slotType) ? 'potion' : 'gear', id: shortId(item), name: context.name('Item', item), slot: shortId(slot),
  };
  return readBonusBlock(info.bonuses, source, context);
}

/** Every bonus the save shows the character has. Combat gear is left to the combat simulator. */
export function collectBonuses(context: ProgressContext): ActiveBonus[] {
  const { save, data } = context;
  const out: ActiveBonus[] = [];

  for (const slots of Object.values(save.toolbelts ?? {})) {
    for (const [slot, { item }] of Object.entries(slots)) out.push(...itemBonuses(context, item, slot));
  }

  for (const bonus of data.Objects.MasteryGuildBonus ?? []) {
    const rewards = isRecord(bonus.Rewards) ? bonus.Rewards.Bonuses : null;
    if (!rewards || evaluateRequirements(bonus.Requirements, context).status !== 'met') continue;
    out.push(...readBonusBlock(rewards, { kind: 'guild', id: bonus.Id, name: nameOf(bonus, bonus.Id) }, context));
  }

  for (const [constellation, progress] of Object.entries(save.astrologyConstellations ?? {})) {
    for (const node of [...progress.minorNodes, ...progress.majorNodes]) {
      const object = context.object('AstrologyNode', node);
      if (!object) continue;
      const name = `${constellation} ${nameOf(object, shortId(node))}`;
      out.push(...readBonusBlock(object.Bonuses, { kind: 'astrology', id: object.Id, name }, context));
    }
  }

  for (const [id, count] of Object.entries(save.shopPurchases ?? {})) {
    if (count <= 0) continue;
    const purchase = context.object('ShopPurchase', id);
    const provides = isRecord(purchase?.Provides) ? purchase.Provides.Bonuses : null;
    if (purchase && provides) out.push(...readBonusBlock(provides, { kind: 'shop', id: purchase.Id, name: nameOf(purchase, purchase.Id) }, context));
  }

  for (const [id, unlocked] of Object.entries(save.pets ?? {})) {
    if (!unlocked) continue;
    const pet = context.object('Pet', id);
    if (pet) out.push(...readBonusBlock(pet.Bonuses, { kind: 'pet', id: pet.Id, name: nameOf(pet, pet.Id) }, context));
  }
  return out;
}

/** What one action is, for deciding which bonuses reach it. */
export interface ActionScope {
  entity: string;
  recipe?: string;
  category?: string;
  subcategory?: string;
  location?: string;
}

const SCOPE_FIELDS: Record<string, keyof ActionScope> = {
  Recipe: 'recipe', Category: 'category', Subcategory: 'subcategory', Location: 'location',
};

/** Bonuses for one skill, plus the global XP and interval bonuses that reach every skill. */
export function bonusesFor(bonuses: ActiveBonus[], entity: string): ActiveBonus[] {
  return bonuses.filter((bonus) => bonus.entity === entity || (bonus.entity === null && GLOBAL_STATS.has(bonus.stat)));
}

/**
 * Whether a bonus applies to every attempt at an action. Bonuses narrowed to a
 * particular drop, tool, event or effect only change part of the result, so they
 * are listed but not counted towards the action's rates.
 */
export function reachesAction(bonus: ActiveBonus, scope: ActionScope): boolean {
  if (bonus.conditional) return false;
  if (bonus.entity !== null && bonus.entity !== scope.entity) return false;
  if (bonus.entity === null && !GLOBAL_STATS.has(bonus.stat)) return false;
  for (const [key, value] of Object.entries(bonus.scope)) {
    const field = SCOPE_FIELDS[key];
    const wanted = field ? scope[field] : undefined;
    if (!wanted || shortId(wanted) !== value) return false;
  }
  return true;
}

const GLOBAL_STATS = new Set(['Global.GlobalPercentXpGained', 'Global.GlobalPercentActionInterval']);

/** Totals of the stats that change an action's speed, XP and output. Chances and percents are fractions. */
export interface ActionTotals {
  xpPercent: number;
  intervalPercent: number;
  flatIntervalMs: number;
  doubling: number;
  preservation: number;
  flatProduct: number;
  percentProduct: number;
  skipStep: number;
  /** Every other whole-action stat by name, e.g. `DoubleDamageChance`, `FlatStealth`. */
  other: Record<string, number>;
}

const COUNTED: Record<string, keyof Omit<ActionTotals, 'other'>> = {
  PercentInterval: 'intervalPercent',
  FlatInterval: 'flatIntervalMs',
  DoublingChance: 'doubling',
  PreservationChance: 'preservation',
  FlatProductQuantity: 'flatProduct',
  PercentProductQuantity: 'percentProduct',
  SkipStepChance: 'skipStep',
};

export function emptyTotals(): ActionTotals {
  return { xpPercent: 0, intervalPercent: 0, flatIntervalMs: 0, doubling: 0, preservation: 0, flatProduct: 0, percentProduct: 0, skipStep: 0, other: {} };
}

/** Adds up the bonuses that reach an action. */
export function actionTotals(bonuses: ActiveBonus[], scope: ActionScope): ActionTotals {
  const totals = emptyTotals();
  for (const bonus of bonuses) {
    if (!reachesAction(bonus, scope)) continue;
    const [type, name] = bonus.stat.split('.');
    if (bonus.stat === 'Experience.PercentXPGained' || bonus.stat === 'Global.GlobalPercentXpGained') totals.xpPercent += bonus.value;
    else if (bonus.stat === 'Global.GlobalPercentActionInterval') totals.intervalPercent += bonus.value;
    else if (type.endsWith('Action') && COUNTED[name]) totals[COUNTED[name]] += bonus.value;
    else if (type.endsWith('Action') || type === shortId(scope.entity)) totals.other[name] = (totals.other[name] ?? 0) + bonus.value;
  }
  return totals;
}

/** Bonus sources in the order the page lists them. */
export const SOURCE_ORDER: BonusSourceKind[] = ['gear', 'potion', 'guild', 'astrology', 'shop', 'pet'];
export const SOURCE_LABELS: Record<BonusSourceKind, string> = {
  gear: 'Toolbelt gear', potion: 'Potion', guild: 'Mastery Guild ranks', astrology: 'Astrology', shop: 'Shop upgrades', pet: 'Pets',
};
