// Every lasting bonus a character has, read from the game data and the save.
//
// The game gives all its bonuses one shape: a stat (`WoodcuttingAction.DoublingChance`),
// a value, and a local context saying which skill and, optionally, which
// recipe, category or item it applies to. Gear and potions in each skill's
// toolbelt, Mastery Guild rank rewards, Astrology nodes, shop upgrades, pets,
// Thieving distractions and heist bonuses, and Hunting journal levels all use
// it, so one reader covers them and keeps working when an update adds new items
// or changes numbers. Nothing here is tied to a save version.

import type { GameObject } from './game-data.ts';
import { describeBonus } from './modifiers.ts';
import { evaluateRequirements, shortId, type ProgressContext } from './requirements.ts';

export type BonusSourceKind = 'gear' | 'potion' | 'guild' | 'astrology' | 'shop' | 'thieving' | 'journal' | 'pet';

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

  // Thieving distractions bought for an area apply to its targets; heist bonuses to their heist.
  for (const location of data.Objects.ThievingLocation ?? []) {
    for (const ref of Array.isArray(location.AvailableDistractions) ? location.AvailableDistractions : []) {
      const distraction = typeof ref === 'string' ? context.object('ThievingDistraction', ref) : undefined;
      if (!distraction || evaluateRequirements(distraction.Requirements, context).status !== 'met') continue;
      const source: BonusSource = { kind: 'thieving', id: distraction.Id, name: `${nameOf(distraction, distraction.Id)} (${nameOf(location, location.Id)})` };
      out.push(...placed(readBonusBlock({ Component: distraction.Bonuses }, source, context), { Category: location.Id }));
    }
  }
  for (const recipe of data.Objects.ThievingRecipe ?? []) {
    for (const ref of Array.isArray(recipe.HeistBonuses) ? recipe.HeistBonuses : []) {
      const heist = typeof ref === 'string' ? context.object('ThievingHeistBonus', ref) : undefined;
      if (!heist || evaluateRequirements(heist.Requirements, context).status !== 'met') continue;
      const source: BonusSource = { kind: 'thieving', id: heist.Id, name: nameOf(heist, heist.Id) };
      out.push(...placed(readBonusBlock({ Component: heist.Bonuses }, source, context), { Recipe: recipe.Id }));
    }
  }

  // Each animal's journal level unlocks bonuses for hunting that animal.
  const journalBonuses = (data.Objects.HuntingJournalBonus ?? []).filter((bonus) => typeof bonus.UnlockLevel === 'number');
  for (const [animal, journal] of Object.entries(save.huntingJournal?.animals ?? {})) {
    const level = journalLevel(journal.xp);
    const object = context.object('HuntingAnimal', animal);
    if (!object || level < 2) continue;
    const source: BonusSource = { kind: 'journal', id: object.Id, name: `${nameOf(object, object.Id)} journal level ${level}` };
    // Many levels repeat a bonus (-0.1s tracking interval…): add them up into one line per stat.
    const merged = new Map<string, RawBonus>();
    for (const bonus of journalBonuses) {
      if ((bonus.UnlockLevel as number) > level || !Array.isArray(bonus.JournalModifierTemplate)) continue;
      for (const raw of bonus.JournalModifierTemplate as RawBonus[]) {
        const key = JSON.stringify([raw.Stat, raw.StatGroup, raw.LocalContext, raw.FromContext, raw.Condition]);
        const seen = merged.get(key);
        merged.set(key, seen ? { ...seen, Value: (seen.Value ?? 0) + (raw.Value ?? 0) } : raw);
      }
    }
    out.push(...placed(readBonusBlock({ Component: [...merged.values()] }, source, context), { Animal: object.Id }));
  }

  for (const [id, unlocked] of Object.entries(save.pets ?? {})) {
    if (!unlocked) continue;
    const pet = context.object('Pet', id);
    if (pet) out.push(...readBonusBlock(pet.Bonuses, { kind: 'pet', id: pet.Id, name: nameOf(pet, pet.Id) }, context));
  }
  return out;
}

/** Hunting journal levels run to 25; the XP for a level follows the game's curve (from the Melvor Idle 2 wiki's Hunting mechanics). */
export const journalLevelCap = 25;
export function journalXpAtLevel(level: number): number {
  if (level <= 1) return 0;
  const base = 2 ** (1 / 7);
  return Math.floor((level * level - level + 100 * (2 ** (level / 3.5) - base) / (base - 1)) / 12);
}
export function journalLevel(xp: number): number {
  let level = 1;
  while (level < journalLevelCap && journalXpAtLevel(level + 1) <= xp) level += 1;
  return level;
}

