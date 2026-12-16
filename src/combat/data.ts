// Combat records from the game's own data package, in the shapes the fight engine uses.
//
// Everything here is read from MelvorBase.json as the player's installed game ships it: gear stats, enemies,
// attacks, effects, prayers, spells, areas and dungeons. Nothing is hand-copied, so a game update that changes a
// number changes the planner's answer the day the new data is imported.

import type { GameDataPackage, GameObject } from '../gamedata/game-data.ts';

export const short = (value: unknown): string => (typeof value === 'string' ? value.slice(value.lastIndexOf(':') + 1) : '');
const num = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});

export function displayName(object: { DisplayName?: unknown; Id: string } | Record<string, unknown> | undefined): string {
  const name = record(object).DisplayName;
  if (typeof name === 'string') return name;
  const singular = record(name).Singular;
  if (typeof singular === 'string') return singular;
  return short(record(object).Id).replace(/([a-z])([A-Z0-9])/g, '$1 $2');
}

// ---------------------------------------------------------------------------------------------------------------
// Bonuses ("modifiers")

/** A condition on a bonus or on using up an item. */
export interface Condition {
  type: string;
  isOr: boolean;
  data: Record<string, string | null>;
}

/** Context fields that name what a bonus is about (a skill, a combat stat, an effect…), rather than when it applies. */
export const KEY_FIELDS = ['level', 'stat', 'damageType', 'effect', 'element', 'ammoType', 'rune', 'spell', 'area', 'currency'] as const;
export type KeyField = (typeof KEY_FIELDS)[number];

export interface Bonus {
  /** Stats type without namespace: Character, Target, CombatEffect, CombatFood, CombatLoot, Prayer, Experience… */
  type: string;
  name: string;
  value: number;
  /** Which fighter the bonus belongs to: the player, the enemy, or whoever carries the effect (Placeholder). */
  on: 'Player' | 'Enemy' | 'Placeholder' | 'Other';
  /** The skill the bonus is for, for Experience bonuses. */
  entity: string;
  style: string | null;
  stance: string | null;
  keys: Partial<Record<KeyField, string>>;
  condition: Condition | null;
  /** Multiply by the level of this skill. */
  scaleByLevel: string | null;
}

export interface EffectConfig {
  turns: number | null;
  stacks: number | null;
  attacks: number | null;
  minStacks: number | null;
  maxStacks: number | null;
}

/** An effect that a bonus, an attack or an area applies to someone. */
export interface EffectApplication {
  /** The fighter whose events trigger it. */
  owner: 'Player' | 'Enemy';
  kind: string;
  effect: string;
  config: EffectConfig;
  trigger: string;
  appliesTo: 'Self' | 'Target';
  chance: number;
  condition: Condition | null;
}

export interface BonusBlock {
  bonuses: Bonus[];
  effects: EffectApplication[];
}

const EMPTY_BLOCK: BonusBlock = { bonuses: [], effects: [] };

function parseCondition(value: unknown): Condition | null {
  const raw = record(value);
  if (typeof raw.Type !== 'string') return null;
  const data: Record<string, string | null> = {};
  for (const [key, field] of Object.entries(record(raw.Data))) {
    if (key === 'Component' || key === 'IsOr') continue;
    data[key] = typeof field === 'string' ? short(field) : null;
  }
  return { type: short(raw.Type), isOr: record(raw.Data).IsOr === true, data };
}

function componentOf(context: Record<string, unknown>): Bonus['on'] {
  const component = record(context.Component).Component;
  if (component === 'Player' || component === 'Enemy' || component === 'Placeholder') return component;
  return 'Other';
}

