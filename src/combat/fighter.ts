// A fighter's numbers: levels, combat stats, accuracy, evasion, max hit, interval, hitpoints and resistance.
//
// Formulas follow the game's combat mechanics as the Melvor Idle wiki documents them for Melvor Idle 2, with
// details (respawn time, armour breaking, prayer and Slayer XP) cross-checked against jtwilli/melvor2sim (MIT),
// which compared its results with recorded fights. Bonuses come from the game data with their context: a bonus
// for Melee only counts while fighting with Melee, one for the Stab stat only adds to Stab, and so on.

import {
  KEY_FIELDS, mergeBlocks, short, type AreaDef, type AttackDef, type Bonus, type BonusBlock, type CombatData,
  type Condition, type EffectApplication, type EnemyDef, type StanceDef, type StatMap, type StyleDef,
} from './data.ts';

/** One loadout: gear by slot, the stance, spell, prayers, toolbelt and food. Ids are without namespace. */
export interface Setup {
  equipment: Record<string, string>;
  stance: string | null;
  spell: string | null;
  imbuement: string | null;
  prayers: string[];
  potion: string | null;
  utilities: string[];
  food: string | null;
}

export const emptySetup = (): Setup => ({ equipment: {}, stance: null, spell: null, imbuement: null, prayers: [], potion: null, utilities: [], food: null });

export interface FightContext {
  data: CombatData;
  /** Player levels by skill id (Attack, Strength…). */
  levels: Record<string, number>;
  /** Bonuses the account has everywhere: shop purchases, pets, Mastery Guild ranks, Astrology. */
  account: BonusBlock;
  onSlayerTask: boolean;
  /** Where the fight is: a combat area or dungeon, for darkness and area effects. */
  area: AreaDef | null;
}

/** Sums bonus values by stat and by what they are about. */
export class Totals {
  private readonly values = new Map<string, number>();
  private readonly byName = new Map<string, number>();

  constructor(private readonly levels: Record<string, number>) {}

  static key(type: string, name: string, keys: Partial<Record<string, string>> = {}): string {
    let key = `${type}|${name}`;
    for (const field of [...KEY_FIELDS, 'style', 'entity']) {
      const value = keys[field];
      if (value) key += `|${field}=${value}`;
    }
    return key;
  }

  add(bonus: Bonus, multiplier = 1) {
    let value = bonus.value * multiplier;
    if (bonus.scaleByLevel) value *= this.levels[bonus.scaleByLevel] ?? 1;
    const keys: Record<string, string> = { ...bonus.keys } as Record<string, string>;
    // For bonuses on the target relation, a style or element names the attacker, so they are part of the key.
    if (bonus.type === 'Target' && bonus.style) keys.style = bonus.style;
    if (bonus.type === 'Experience' && bonus.entity) keys.entity = bonus.entity;
    const key = Totals.key(bonus.type, bonus.name, keys);
    this.values.set(key, (this.values.get(key) ?? 0) + value);
    const nameKey = `${bonus.type}|${bonus.name}`;
    this.byName.set(nameKey, (this.byName.get(nameKey) ?? 0) + value);
  }

  get(type: string, name: string, keys?: Partial<Record<string, string>>): number {
    return this.values.get(Totals.key(type, name, keys)) ?? 0;
  }

  /** The bonus whatever it is about, e.g. power rating for any damage type. */
  any(type: string, name: string): number {
    return this.byName.get(`${type}|${name}`) ?? 0;
  }

  /** The general bonus plus the one for a specific key, e.g. rune preservation overall and for Air spells. */
  both(type: string, name: string, keys: Partial<Record<string, string>>): number {
    return this.get(type, name) + this.get(type, name, keys);
  }
}

/** What stays the same during a fight: base levels and stats, and the bonuses that always apply. */
export interface FighterBase {
  isPlayer: boolean;
  name: string;
  levels: Record<string, number>;
  stats: StatMap;
  power: number;
  protection: number;
  style: StyleDef;
  stance: StanceDef;
  element: string;
  /** The attack used when no special attack is rolled. */
  normal: AttackDef;
  specials: { attack: AttackDef; chance: number }[];
  bonuses: Bonus[];
  effects: EffectApplication[];
  /** Area darkness (player only). */
  darkness: number;
  /** Reasons the fighter cannot attack (no ammo, no spell…). */
  problems: string[];
}

