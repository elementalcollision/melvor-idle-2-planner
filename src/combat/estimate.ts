// A quick expected-value estimate of a fight, used to compare thousands of loadouts in a search. The
// simulation (simulate.ts) then checks the ones worth showing. Damage over time, stuns and other effects are
// left out here; the simulation includes them.

import type { AttackDef, ConsumeRule, EnemyDef } from './data.ts';
import {
  buildFight, conditionsHold, damageTakenFromAttacks, derive, hitChance, isImmune, resistance, xpMultiplier,
  type BuiltFight, type Derived, type FightContext, type FighterBase, type Setup,
} from './fighter.ts';
import { dropsValue, expectedDrops } from './loot.ts';
import { autoEatRules, RESPAWN_MS, type Encounter } from './simulate.ts';

export type Goal = { kind: 'runs' } | { kind: 'xp'; skill: string } | { kind: 'gp' };

export interface Estimate {
  /** Milliseconds per run (one kill, or one dungeon clear), respawns included. */
  msPerRun: number;
  runsPerHour: number;
  killsPerHour: number;
  xpPerHour: Record<string, number>;
  /** Drops (or dungeon rewards) less what the run uses up, at sell prices. */
  gpPerHour: number;
  dropsGpPerHour: number;
  damagePerHour: number;
  foodPerHour: number;
  prayerPointsPerHour: number;
  usedPerHour: Record<string, number>;
  /** How often things happen, for working out how long a stack lasts. */
  playerTurnsPerHour: number;
  enemyTurnsPerHour: number;
  hitsTakenPerHour: number;
  biggestHit: number;
  hpAtAutoEat: number;
  safe: boolean;
  problems: string[];
}

const SAMPLES = 16;

/** Average damage one landed hit of these parts does, with crits, resistance, ward and armour. */
function landedHitDamage(parts: AttackDef['hits'][number]['damage'], a: Derived, d: Derived, attacker: FighterBase): number {
  let low = 0;
  let high = 0;
  for (const part of parts) {
    if (part.formula === 'NormalDamage') { low += a.minHit * part.percent; high += a.maxHit * part.percent; }
    else if (part.formula === 'MaxHit') { low += a.maxHit * part.percent; high += a.maxHit * part.percent; }
    else if (part.formula === 'Fixed') { low += part.fixed; high += part.fixed; }
    else if (part.formula === 'CurrentHitpoints' || part.formula === 'MaxHitpoints') {
      const hp = (part.character === 'Target' ? d.maxHp : a.maxHp) * part.percent;
      low += hp / 2; high += hp / 2;
    }
  }
  if (high <= 0) return 0;
  const multiplier = (1 + d.damageTaken + damageTakenFromAttacks(attacker, d)) * (1 - resistance(a, d)) * (1 - d.negation);
  // Armour takes its value off each attack until one gets through it with at least that value left over (one
  // that hits for twice the armour or more), and then stays broken until the next enemy, as the game does.
  const armour = d.armour;
  const spreads: [number, number, number][] = [[1 - a.crit, low * multiplier, high * multiplier], [a.crit, low * a.critMultiplier * multiplier, high * a.critMultiplier * multiplier]];
  /** Average of max(1, value - off) over values spread evenly from `from` to `to`. */
  const mean = (from: number, to: number, off: number) => {
    let total = 0;
    for (let index = 0; index < SAMPLES; index++) total += Math.max(1, from + (to - from) * (index + 0.5) / SAMPLES - off);
    return total / SAMPLES;
  };
  let open = 0;
  for (const [share, from, to] of spreads) if (share > 0) open += share * mean(from, to, 0);
  if (!(armour > 0)) return open;
  // Split each spread at twice the armour: hits below it are cut by the armour, hits above it break it.
  let breaks = 0;
  let below = 0;
  let above = 0;
  for (const [share, from, to] of spreads) {
    if (!(share > 0)) continue;
    const cut = 2 * armour;
    const over = to <= from ? (from >= cut ? 1 : 0) : Math.min(1, Math.max(0, (to - cut) / (to - from)));
    breaks += share * over;
    if (over > 0) above += share * over * (Math.max(cut, from) + to) / 2 - share * over * armour;
    if (over < 1) below += share * (1 - over) * mean(from, Math.min(to, cut), armour);
  }
  if (breaks <= 0) return below / (1 - breaks);
  const armoured = below / (1 - breaks);
  const breaking = above / breaks;
  // Hits a kill takes: k armoured hits, then the one that breaks the armour, then open hits, with k following the
  // chance each hit breaks it.
  const hp = d.maxHp;
  const before = Math.ceil(hp / armoured);
  let expected = 0;
  let chance = 1;
  let k = 0;
  for (; k < Math.min(before, 2000) && chance > 1e-9; k++) {
    const dealt = k * armoured + breaking;
    expected += chance * breaks * (dealt >= hp ? k + Math.min(1, (hp - k * armoured) / breaking) : k + 1 + (hp - dealt) / open);
    chance *= 1 - breaks;
  }
  if (chance > 1e-9) {
    const at = k >= before ? Infinity : k + 1 / breaks;
    expected += chance * (at * armoured >= hp ? hp / armoured : at + (hp - at * armoured) / open);
  }
  return hp / expected;
}