export function parseBonus(raw: unknown): Bonus | null {
  const entry = record(raw);
  // Account-wide bonuses (auto-eat upgrades, XP from bonfires…) name a stat group instead of a stat.
  if (typeof entry.StatGroup === 'string') {
    return {
      type: 'Global', name: entry.StatGroup, value: num(entry.Value), on: 'Other', entity: '', style: null, stance: null, keys: {},
      condition: parseCondition(entry.Condition), scaleByLevel: null,
    };
  }
  const stat = record(entry.Stat);
  if (typeof stat.Name !== 'string') return null;
  const context = record(entry.LocalContext);
  const keys: Bonus['keys'] = {};
  const set = (field: KeyField, value: unknown) => { if (typeof value === 'string') keys[field] = short(value); };
  set('level', context.CombatLevel);
  set('stat', context.CombatStat);
  set('damageType', context.DamageType);
  set('effect', context.Effect);
  set('element', context.Element);
  set('ammoType', context.AmmoType);
  set('rune', context.Rune);
  set('spell', context.Spell);
  set('area', context.Area);
  set('currency', context.Currency);
  const scaling = record(entry.Scaling);
  return {
    type: short(stat.StatsType),
    name: stat.Name,
    value: num(entry.Value),
    on: componentOf(context),
    entity: short(record(context.Component).Entity),
    style: typeof context.CombatStyle === 'string' ? short(context.CombatStyle) : null,
    stance: typeof context.AttackStance === 'string' ? short(context.AttackStance) : null,
    keys,
    condition: parseCondition(entry.Condition),
    scaleByLevel: short(scaling.Type) === 'Level' ? short(record(record(scaling.Data).Experience).Entity) || null : null,
  };
}

export function parseConfig(value: unknown): EffectConfig {
  const config = record(value);
  const pick = (key: string) => (typeof config[key] === 'number' ? config[key] as number : null);
  return { turns: pick('Turns'), stacks: pick('StacksToAdd'), attacks: pick('Attacks'), minStacks: pick('MinStacks'), maxStacks: pick('MaxStacks') };
}

/** An `{Type, Data: {Effect, Configuration}}` effect reference. */
export function parseEffectRef(value: unknown): { kind: string; effect: string; config: EffectConfig } | null {
  const raw = record(value);
  const data = record(raw.Data);
  if (typeof raw.Type !== 'string' || typeof data.Effect !== 'string') return null;
  return { kind: short(raw.Type), effect: short(data.Effect), config: parseConfig(data.Configuration) };
}

function parseCombatEffect(raw: unknown): EffectApplication | null {
  const entry = record(raw);
  const modifier = record(entry.Modifier);
  const ref = parseEffectRef(modifier.Effect);
  if (!ref) return null;
  const trigger = record(modifier.Trigger);
  const subtype = record(trigger.Data).Type;
  const owner = record(entry.Character).Component === 'Enemy' ? 'Enemy' : 'Player';
  return {
    owner,
    ...ref,
    trigger: typeof subtype === 'string' ? subtype : short(trigger.Type),
    appliesTo: modifier.AppliesTo === 'Self' ? 'Self' : 'Target',
    chance: num(entry.Chance, 1),
    condition: parseCondition(entry.Condition),
  };
}

/** Reads a `{Global, Component, CombatEffect}` block, or a plain list of bonuses (an effect's Modifiers). */
export function parseBlock(value: unknown): BonusBlock {
  if (Array.isArray(value)) return { bonuses: value.map(parseBonus).filter((bonus): bonus is Bonus => bonus !== null), effects: [] };
  const raw = record(value);
  if (!raw.Component && !raw.CombatEffect && !raw.Global) return EMPTY_BLOCK;
  return {
    bonuses: [...list(raw.Global), ...list(raw.Component)].map(parseBonus).filter((bonus): bonus is Bonus => bonus !== null),
    effects: list(raw.CombatEffect).map(parseCombatEffect).filter((effect): effect is EffectApplication => effect !== null),
  };
}

export function mergeBlocks(...blocks: BonusBlock[]): BonusBlock {
  return { bonuses: blocks.flatMap((block) => block.bonuses), effects: blocks.flatMap((block) => block.effects) };
}

// ---------------------------------------------------------------------------------------------------------------
// Records

export type StatMap = Record<string, number>;

export interface Requirements {
  /** Skill → level needed. */
  levels: Record<string, number>;
  /** Requirements other than skill levels (quests, kill counts…), as the game data has them. */
  other: unknown[];
  raw: unknown[];
}

function parseRequirements(...values: unknown[]): Requirements {
  const raw = values.flatMap(list);
  const levels: Record<string, number> = {};
  const other: unknown[] = [];
  for (const requirement of raw) {
    const entry = record(requirement);
    const data = record(entry.Data);
    if (short(entry.Type) === 'Level' && typeof data.Level === 'number') {
      const skill = short(record(data.Component).Entity);
      levels[skill] = Math.max(levels[skill] ?? 0, data.Level);
    } else other.push(requirement);
  }
  return { levels, other, raw };
}