/** Gives a template's placeholder context (an area, a heist, an animal) its real target. */
function placed(bonuses: ActiveBonus[], scope: Record<string, string>): ActiveBonus[] {
  return bonuses.map((bonus) => {
    const next = { ...bonus.scope };
    for (const [key, value] of Object.entries(scope)) {
      if (!next[key] || next[key] === 'Placeholder') next[key] = value;
    }
    return { ...bonus, scope: next };
  });
}

/** What one action is, for deciding which bonuses reach it. */
export interface ActionScope {
  entity: string;
  recipe?: string;
  category?: string;
  subcategory?: string;
  location?: string;
  /** Other context the game narrows bonuses by, e.g. `{ Animal: 'WildChicken', Tool: 'TrackingStick' }`. */
  keys?: Record<string, string>;
}

const SCOPE_FIELDS: Record<string, 'recipe' | 'category' | 'subcategory' | 'location'> = {
  Recipe: 'recipe', Category: 'category', Subcategory: 'subcategory', Location: 'location',
};

/** Keys that narrow a bonus to part of an action (one technique's obstacles); totals keep them apart as `Stat@value`. */
const PART_KEYS = new Set(['Technique']);

/** Bonuses for one skill, plus the global XP and interval bonuses that reach every skill. */
export function bonusesFor(bonuses: ActiveBonus[], entity: string): ActiveBonus[] {
  return bonuses.filter((bonus) => bonus.entity === entity || (bonus.entity === null && GLOBAL_STATS.has(bonus.stat)));
}

/**
 * Whether a bonus applies to every attempt at an action. Bonuses narrowed to a
 * particular drop, tool, event or effect only change part of the result, so they
 * are listed but not counted towards the action's rates.
 */
export function reachesAction(bonus: ActiveBonus, scope: ActionScope, ignore?: ReadonlySet<string>): boolean {
  if (bonus.conditional) return false;
  if (bonus.entity !== null && bonus.entity !== scope.entity) return false;
  if (bonus.entity === null && !GLOBAL_STATS.has(bonus.stat)) return false;
  for (const [key, value] of Object.entries(bonus.scope)) {
    if (ignore?.has(key)) continue;
    const field = SCOPE_FIELDS[key];
    const wanted = field ? scope[field] : scope.keys?.[key];
    if (!wanted || shortId(wanted) !== value) return false;
  }
  return true;
}

const GLOBAL_STATS = new Set(['Global.GlobalPercentXpGained', 'Global.GlobalPercentActionInterval']);

/** Whether a bonus changes an action's rate, counting bonuses for one part of it (a technique's obstacles). */
export function affectsAction(bonus: ActiveBonus, scope: ActionScope): boolean {
  return reachesAction(bonus, scope) || (Object.keys(bonus.scope).some((key) => PART_KEYS.has(key)) && reachesAction(bonus, scope, PART_KEYS));
}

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
  const skill = shortId(scope.entity);
  for (const bonus of bonuses) {
    let name = bonus.stat.slice(bonus.stat.indexOf('.') + 1);
    if (!reachesAction(bonus, scope)) {
      // A bonus for one part of the action (a technique's obstacles) is kept apart for the rate model.
      const part = Object.keys(bonus.scope).find((key) => PART_KEYS.has(key));
      if (!part || !reachesAction(bonus, scope, PART_KEYS)) continue;
      name = `${name}@${bonus.scope[part]}`;
    }
    const type = bonus.stat.slice(0, bonus.stat.indexOf('.'));
    // Most skills' action stats are `<Skill>Action.*`; Agility's are `Agility.*`.
    const actionStat = type.endsWith('Action') || type === skill;
    if (bonus.stat === 'Experience.PercentXPGained' || bonus.stat === 'Global.GlobalPercentXpGained') totals.xpPercent += bonus.value;
    else if (bonus.stat === 'Global.GlobalPercentActionInterval') totals.intervalPercent += bonus.value;
    else if (actionStat && COUNTED[name]) totals[COUNTED[name]] += bonus.value;
    else if (actionStat) totals.other[name] = (totals.other[name] ?? 0) + bonus.value;
  }
  return totals;
}

/** Bonus sources in the order the page lists them. */
export const SOURCE_ORDER: BonusSourceKind[] = ['gear', 'potion', 'guild', 'astrology', 'shop', 'thieving', 'journal', 'pet'];
export const SOURCE_LABELS: Record<BonusSourceKind, string> = {
  gear: 'Toolbelt gear', potion: 'Potion', guild: 'Mastery Guild ranks', astrology: 'Astrology', shop: 'Shop upgrades',
  thieving: 'Distractions and heists', journal: 'Hunting journal', pet: 'Pets',
};