interface Pace { damagePerTurn: number; msPerTurn: number; landedPerTurn: number }

/**
 * Landed hits a kill takes against a ward, and the damage the ward soaks up. The game takes the share of ward
 * still left off each hit (a full ward lets 1 damage through) and wears the ward down by 1 a hit, or 2 on a double
 * ward damage roll; `perHit` is that wear on average.
 */
export function throughWard(average: number, hp: number, ward: number, perHit: number): { hits: number; soaked: number } {
  if (!(average > 0)) return { hits: Infinity, soaked: 0 };
  let dealt = 0;
  let soaked = 0;
  let hits = 0;
  for (let left = ward; left > 0; left -= perHit) {
    const through = Math.max(1, average * (1 - left / ward));
    // The last hit of the kill may land while the ward is still up; count it in part, as an average does.
    const share = Math.min(1, (hp - dealt) / through);
    hits += share;
    soaked += share * average * left / ward;
    if (share < 1) return { hits, soaked };
    dealt += through;
  }
  return { hits: hits + Math.max(0, hp - dealt) / average, soaked };
}

/** Expected damage and time per turn over the fighter's mix of normal and special attacks. */
function pace(attacker: FighterBase, a: Derived, defender: Derived): Pace {
  const immune = isImmune(attacker, defender);
  const chance = immune ? 0 : hitChance(attacker, a, defender);
  const options = attacker.specials.map((special) => ({ attack: special.attack, weight: special.chance }));
  const specialShare = Math.min(1, options.reduce((sum, option) => sum + option.weight, 0));
  options.push({ attack: attacker.normal, weight: 1 - specialShare });
  let damagePerTurn = 0;
  let extraMs = 0;
  let landedPerTurn = 0;
  for (const { attack, weight } of options) {
    if (weight <= 0) continue;
    const hitChanceHere = immune ? 0 : attack.avoidable ? chance : 1;
    let index = 0;
    for (const group of attack.hits) {
      const perHit = landedHitDamage(group.damage, a, defender, attacker);
      damagePerTurn += weight * group.count * hitChanceHere * perHit;
      landedPerTurn += weight * group.count * hitChanceHere;
      for (let count = 0; count < group.count; count++) if (index++ > 0) extraMs += weight * group.interval;
    }
  }
  return { damagePerTurn, msPerTurn: a.interval + extraMs, landedPerTurn };
}

export interface FightEstimate {
  killMs: number;
  damageTaken: number;
  playerTurns: number;
  enemyTurns: number;
  hitsTaken: number;
  xp: Record<string, number>;
  biggestHit: number;
  playerMaxHp: number;
  playerInterval: number;
  problems: string[];
  built: BuiltFight;
  /** What one of your landed hits does on average, special attacks included, before the enemy's ward. */
  averageHit: number;
}