/** When an item, prayer or charge is used up, and how often. */
export interface ConsumeRule {
  event: string;
  owner: 'Player' | 'Enemy';
  chance: number;
  wasHit: boolean | null;
  conditions: Condition[];
}

function parseConsumes(value: unknown): ConsumeRule[] {
  return list(value).flatMap((raw) => {
    const entry = record(raw);
    const data = record(entry.Data);
    const owner = record(data.Component ?? data.Character).Component === 'Enemy' ? 'Enemy' : 'Player';
    return [{
      event: short(entry.Type),
      owner,
      chance: num(data.Chance, 1),
      wasHit: typeof data.WasHit === 'boolean' ? data.WasHit : null,
      conditions: list(data.Conditions).map(parseCondition).filter((condition): condition is Condition => condition !== null),
    } as ConsumeRule];
  });
}

export interface EquipItem {
  id: string;
  name: string;
  /** The slot type it fits: Helmet, Weapon, Ring… */
  slot: string;
  /** Other slots it fills, such as the off-hand for a two-handed weapon. */
  occupies: string[];
  requirements: Requirements;
  stats: StatMap;
  power: number;
  protection: number;
  block: BonusBlock;
  attacks: { attack: string; chance: number }[];
  /** The ammo type this item is, for arrows, bolts and thrown weapons. */
  ammoType: string | null;
  weapon: { type: string; elements: string[]; requiredAmmo: string | null } | null;
  consumes: ConsumeRule[];
  stackable: boolean;
  sell: number;
}

export interface ToolItem {
  id: string;
  name: string;
  slotType: string;
  requirements: Requirements;
  block: BonusBlock;
  consumes: ConsumeRule[];
  stackable: boolean;
  sell: number;
}

export interface FoodItem {
  id: string;
  name: string;
  healing: number;
  block: BonusBlock;
  sell: number;
}

export interface DamagePart {
  character: 'Attacker' | 'Target' | 'Source';
  formula: string;
  percent: number;
  fixed: number;
}

export interface AttackDef {
  id: string;
  name: string;
  hits: { count: number; interval: number; damage: DamagePart[] }[];
  avoidable: boolean;
  preHit: EffectApplication[];
  onHit: EffectApplication[];
}

export interface EffectDef {
  id: string;
  name: string;
  kind: string;
  positive: boolean;
  block: BonusBlock;
  turns: number;
  maxStacks: number;
  stacksToAdd: number;
  procInterval: number;
  procCount: number;
  damage: DamagePart | null;
  percentDealt: number;
  healing: DamagePart | null;
  removal: { kind: string; effect: string; config: EffectConfig } | null;
  attacks: number;
  minStacks: number;
}

export interface DropTable {
  fixed: { item: string; min: number; max: number }[];
  tables: { chance: number; entries: { item: string; min: number; max: number; weight: number }[] }[];
  currencies: { currency: string; min: number; max: number }[];
}

export interface EnemyDef {
  id: string;
  name: string;
  levels: Record<string, number>;
  stats: StatMap;
  power: number;
  protection: number;
  stance: string;
  element: string;
  attacks: { attack: string; chance: number }[];
  passives: string[];
  drops: DropTable;
  requirements: Requirements;
}

export interface PrayerDef {
  id: string;
  name: string;
  slotType: string;
  block: BonusBlock;
  cost: number;
  /** Paid at the start of this fighter's turns. */
  paidOn: 'Player' | 'Enemy';
  requirements: Requirements;
}

export interface SpellDef {
  id: string;
  name: string;
  book: string;
  element: string;
  stats: StatMap;
  runes: { item: string; quantity: number }[];
  requirements: Requirements;
  attack: string | null;
}

export interface ImbuementDef {
  id: string;
  name: string;
  element: string;
  runes: { item: string; quantity: number }[];
  block: BonusBlock;
  requirements: Requirements;
}