/** A fighter's numbers at one moment; recomputed when an effect changes them. */
export interface Derived {
  levels: Record<string, number>;
  stats: StatMap;
  accuracy: number;
  /** Evasion against an attacker using each stance. */
  evasion: Record<string, number>;
  maxHit: number;
  minHit: number;
  interval: number;
  maxHp: number;
  maxWard: number;
  armour: number;
  lifesteal: number;
  crit: number;
  critMultiplier: number;
  power: number;
  protection: number;
  flatHitChance: number;
  resistanceMultiplier: number;
  triangleResistance: number;
  damageTaken: number;
  negation: number;
  reflect: number;
  doubleWard: number;
  /** Darkness your light does not cover here, before the game's cap of 20 (0 when fully lit). */
  darkness: number;
  /** What darkness leaves of your accuracy and evasion: 5% off for each point not covered, up to 20. */
  darknessFactor: number;
  totals: Totals;
}

const NORMAL_ATTACK: AttackDef = {
  id: 'Normal',
  name: 'Normal attack',
  hits: [{ count: 1, interval: 0, damage: [{ character: 'Attacker', formula: 'NormalDamage', percent: 1, fixed: 0 }] }],
  avoidable: true,
  preHit: [],
  onHit: [],
};

const UNARMED_INTERVAL = 2400;

function levelSum(levels: Record<string, number>, ratios: { level: string; ratio: number }[]): number {
  return ratios.reduce((sum, { level, ratio }) => sum + (levels[level] ?? 1) * ratio, 0);
}