/** One kill of one enemy. */
export function estimateKill(context: FightContext, setup: Setup, enemy: EnemyDef, built = buildFight(context, setup, enemy)): FightEstimate {
  const data = context.data;
  const p = derive(built.player, data);
  const e = derive(built.enemy, data);
  const problems = [...built.player.problems];
  if (p.darknessFactor <= 0) problems.push('Too dark to hit anything here: bring a light, such as a lit lantern.');
  const mine = pace(built.player, p, e);
  const theirs = pace(built.enemy, e, p);
  let killMs = Infinity;
  let playerTurns = 0;
  if (problems.length === 0 && mine.damagePerTurn > 0) {
    // A ward soaks part of the first few hits, so a kill takes more of them.
    const average = mine.landedPerTurn > 0 ? mine.damagePerTurn / mine.landedPerTurn : 0;
    const wardTurns = e.maxWard > 0 && average > 0 ? (throughWard(average, e.maxHp, e.maxWard, 1 + p.doubleWard).hits - e.maxHp / average) / mine.landedPerTurn : 0;
    playerTurns = e.maxHp / mine.damagePerTurn + 0.5 + wardTurns;
    killMs = playerTurns * mine.msPerTurn;
  } else if (problems.length === 0) problems.push('Your attacks cannot damage it.');
  const enemyTurns = Number.isFinite(killMs) && theirs.msPerTurn > 0 ? Math.max(0, killMs - e.interval / 2) / theirs.msPerTurn : 0;
  const xp: Record<string, number> = {};
  const misc = built.misc;
  const damageXpBase = e.maxHp + 4 * e.armour + 50 * e.maxWard;
  for (const [skill, rate] of Object.entries(built.player.stance.xp)) xp[skill] = rate * damageXpBase * xpMultiplier(misc, skill);
  const prayerCost = setup.prayers.reduce((sum, prayer) => sum + (data.prayers.get(prayer)?.cost ?? 0), 0);
  if (prayerCost > 0 && mine.landedPerTurn > 0 && mine.damagePerTurn > 0) {
    const perHit = mine.damagePerTurn / mine.landedPerTurn;
    xp.Prayer = (e.maxHp / perHit) * Math.sqrt(3 + 0.2 * perHit * prayerCost) * xpMultiplier(misc, 'Prayer');
  }
  if (context.onSlayerTask) xp.Slayer = (e.maxHp / 8 + 4) * xpMultiplier(misc, 'Slayer');
  return {
    killMs,
    damageTaken: theirs.damagePerTurn * enemyTurns,
    playerTurns,
    enemyTurns,
    hitsTaken: theirs.landedPerTurn * enemyTurns,
    xp,
    biggestHit: biggestHitQuick(built, p, e),
    playerMaxHp: p.maxHp,
    playerInterval: p.interval,
    problems,
    built,
    averageHit: mine.landedPerTurn > 0 ? mine.damagePerTurn / mine.landedPerTurn : 0,
  };
}

function biggestHitQuick(built: BuiltFight, p: Derived, e: Derived): number {
  const res = resistance(e, p);
  let biggest = 0;
  for (const attack of [built.enemy.normal, ...built.enemy.specials.map((special) => special.attack)]) {
    for (const group of attack.hits) {
      let raw = 0;
      for (const part of group.damage) {
        if (part.formula === 'NormalDamage' || part.formula === 'MaxHit') raw += Math.trunc(e.maxHit * part.percent);
        else if (part.formula === 'Fixed') raw += part.fixed;
        else if (part.formula === 'CurrentHitpoints' || part.formula === 'MaxHitpoints') raw += Math.trunc((part.character === 'Target' ? p.maxHp : e.maxHp) * part.percent);
      }
      if (e.crit > 0) raw = Math.trunc(raw * e.critMultiplier);
      biggest = Math.max(biggest, Math.trunc(Math.max(1, raw * (1 + p.damageTaken) * (1 - res))));
    }
  }
  return biggest;
}

/** Healing per food item for this setup. */
export function healPerFood(context: FightContext, built: BuiltFight, setup: Setup): number {
  const food = setup.food ? context.data.foods.get(setup.food) : undefined;
  if (!food) return 0;
  const rules = autoEatRules(built);
  return Math.max(1, Math.trunc(Math.max(1, Math.trunc(food.healing * (1 + rules.percentHealing))) * rules.efficiency));
}

export interface Events { playerTurns: number; enemyTurns: number; hitsTaken: number; kills: number; food: number }

export function eventCount(rule: Pick<ConsumeRule, 'event' | 'wasHit'>, events: Events): number {
  switch (rule.event) {
    case 'CharacterTurnEnded':
    case 'CharacterAttacked': return events.playerTurns;
    case 'CharacterDefended': return rule.wasHit === true ? events.hitsTaken : rule.wasHit === false ? events.enemyTurns - events.hitsTaken : events.enemyTurns;
    case 'EnemyKilled':
    case 'CharacterFightStarted': return events.kills;
    case 'FoodEaten': return events.food;
    default: return 0;
  }
}