export interface StanceDef {
  id: string;
  name: string;
  style: string;
  accuracyStat: string;
  evasionStat: string;
  xp: Record<string, number>;
  block: BonusBlock;
}

export interface StyleDef {
  id: string;
  name: string;
  hpLevel: string;
  wardStat: string;
  armourStat: string;
  lifestealStat: string;
  intervalStat: string;
  accuracyLevels: { level: string; ratio: number }[];
  evasionLevels: { level: string; ratio: number }[];
  maxHit: { type: 'StrengthBonus'; bonusStat: string; levels: { level: string; ratio: number }[] }
    | { type: 'DamageBonus'; maxHitStat: string; bonusStat: string; levels: { level: string; ratio: number }[] };
  usesSpells: boolean;
  /** Level weights for a fighter's combat level in this style (the game data's CombatLevelRatios). */
  combatLevel: { level: string; ratio: number }[];
}

export interface AreaDef {
  id: string;
  name: string;
  kind: 'area' | 'dungeon';
  category: string;
  darkness: number;
  enemies: string[];
  waves: { enemies: { enemy: string; weight: number }[]; count: number }[];
  rewards: DropTable | null;
  block: BonusBlock;
  passives: string[];
  requirements: Requirements;
}

export interface SetBonusDef {
  id: string;
  name: string;
  items: string[];
  tiers: { count: number; block: BonusBlock }[];
}

export interface SlotDef {
  id: string;
  fits: string;
  requirements: Requirements;
  grid: { x: number; y: number };
}

function parseDamagePart(value: unknown): DamagePart | null {
  const entry = record(value);
  const formula = record(entry.Formula);
  if (typeof formula.Type !== 'string') return null;
  const data = record(formula.Data);
  const character = entry.Character === 'Target' ? 'Target' : entry.Character === 'Source' ? 'Source' : 'Attacker';
  return { character, formula: short(formula.Type), percent: num(data.Percent, 1), fixed: num(data.Damage) };
}

function parseStats(value: unknown): { stats: StatMap; power: number; protection: number } {
  const raw = record(value);
  const stats: StatMap = {};
  for (const entry of list(raw.Stats)) {
    const stat = short(record(entry).Stat);
    if (stat) stats[stat] = (stats[stat] ?? 0) + num(record(entry).Value);
  }
  const sum = (entries: unknown) => list(entries).reduce<number>((total, entry) => total + num(record(entry).Value), 0);
  return { stats, power: sum(raw.PowerRatings), protection: sum(raw.ProtectionRatings) };
}

function parseDrops(value: unknown): DropTable {
  const raw = record(value);
  const range = (entry: Record<string, unknown>) => ({ min: num(entry.MinQuantity, num(entry.Quantity, 1)), max: num(entry.MaxQuantity, num(entry.Quantity, 1)) });
  return {
    fixed: list(raw.FixedItems).map(record).filter((entry) => typeof entry.Item === 'string')
      .map((entry) => ({ item: short(entry.Item), ...range(entry) })),
    tables: list(raw.ItemTables).map(record).map((table) => ({
      chance: num(table.Chance, 1),
      entries: list(table.Table).map(record).filter((entry) => typeof entry.Item === 'string')
        .map((entry) => ({ item: short(entry.Item), weight: num(entry.Weight, 1), ...range(entry) })),
    })),
    currencies: list(raw.FixedCurrencies).map(record).filter((entry) => typeof entry.Currency === 'string')
      .map((entry) => ({ currency: short(entry.Currency), ...range(entry) })),
  };
}

function runeCosts(value: unknown) {
  return list(value).map(record).filter((entry) => typeof entry.Item === 'string')
    .map((entry) => ({ item: short(entry.Item), quantity: num(entry.Quantity, 1) }));
}

function levelRatios(value: unknown) {
  return list(value).map(record).map((entry) => ({ level: short(entry.Level), ratio: num(entry.Ratio, 1) }));
}

const objects = (data: GameDataPackage, type: string): GameObject[] => data.Objects[type] ?? [];