export function derive(base: FighterBase, data: CombatData, temporary: { bonus: Bonus; multiplier: number }[] = []): Derived {
  const totals = new Totals(base.levels);
  for (const bonus of base.bonuses) totals.add(bonus);
  for (const { bonus, multiplier } of temporary) totals.add(bonus, multiplier);
  const character = (name: string, keys?: Partial<Record<string, string>>) => totals.get('Character', name, keys);

  const levels: Record<string, number> = {};
  for (const [skill, level] of Object.entries(base.levels)) levels[skill] = Math.max(1, level + character('FlatCombatLevel', { level: skill }));

  const stats: StatMap = {};
  const statIds = new Set([...Object.keys(base.stats), ...data.statAllowsNegative.keys()]);
  for (const stat of statIds) {
    const raw = ((base.stats[stat] ?? 0) + character('FlatCombatStatValue', { stat })) * (1 + character('PercentCombatStatValue', { stat }));
    const value = data.statIsPercent.get(stat) ? raw : Math.round(raw);
    stats[stat] = data.statAllowsNegative.get(stat) ? value : Math.max(0, value);
  }

  // The game's darkness penalty: the area's darkness, scaled, plus any flat darkness, less your light.
  const darkness = base.isPlayer
    ? Math.max(0, Math.trunc(base.darkness * (1 + character('PercentDarkness')) + character('FlatDarkness') - character('FlatLight'))) : 0;
  const darknessFactor = 1 - 0.05 * Math.min(20, darkness);

  const accuracyLevel = levelSum(levels, base.style.accuracyLevels);
  const accuracy = Math.max(1, Math.trunc(Math.floor((accuracyLevel + 9) * ((stats[base.stance.accuracyStat] ?? 0) + 64)
    * (1 + character('PercentAccuracyRating'))) * darknessFactor));

  const evasion: Record<string, number> = {};
  for (const stance of data.stances.values()) {
    const style = data.styles.get(stance.style);
    if (!style) continue;
    const level = levelSum(levels, style.evasionLevels);
    const raw = Math.floor((level + 9) * ((stats[stance.evasionStat] ?? 0) + 64) * (1 + character('PercentEvasionRating')) + character('FlatEvasionRating'));
    evasion[stance.id] = Math.max(1, Math.trunc(raw * darknessFactor));
  }

  const formula = base.style.maxHit;
  const level = levelSum(levels, formula.levels);
  const baseMaxHit = formula.type === 'StrengthBonus'
    ? Math.floor(22 + level + (level + 17) * (stats[formula.bonusStat] ?? 0) / 64)
    : Math.floor((stats[formula.maxHitStat] ?? 0) * (1 + (stats[formula.bonusStat] ?? 0)) * (1 + (level + 1) / 200));
  const maxHit = Math.max(1, Math.trunc(Math.floor((baseMaxHit * (1 + character('PercentMaxHit')) + character('FlatMaxHit'))
    * (1 + character('MaxHitCombatTriangle')))));
  const minHit = Math.min(maxHit, Math.max(1, Math.trunc(Math.floor(1 + character('FlatMinHit') + maxHit * character('MinHitBasedOnMaxHit')))));

  const baseInterval = stats[base.style.intervalStat] || UNARMED_INTERVAL;
  const interval = Math.max(250, Math.floor(baseInterval * (1 + character('PercentAttackInterval')) + character('FlatAttackInterval')));

  return {
    levels,
    stats,
    accuracy,
    evasion,
    maxHit,
    minHit,
    interval,
    maxHp: Math.max(10, (levels[base.style.hpLevel] ?? 10) * 10),
    maxWard: Math.max(0, Math.round(stats[base.style.wardStat] ?? 0)),
    armour: Math.max(0, Math.round(stats[base.style.armourStat] ?? 0)),
    lifesteal: character('DisableLifesteal') > 0 ? 0 : Math.max(0, stats[base.style.lifestealStat] ?? 0),
    crit: Math.min(1, Math.max(0, character('FlatCriticalHitChance'))),
    critMultiplier: Math.max(1, 1.5 + character('FlatCriticalHitMultiplier')),
    power: Math.max(1, Math.trunc((base.power + totals.any('Character', 'FlatPowerRating')) * (1 + totals.any('Character', 'PercentPowerRating')))),
    protection: Math.max(0, Math.trunc((base.protection + totals.any('Character', 'FlatProtectionRating')) * (1 + totals.any('Character', 'PercentProtectionRating')))),
    flatHitChance: totals.any('Target', 'FlatHitChance'),
    resistanceMultiplier: 1 + totals.any('Target', 'PercentResistance'),
    triangleResistance: totals.any('Target', 'ResistanceCombatTriangle'),
    damageTaken: character('PercentDamageTaken'),
    negation: Math.min(1, Math.max(0, character('AttackDamageNegationChance'))),
    reflect: Math.max(0, character('PercentAttackReflect')),
    doubleWard: Math.min(1, Math.max(0, character('DoubleWardDamageChance'))),
    darkness,
    darknessFactor,
    totals,
  };
}

export function hitChance(attacker: FighterBase, attackerStats: Derived, defenderStats: Derived): number {
  const accuracy = attackerStats.accuracy;
  const evasion = defenderStats.evasion[attacker.stance.id] ?? 1;
  const chance = accuracy >= evasion ? 1 - evasion / 2 / accuracy : accuracy / 2 / evasion;
  return Math.min(1, Math.max(0, chance + attackerStats.flatHitChance));
}

export function resistance(attackerStats: Derived, defenderStats: Derived): number {
  const total = attackerStats.power + defenderStats.protection;
  const base = total > 0 ? defenderStats.protection / total : 0;
  const capped = Math.min(0.7, Math.max(0, base * defenderStats.resistanceMultiplier));
  return Math.min(1, Math.max(0, capped * (1 + defenderStats.triangleResistance)));
}

/** Extra damage the defender takes from this attacker's attacks (e.g. Drenched against Water magic). */
export function damageTakenFromAttacks(attacker: FighterBase, defenderStats: Derived): number {
  const totals = defenderStats.totals;
  return totals.any('Target', 'PercentDamageTakenFromAttacks') === 0 ? 0
    : totals.get('Target', 'PercentDamageTakenFromAttacks')
      + totals.get('Target', 'PercentDamageTakenFromAttacks', { style: attacker.style.id })
      + totals.get('Target', 'PercentDamageTakenFromAttacks', { element: attacker.element })
      + totals.get('Target', 'PercentDamageTakenFromAttacks', { style: attacker.style.id, element: attacker.element });
}