/** Items a setup uses up per run, from the counts of turns, hits and kills. */
function itemsUsed(context: FightContext, built: BuiltFight, setup: Setup, events: Events): Record<string, number> {
  const data = context.data;
  const used: Record<string, number> = {};
  const add = (item: string, count: number) => { if (count > 0) used[item] = (used[item] ?? 0) + count; };
  const rules: { item: string; rules: ConsumeRule[] }[] = [];
  for (const item of Object.values(setup.equipment)) {
    const def = data.equipment.get(item);
    if (def?.consumes.length) rules.push({ item, rules: def.consumes });
  }
  for (const tool of [setup.potion, ...setup.utilities]) {
    const def = tool ? data.tools.get(tool) : undefined;
    if (def?.consumes.length) rules.push({ item: def.id, rules: def.consumes });
  }
  for (const { item, rules: itemRules } of rules) {
    for (const rule of itemRules) {
      if (!conditionsHold(rule.conditions, { area: context.area, onSlayerTask: context.onSlayerTask })) continue;
      add(item, eventCount(rule, events) * Math.min(1, rule.chance));
    }
  }
  const misc = built.misc;
  if (built.ammoItem) {
    const ammo = data.equipment.get(built.ammoItem);
    const keep = misc.get('AmmoConsumption', 'AmmoPreservationChance') + (ammo?.ammoType ? misc.get('AmmoConsumption', 'AmmoPreservationChance', { ammoType: ammo.ammoType }) : 0);
    add(built.ammoItem, events.playerTurns * (1 - Math.min(1, Math.max(0, keep))));
  }
  if (built.runes.length > 0) {
    const keep = Math.min(1, Math.max(0, misc.get('MagicSpell', 'RunePreservationChance') + misc.get('MagicSpell', 'RunePreservationChance', { element: built.player.element })));
    for (const rune of built.runes) {
      add(rune.item, events.playerTurns * (1 - keep) * Math.max(1, rune.quantity + Math.trunc(misc.get('MagicSpell', 'FlatRuneCost', { rune: rune.item }))));
    }
  }
  if (setup.food) add(setup.food, events.food);
  return used;
}