export class CombatData {
  readonly equipment = new Map<string, EquipItem>();
  readonly tools = new Map<string, ToolItem>();
  readonly foods = new Map<string, FoodItem>();
  readonly enemies = new Map<string, EnemyDef>();
  readonly attacks = new Map<string, AttackDef>();
  readonly effects = new Map<string, EffectDef>();
  readonly passives = new Map<string, BonusBlock>();
  readonly prayers = new Map<string, PrayerDef>();
  readonly prayerSlots: SlotDef[] = [];
  readonly spells = new Map<string, SpellDef>();
  readonly imbuements = new Map<string, ImbuementDef>();
  readonly stances = new Map<string, StanceDef>();
  readonly styles = new Map<string, StyleDef>();
  readonly weaponTypes = new Map<string, string[]>();
  readonly slots: SlotDef[] = [];
  readonly toolSlots: SlotDef[] = [];
  readonly areas = new Map<string, AreaDef>();
  readonly setBonuses: SetBonusDef[] = [];
  readonly triangle: { player: string; enemy: string; block: BonusBlock }[] = [];
  readonly elemental: { player: string; enemy: string; block: BonusBlock }[] = [];
  readonly statAllowsNegative = new Map<string, boolean>();
  /** Stats kept as fractions (Lifesteal, MagicDamageBonus) rather than rounded to whole numbers. */
  readonly statIsPercent = new Map<string, boolean>();
  readonly itemNames = new Map<string, string>();
  readonly sellPrices = new Map<string, number>();
  readonly chests = new Map<string, DropTable>();
  readonly slayerMasters: { id: string; name: string; areas: string[]; requirements: Requirements }[] = [];
  /** Which sets each item belongs to. */
  readonly setsByItem = new Map<string, SetBonusDef[]>();