export function isImmune(attacker: FighterBase, defenderStats: Derived): boolean {
  return defenderStats.totals.get('Target', 'ImmunityFrom', { style: attacker.style.id }) > 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Building the two fighters

interface Situation {
  playerStyle: string;
  playerStance: string;
  enemyStyle: string;
  enemyStance: string;
  spell: string | null;
  prayers: string[];
  slots: Set<string>;
  onSlayerTask: boolean;
  area: AreaDef | null;
}

function conditionHolds(condition: Condition | null, owner: 'Player' | 'Enemy', situation: Situation): boolean {
  if (!condition) return true;
  const { data } = condition;
  // Some conditions also name the player's combat style ("on a Slayer task, with Ranged").
  if (data.PlayerStyle && data.PlayerStyle !== situation.playerStyle) return false;
  switch (condition.type) {
    case 'FightingSlayerTask': return situation.onSlayerTask;
    case 'CharacterUsingCombatStyle': return data.Style === (owner === 'Enemy' ? situation.enemyStyle : situation.playerStyle);
    case 'CharacterUsingStance': return data.Stance === (owner === 'Enemy' ? situation.enemyStance : situation.playerStance);
    case 'PrayerActive': return data.Prayer ? situation.prayers.includes(data.Prayer) : situation.prayers.length > 0;
    case 'UsingSpell': return situation.spell !== null && (!data.Spell || data.Spell === situation.spell);
    case 'EquipmentSlotEquipped': return data.Slot ? situation.slots.has(data.Slot) : false;
    case 'CombatInArea': {
      const area = situation.area;
      if (!area) return false;
      return (data.Area !== null && data.Area === area.id) || (data.Category !== null && data.Category === area.category);
    }
    default: return false;
  }
}

/** Checks a list of conditions as the game's ConsumesOn rules do: all must hold unless one is marked "or". */
export function conditionsHold(conditions: Condition[], situation: Pick<Situation, 'area' | 'onSlayerTask'> & Partial<Situation>): boolean {
  if (conditions.length === 0) return true;
  const full: Situation = { playerStyle: '', playerStance: '', enemyStyle: '', enemyStance: '', spell: null, prayers: [], slots: new Set(), ...situation };
  let result = conditionHolds(conditions[0], 'Player', full);
  for (const condition of conditions.slice(1)) {
    const holds = conditionHolds(condition, 'Player', full);
    result = condition.isOr ? result || holds : result && holds;
  }
  return result;
}

export interface BuiltFight {
  player: FighterBase;
  enemy: FighterBase;
  /** Bonuses that are not about either fighter's numbers: loot, food, prayer cost, runes, ammo, XP, spawn time. */
  misc: Totals;
  setup: Setup;
  weaponStanceOptions: string[];
  /** Ammo used per attack, when the weapon needs it. */
  ammoItem: string | null;
  runes: { item: string; quantity: number }[];
}

/** The style and stance a setup fights with: the weapon's first stance when none is chosen or it does not fit. */
export function resolveStance(data: CombatData, setup: Setup): { stance: StanceDef; options: string[] } {
  const weapon = setup.equipment.Weapon ? data.equipment.get(setup.equipment.Weapon) : undefined;
  const options = data.weaponTypes.get(weapon?.weapon?.type ?? 'Melee') ?? ['Stab', 'Slash', 'Crush', 'Block'];
  const chosen = setup.stance && options.includes(setup.stance) ? setup.stance : options[0];
  const stance = data.stances.get(chosen) ?? data.stances.get('Stab')!;
  return { stance, options };
}

export function buildFight(context: FightContext, setup: Setup, enemyDef: EnemyDef): BuiltFight {
  const { data } = context;
  const { stance, options } = resolveStance(data, setup);
  const style = data.styles.get(stance.style)!;
  const enemyStance = data.stances.get(enemyDef.stance) ?? data.stances.get('Stab')!;
  const enemyStyle = data.styles.get(enemyStance.style)!;
  const problems: string[] = [];

  const weapon = setup.equipment.Weapon ? data.equipment.get(setup.equipment.Weapon) : undefined;
  const spell = style.usesSpells && setup.spell ? data.spells.get(setup.spell) ?? null : null;
  if (style.usesSpells && !spell) problems.push('Magic needs a spell.');
  const requiredAmmo = weapon?.weapon?.requiredAmmo ?? null;
  let ammoItem: string | null = null;
  if (requiredAmmo) {
    const ammo = setup.equipment.Ammo ? data.equipment.get(setup.equipment.Ammo) : undefined;
    if (ammo?.ammoType === requiredAmmo) ammoItem = ammo.id;
    else if (weapon?.ammoType === requiredAmmo) ammoItem = weapon.id;
    else problems.push(`${weapon?.name ?? 'This weapon'} needs ${requiredAmmo.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()}.`);
  }

  const situation: Situation = {
    playerStyle: style.id,
    playerStance: stance.id,
    enemyStyle: enemyStyle.id,
    enemyStance: enemyStance.id,
    spell: spell?.id ?? null,
    prayers: setup.prayers,
    slots: new Set(Object.keys(setup.equipment)),
    onSlayerTask: context.onSlayerTask,
    area: context.area,
  };

  // Every source of bonuses, tagged with whose it is when a bonus names no fighter.
  const playerBlocks: BonusBlock[] = [];
  const enemyBlocks: BonusBlock[] = [];
  const stats: StatMap = {};
  let power = 0;
  let protection = 0;
  const equipped = new Set<string>();
  for (const item of Object.values(setup.equipment)) {
    const def = data.equipment.get(item);
    if (!def) continue;
    equipped.add(def.id);
    for (const [stat, value] of Object.entries(def.stats)) stats[stat] = (stats[stat] ?? 0) + value;
    power += def.power;
    protection += def.protection;
    playerBlocks.push(def.block);
  }
  const sets = new Set([...equipped].flatMap((item) => data.setsByItem.get(item) ?? []));
  for (const set of sets) {
    const count = set.items.filter((item) => equipped.has(item)).length;
    for (const tier of set.tiers) if (count >= tier.count) playerBlocks.push(tier.block);
  }
  if (spell) for (const [stat, value] of Object.entries(spell.stats)) stats[stat] = (stats[stat] ?? 0) + value;
  playerBlocks.push(stance.block);
  for (const prayer of setup.prayers) {
    const def = data.prayers.get(prayer);
    if (def) playerBlocks.push(def.block);
  }
  for (const tool of [setup.potion, ...setup.utilities]) {
    const def = tool ? data.tools.get(tool) : undefined;
    if (def) playerBlocks.push(def.block);
  }
  const food = setup.food ? data.foods.get(setup.food) : undefined;
  if (food) playerBlocks.push(food.block);
  if (style.usesSpells && setup.imbuement) {
    const def = data.imbuements.get(setup.imbuement);
    if (def) playerBlocks.push(def.block);
  }
  playerBlocks.push(context.account);
  const areaDisabled = context.area && context.account.bonuses.some((bonus) => bonus.name === 'DisableAreaEffect' && bonus.keys.area === context.area?.id);
  if (context.area && !areaDisabled) playerBlocks.push(context.area.block);
  for (const passive of [...(context.area?.passives ?? []), ...enemyDef.passives]) {
    const block = data.passives.get(passive);
    if (block) enemyBlocks.push(block);
  }
  const triangle = data.triangle.find((entry) => entry.player === style.id && entry.enemy === enemyStyle.id);
  if (triangle) playerBlocks.push(triangle.block);
  const element = spell?.element ?? weapon?.weapon?.elements[0] ?? 'Neutral';
  const elemental = data.elemental.find((entry) => entry.player === element && entry.enemy === enemyDef.element);
  if (elemental) playerBlocks.push(elemental.block);

  const playerBonuses: Bonus[] = [];
  const enemyBonuses: Bonus[] = [];
  const misc = new Totals(context.levels);
  const route = (block: BonusBlock, owner: 'Player' | 'Enemy') => {
    for (const bonus of block.bonuses) {
      const who = bonus.on === 'Enemy' ? 'Enemy' : bonus.on === 'Player' ? 'Player' : bonus.on === 'Placeholder' ? owner : 'Other';
      if (!conditionHolds(bonus.condition, who === 'Enemy' ? 'Enemy' : 'Player', situation)) continue;
      if (who === 'Other') { misc.add(bonus); continue; }
      const target = who === 'Enemy' ? enemyBonuses : playerBonuses;
      const fighterStyle = who === 'Enemy' ? enemyStyle.id : style.id;
      const fighterStance = who === 'Enemy' ? enemyStance.id : stance.id;
      if (bonus.type !== 'Target' && bonus.style && bonus.style !== fighterStyle) continue;
      if (bonus.stance && bonus.stance !== fighterStance) continue;
      target.push(bonus);
    }
  };
  const playerEffects: EffectApplication[] = [];
  const enemyEffects: EffectApplication[] = [];
  for (const block of playerBlocks) {
    route(block, 'Player');
    for (const effect of block.effects) {
      if (!conditionHolds(effect.condition, effect.owner, situation)) continue;
      (effect.owner === 'Enemy' ? enemyEffects : playerEffects).push(effect);
    }
  }
  for (const block of enemyBlocks) {
    route(block, 'Enemy');
    for (const effect of block.effects) {
      if (!conditionHolds(effect.condition, effect.owner, situation)) continue;
      (effect.owner === 'Player' ? playerEffects : enemyEffects).push(effect);
    }
  }

  const specials = (weapon?.attacks ?? []).flatMap(({ attack, chance }) => {
    const def = data.attacks.get(attack);
    return def ? [{ attack: def, chance }] : [];
  });
  const spellAttack = spell?.attack ? data.attacks.get(spell.attack) : undefined;
  const player: FighterBase = {
    isPlayer: true,
    name: 'You',
    levels: { ...context.levels },
    stats,
    power,
    protection,
    style,
    stance,
    element,
    normal: spellAttack ?? NORMAL_ATTACK,
    specials: spellAttack ? [] : specials,
    bonuses: playerBonuses,
    effects: playerEffects,
    darkness: context.area?.darkness ?? 0,
    problems,
  };
  const enemy: FighterBase = {
    isPlayer: false,
    name: enemyDef.name,
    levels: { ...enemyDef.levels },
    stats: { ...enemyDef.stats },
    power: enemyDef.power,
    protection: enemyDef.protection,
    style: enemyStyle,
    stance: enemyStance,
    element: enemyDef.element,
    normal: NORMAL_ATTACK,
    specials: enemyDef.attacks.flatMap(({ attack, chance }) => {
      const def = data.attacks.get(attack);
      return def ? [{ attack: def, chance }] : [];
    }),
    bonuses: enemyBonuses,
    effects: enemyEffects,
    darkness: 0,
    problems: [],
  };
  const runes = spell ? [...spell.runes] : [];
  if (spell && setup.imbuement) runes.push(...(data.imbuements.get(setup.imbuement)?.runes ?? []));
  return { player, enemy, misc, setup, weaponStanceOptions: options, ammoItem, runes };
}

/** Experience multiplier for a skill from account and gear bonuses. */
export function xpMultiplier(misc: Totals, skill: string): number {
  return 1 + misc.get('Experience', 'PercentXPGained', { entity: skill }) + misc.get('Experience', 'PercentXPGained');
}

export function shortIds(setup: Setup): Setup {
  return {
    equipment: Object.fromEntries(Object.entries(setup.equipment).map(([slot, item]) => [short(slot), short(item)])),
    stance: setup.stance ? short(setup.stance) : null,
    spell: setup.spell ? short(setup.spell) : null,
    imbuement: setup.imbuement ? short(setup.imbuement) : null,
    prayers: setup.prayers.map(short),
    potion: setup.potion ? short(setup.potion) : null,
    utilities: setup.utilities.map(short),
    food: setup.food ? short(setup.food) : null,
  };
}

export { mergeBlocks };