/** Expected rates for a whole encounter (one enemy or a dungeon run). */
export function estimate(context: FightContext, setup: Setup, encounter: Encounter): Estimate {
  const data = context.data;
  const lineup = encounter.kind === 'enemy' ? [{ enemy: encounter.enemy, count: 1 }]
    : data.dungeonLineup(encounter.dungeon).flatMap(({ enemy, count }) => {
      const def = data.enemies.get(enemy);
      return def ? [{ enemy: def, count }] : [];
    });
  let ms = 0;
  let damage = 0;
  let biggest = 0;
  let maxHp = 0;
  let gold = 0;
  let kills = 0;
  const perRun: Events = { playerTurns: 0, enemyTurns: 0, hitsTaken: 0, kills: 0, food: 0 };
  let prayerPerRun = 0;
  const xp: Record<string, number> = {};
  const problems = new Set<string>();
  let firstBuilt: BuiltFight | null = null;
  for (const { enemy, count } of lineup) {
    const kill = estimateKill(context, setup, enemy);
    firstBuilt ??= kill.built;
    for (const problem of kill.problems) problems.add(problem);
    const misc = kill.built.misc;
    const spawn = Math.max(250, RESPAWN_MS * (1 + misc.any('CombatAction', 'PercentSpawnInterval')) + misc.any('CombatAction', 'FlatSpawnInterval'));
    ms += count * (kill.killMs + spawn);
    kills += count;
    damage += count * kill.damageTaken;
    perRun.playerTurns += count * kill.playerTurns;
    perRun.enemyTurns += count * kill.enemyTurns;
    perRun.hitsTaken += count * kill.hitsTaken;
    biggest = Math.max(biggest, kill.biggestHit);
    maxHp = kill.playerMaxHp;
    const keep = Math.min(1, Math.max(0, misc.any('Prayer', 'CostPreservationChance')));
    const flat = misc.any('Prayer', 'FlatPrayerCost');
    for (const prayer of setup.prayers) {
      const def = data.prayers.get(prayer);
      if (!def) continue;
      const turns = def.paidOn === 'Enemy' ? kill.enemyTurns : kill.playerTurns;
      prayerPerRun += count * turns * (1 - keep) * Math.max(1, Math.trunc(def.cost + flat));
    }
    for (const [skill, amount] of Object.entries(kill.xp)) {
      if (skill === 'Slayer' && encounter.kind === 'dungeon') continue;
      xp[skill] = (xp[skill] ?? 0) + count * amount;
    }
    if (encounter.kind === 'enemy') gold += dropsValue(data, expectedDrops(enemy.drops, misc));
  }
  perRun.kills = kills;
  if (encounter.kind === 'dungeon' && encounter.dungeon.rewards) gold += dropsValue(data, expectedDrops(encounter.dungeon.rewards, firstBuilt?.misc ?? null));
  const runsPerHour = Number.isFinite(ms) && ms > 0 ? 3_600_000 / ms : 0;
  const threshold = firstBuilt ? autoEatRules(firstBuilt).threshold : 0.25;
  const hpAtAutoEat = Math.round(threshold * maxHp);
  const heal = firstBuilt ? healPerFood(context, firstBuilt, setup) : 0;
  const damagePerHour = damage * runsPerHour;
  const foodPerHour = heal > 0 ? damagePerHour / heal : 0;
  perRun.food = runsPerHour > 0 ? foodPerHour / runsPerHour : 0;
  const usedPerRun = firstBuilt ? itemsUsed(context, firstBuilt, setup, perRun) : {};
  const usedPerHour = Object.fromEntries(Object.entries(usedPerRun).map(([item, count]) => [item, count * runsPerHour]));
  let usedGp = 0;
  for (const [item, count] of Object.entries(usedPerHour)) usedGp += count * (data.sellPrices.get(item) ?? 0);
  // With food, the danger is one hit from just above the auto-eat point; without, running out of HP.
  const safe = problems.size === 0 && biggest <= hpAtAutoEat && (heal > 0 || damagePerHour * 2 < maxHp);
  const dropsGp = gold * runsPerHour;
  return {
    msPerRun: ms,
    runsPerHour,
    killsPerHour: kills * runsPerHour,
    xpPerHour: Object.fromEntries(Object.entries(xp).map(([skill, amount]) => [skill, amount * runsPerHour])),
    gpPerHour: dropsGp - usedGp,
    dropsGpPerHour: dropsGp,
    damagePerHour,
    foodPerHour,
    prayerPointsPerHour: prayerPerRun * runsPerHour,
    usedPerHour,
    playerTurnsPerHour: perRun.playerTurns * runsPerHour,
    enemyTurnsPerHour: perRun.enemyTurns * runsPerHour,
    hitsTakenPerHour: perRun.hitsTaken * runsPerHour,
    biggestHit: biggest,
    hpAtAutoEat,
    safe,
    problems: [...problems],
  };
}

export interface Rates { runsPerHour: number; gpPerHour: number; xpPerHour: Record<string, number> }

/** The rate a goal measures: runs, XP in one skill (or all of them), or gold. */
export function goalValue(rates: Rates, goal: Goal): number {
  if (goal.kind === 'runs') return rates.runsPerHour;
  if (goal.kind === 'gp') return rates.gpPerHour;
  if (goal.skill === 'All') return Object.values(rates.xpPerHour).reduce((sum, value) => sum + value, 0);
  return rates.xpPerHour[goal.skill] ?? 0;
}

export type Preference = 'fastest' | 'food' | 'prayer';

/** The number a search maximises: the goal's rate, cut hard when the loadout could die, nudged by a preference. */
export function score(result: Estimate, goal: Goal, prefer: Preference = 'fastest'): number {
  if (result.problems.length > 0) return -1e12;
  let value = goalValue(result, goal);
  if (prefer === 'food') value *= 1 - 0.15 * Math.min(1, result.foodPerHour / 300);
  if (prefer === 'prayer') value *= 1 - 0.15 * Math.min(1, result.prayerPointsPerHour / 3000);
  return result.safe ? value : value * 1e-3 - 1e6;
}