  constructor(data: GameDataPackage) {
    for (const stat of objects(data, 'CombatStat')) {
      this.statAllowsNegative.set(stat.Id, stat.AllowNegative === true);
      this.statIsPercent.set(stat.Id, stat.IsPercent === true);
    }
    for (const item of objects(data, 'Item')) this.addItem(item);
    for (const attack of objects(data, 'Attack')) this.addAttack(attack);
    for (const type of ['DamageOverTimeEffect', 'BleedEffect', 'StunEffect', 'TurnCountingEffect', 'StackingEffect', 'EndOfTurnDamageEffect',
      'EndOfTurnHealingEffect', 'RandomMagnitudeEffect', 'AttackChargingEffect', 'AttackCountingEffect']) {
      for (const effect of objects(data, type)) this.addEffect(type.replace(/Effect$/, ''), effect);
    }
    for (const passive of objects(data, 'CombatPassive')) this.passives.set(passive.Id, parseBlock(passive.Modifiers));
    for (const enemy of objects(data, 'Enemy')) this.addEnemy(enemy);
    for (const prayer of objects(data, 'Prayer')) {
      const consumes = record(prayer.ConsumesOn);
      this.prayers.set(prayer.Id, {
        id: prayer.Id,
        name: displayName(prayer),
        slotType: short(prayer.FitsInSlot),
        block: parseBlock(prayer.Bonuses),
        cost: num(record(prayer.Cost).Quantity, 1),
        paidOn: record(record(consumes.Data).Character).Component === 'Enemy' ? 'Enemy' : 'Player',
        requirements: parseRequirements(prayer.UnlockRequirements, prayer.Requirements),
      });
    }
    for (const slot of objects(data, 'PrayerSlot')) {
      this.prayerSlots.push({ id: slot.Id, fits: short(slot.FitsType), requirements: parseRequirements(slot.UnlockRequirements), grid: { x: 0, y: 0 } });
    }
    for (const spell of objects(data, 'MagicSpell')) {
      this.spells.set(spell.Id, {
        id: spell.Id,
        name: displayName(spell),
        book: short(spell.Book),
        element: short(spell.Element) || 'Neutral',
        stats: parseStats(spell.Stats).stats,
        runes: runeCosts(spell.RuneCosts),
        requirements: parseRequirements(spell.UnlockRequirements),
        attack: typeof spell.AttackOverride === 'string' ? short(spell.AttackOverride) : null,
      });
    }
    for (const imbuement of objects(data, 'Imbuement')) {
      this.imbuements.set(imbuement.Id, {
        id: imbuement.Id,
        name: displayName(imbuement),
        element: short(imbuement.Element),
        runes: runeCosts(imbuement.RuneCosts),
        block: parseBlock(imbuement.Bonuses),
        requirements: parseRequirements(imbuement.UnlockRequirements),
      });
    }
    for (const stance of objects(data, 'AttackStance')) {
      const xp: Record<string, number> = {};
      for (const gain of list(stance.ExperienceGain).map(record)) {
        xp[short(record(gain.Component).Entity)] = num(gain.ExperiencePerDamage);
      }
      this.stances.set(stance.Id, {
        id: stance.Id,
        name: displayName(stance),
        style: short(stance.CombatStyle),
        accuracyStat: short(stance.AccuracyStat),
        evasionStat: short(stance.EvasionStat),
        xp,
        block: parseBlock(stance.Bonuses),
      });
    }
    for (const style of objects(data, 'CombatStyle')) {
      const formula = record(style.MaxHitFormula);
      const formulaData = record(formula.Data);
      this.styles.set(style.Id, {
        id: style.Id,
        name: displayName(style),
        hpLevel: short(style.MaxHitpointsLevel) || 'Hitpoints',
        wardStat: short(style.MaxWardStat) || 'MaximumWard',
        armourStat: short(style.ArmourStat) || 'Armour',
        lifestealStat: short(style.LifestealStat) || 'Lifesteal',
        intervalStat: short(style.AttackIntervalStat) || 'AttackInterval',
        accuracyLevels: levelRatios(style.AccuracyRatingLevels),
        evasionLevels: levelRatios(style.EvasionLevels),
        maxHit: short(formula.Type) === 'DamageBonus'
          ? { type: 'DamageBonus', maxHitStat: short(formulaData.MaxHitStat), bonusStat: short(formulaData.DamageBonusStat), levels: levelRatios(formulaData.Levels) }
          : { type: 'StrengthBonus', bonusStat: short(formulaData.StrengthBonusStat), levels: levelRatios(formulaData.Levels) },
        usesSpells: style.UsesSpells === true,
        combatLevel: levelRatios(style.CombatLevelRatios),
      });
    }
    for (const type of objects(data, 'WeaponType')) this.weaponTypes.set(type.Id, list(type.Stances).map(short));
    for (const slot of objects(data, 'EquipmentSlot')) {
      const grid = record(slot.GridPosition);
      this.slots.push({ id: slot.Id, fits: short(slot.FitsType), requirements: parseRequirements(slot.UnlockRequirements), grid: { x: num(grid.X), y: num(grid.Y) } });
    }
    const combatConfig = record(record(data.EntityConfig)['MelvorBase:Combat']);
    const combatToolSlots = new Set(list(combatConfig.ToolbeltSlots).map((entry) => short(record(entry).Id)));
    for (const slot of objects(data, 'ToolbeltSlot')) {
      if (!combatToolSlots.has(slot.Id)) continue;
      const grid = record(slot.GridPosition);
      this.toolSlots.push({ id: slot.Id, fits: short(slot.FitsType), requirements: parseRequirements(slot.UnlockRequirements), grid: { x: num(grid.X), y: num(grid.Y) } });
    }
    for (const area of objects(data, 'CombatArea')) this.addArea('area', area);
    for (const dungeon of objects(data, 'Dungeon')) this.addArea('dungeon', dungeon);
    for (const set of objects(data, 'EquipmentSetBonus')) {
      const def: SetBonusDef = {
        id: set.Id,
        name: displayName(set),
        items: list(set.Items).map(short),
        tiers: list(set.Bonuses).map(record).map((tier) => ({ count: num(tier.ItemCount, 1), block: parseBlock(tier.Modifiers) })),
      };
      this.setBonuses.push(def);
      for (const item of def.items) this.setsByItem.set(item, [...(this.setsByItem.get(item) ?? []), def]);
    }
    for (const bonus of objects(data, 'CombatTriangleBonus')) {
      this.triangle.push({ player: short(bonus.PlayerStyle), enemy: short(bonus.EnemyStyle), block: parseBlock(bonus.Bonuses) });
    }
    for (const bonus of objects(data, 'ElementalBonus')) {
      this.elemental.push({ player: short(bonus.PlayerElement), enemy: short(bonus.EnemyElement), block: parseBlock(bonus.Bonuses) });
    }
    for (const master of objects(data, 'SlayerMaster')) {
      this.slayerMasters.push({ id: master.Id, name: displayName(master), areas: list(master.Areas).map(short), requirements: parseRequirements(master.UnlockRequirements) });
    }
  }

  private addItem(item: GameObject) {
    this.itemNames.set(item.Id, displayName(item));
    const sell = num(record(item.SellsFor).Quantity);
    this.sellPrices.set(item.Id, sell);
    const capabilities = record(item.Capabilities);
    const equipment = record(capabilities['MelvorBase:Equipment']);
    if (typeof equipment.Type === 'string') {
      const weapon = record(capabilities['MelvorBase:Weapon']);
      const { stats, power, protection } = parseStats(equipment.Stats);
      this.equipment.set(item.Id, {
        id: item.Id,
        name: displayName(item),
        slot: short(equipment.Type),
        occupies: list(equipment.OccupiesSlots).map(short),
        requirements: parseRequirements(equipment.Requirements),
        stats,
        power,
        protection,
        block: parseBlock(equipment.Bonuses),
        attacks: list(equipment.Attacks).map(record).map((entry) => ({ attack: short(entry.Attack), chance: num(entry.Chance) })),
        ammoType: typeof equipment.AmmoType === 'string' ? short(equipment.AmmoType) : null,
        weapon: typeof weapon.Type === 'string'
          ? { type: short(weapon.Type), elements: list(weapon.Elements).map(short), requiredAmmo: typeof weapon.RequiredAmmoType === 'string' ? short(weapon.RequiredAmmoType) : null }
          : null,
        consumes: parseConsumes(equipment.ConsumesOn),
        stackable: equipment.CanEquipQuantity === true,
        sell,
      });
    }
    const tool = record(capabilities['MelvorBase:Toolbelt']);
    if (typeof tool.FitsInSlot === 'string' && /^Combat/.test(short(tool.FitsInSlot))) {
      this.tools.set(item.Id, {
        id: item.Id,
        name: displayName(item),
        slotType: short(tool.FitsInSlot),
        requirements: parseRequirements(tool.Requirements),
        block: parseBlock(tool.Bonuses),
        consumes: parseConsumes(tool.ConsumesOn),
        stackable: tool.CanEquipQuantity === true,
        sell,
      });
    }
    const food = record(capabilities['MelvorBase:Food']);
    if (typeof food.BaseHealing === 'number') {
      this.foods.set(item.Id, { id: item.Id, name: displayName(item), healing: food.BaseHealing, block: parseBlock(record(food.Bonuses).Modifiers), sell });
    }
    const openable = record(capabilities['MelvorBase:Openable']);
    if (Array.isArray(openable.DropTable) || Array.isArray(openable.AlwaysDrops)) {
      this.chests.set(item.Id, {
        fixed: list(openable.AlwaysDrops).map(record).filter((entry) => typeof entry.Item === 'string')
          .map((entry) => ({ item: short(entry.Item), min: num(entry.MinQuantity, 1), max: num(entry.MaxQuantity, 1) })),
        tables: [{
          chance: 1,
          entries: list(openable.DropTable).map(record).filter((entry) => typeof entry.Item === 'string')
            .map((entry) => ({ item: short(entry.Item), min: num(entry.MinQuantity, 1), max: num(entry.MaxQuantity, 1), weight: num(entry.Weight, 1) })),
        }],
        currencies: [],
      });
    }
  }

  private addAttack(attack: GameObject) {
    const effectList = (value: unknown, trigger: string): EffectApplication[] => list(value).map(record).flatMap((entry) => {
      const ref = parseEffectRef(entry.Effect);
      return ref ? [{ owner: 'Player' as const, ...ref, trigger, appliesTo: entry.AppliesTo === 'Self' ? 'Self' as const : 'Target' as const, chance: num(entry.Chance, 1), condition: null }] : [];
    });
    this.attacks.set(attack.Id, {
      id: attack.Id,
      name: displayName(attack),
      hits: list(attack.Hits).map(record).map((hit) => ({
        count: Math.max(1, num(hit.Count, 1)),
        interval: num(hit.Interval),
        damage: list(hit.Damage).map(parseDamagePart).filter((part): part is DamagePart => part !== null),
      })),
      avoidable: attack.IsAvoidable !== false,
      preHit: effectList(attack.PreHitEffects, 'PreHit'),
      onHit: effectList(attack.OnHitEffects, 'AttackHit'),
    });
  }

  private addEffect(kind: string, effect: GameObject) {
    const removal = parseEffectRef(effect.RemovalEffect);
    this.effects.set(effect.Id, {
      id: effect.Id,
      name: displayName(effect),
      kind,
      positive: effect.IsPositive === true,
      block: parseBlock(effect.Modifiers),
      turns: num(effect.DefaultTurns, 1),
      maxStacks: num(effect.MaxStacks, num(effect.DefaultMaxStacks, 1)),
      stacksToAdd: num(effect.DefaultStacksToAdd, 1),
      procInterval: num(effect.ProcInterval, 1000),
      procCount: num(effect.ProcCount, 1),
      damage: parseDamagePart(effect.DamagePerProc ?? effect.DamagePerTurn),
      percentDealt: num(effect.PercentDamageDealtPerProc),
      healing: parseDamagePart(effect.HealingPerTurn),
      removal,
      attacks: num(effect.DefaultAttacks, 1),
      minStacks: num(effect.DefaultMinStacks, 1),
    });
  }

  private addEnemy(enemy: GameObject) {
    const levels: Record<string, number> = {};
    for (const entry of list(enemy.Levels).map(record)) levels[short(entry.Key)] = num(entry.Value, 1);
    const { stats, power, protection } = parseStats(enemy.Stats);
    const stances = list(enemy.Stances).map(record);
    this.enemies.set(enemy.Id, {
      id: enemy.Id,
      name: displayName(enemy),
      levels,
      stats,
      power,
      protection,
      stance: short(stances[0]?.Stance) || 'Stab',
      element: short(enemy.Element) || 'Neutral',
      attacks: list(enemy.Attacks).map(record).map((entry) => ({ attack: short(entry.Attack), chance: num(entry.Chance) })),
      passives: list(enemy.Passives).map(short),
      drops: parseDrops(enemy.Drops),
      requirements: parseRequirements(enemy.Requirements),
    });
  }

  private addArea(kind: 'area' | 'dungeon', area: GameObject) {
    const effect = record(area.Effect);
    const magnitude = num(effect.Magnitude, 1);
    const block = parseBlock(effect.Modifiers);
    this.areas.set(area.Id, {
      id: area.Id,
      name: displayName(area),
      kind,
      category: short(area.Category),
      darkness: num(area.Darkness),
      enemies: kind === 'area' ? list(area.Enemies).map(short) : [],
      waves: kind === 'dungeon' ? list(area.Enemies).map(record).map((wave) => ({
        enemies: list(wave.Enemies).map(record).map((entry) => ({ enemy: short(entry.Enemy), weight: num(entry.Weight, 1) })),
        count: Math.max(1, num(wave.Count, 1)),
      })) : [],
      rewards: kind === 'dungeon' ? parseDrops(area.Rewards) : null,
      block: magnitude === 1 ? block : { bonuses: block.bonuses.map((bonus) => ({ ...bonus, value: bonus.value * magnitude })), effects: block.effects },
      passives: list(area.Passives).map(short),
      requirements: parseRequirements(area.UnlockRequirements),
    });
  }

  itemName(id: string): string {
    return this.itemNames.get(short(id)) ?? short(id).replace(/([a-z])([A-Z0-9])/g, '$1 $2');
  }

  /** Every enemy a dungeon run fights, in order, with the expected count of each. */
  dungeonLineup(dungeon: AreaDef): { enemy: string; count: number }[] {
    return dungeon.waves.flatMap((wave) => {
      const total = wave.enemies.reduce((sum, entry) => sum + entry.weight, 0) || 1;
      return wave.enemies.map((entry) => ({ enemy: entry.enemy, count: wave.count * entry.weight / total }));
    });
  }
}

const cache = new WeakMap<GameDataPackage, CombatData>();

export function combatData(data: GameDataPackage): CombatData {
  let combat = cache.get(data);
  if (!combat) {
    combat = new CombatData(data);
    cache.set(data, combat);
  }
  return combat;
}
