// Times for the Mastery Guild's combat tasks, worked out from fight rates that the combat simulator produces
// (combat/guild-rates.ts runs in the combat worker). This file only reads those rates, so the guild page can
// use it without loading the simulator.

/** What a combat task can ask about an enemy. */
export interface EnemyFacts {
  id: string;
  name: string;
  /** Combat level in the enemy's own style: the style's level ratios, rounded down. */
  level: number;
  style: string;
  armour: number;
  ward: number;
  /** Fought in a combat area, so it can be killed over and over; otherwise only in a dungeon. */
  inArea: boolean;
  unlocked: boolean;
  /** The area or dungeon it is fought in. */
  where: string | null;
  /** Why none of the loadouts can fight it (too dark, cannot damage it), when none can. */
  problem: string | null;
}

/** One of the player's own loadouts, in one stance, against one enemy: one it can damage, safe or not. */
export interface FightRate {
  /** Index into `CombatRates.enemies`. */
  enemy: number;
  loadout: string;
  style: string;
  stance: string;
  /** Whether the simulator expects you to survive it (the whole dungeon, for dungeon enemies). */
  safe: boolean;
  /** Sum of the base costs of the loadout's prayers. */
  prayerCost: number;
  /** One kill, without the respawn. */
  killMs: number;
  /** Repeated kills, respawns included; for an enemy only fought in a dungeon, its kills over dungeon runs. */
  killsPerHour: number;
  damagePerHour: number;
  evadesPerHour: number;
  /** Prayer points at the prayers' base cost. */
  prayerPerHour: number;
  /** Healing from auto-eat, which matches the damage taken while there is food. */
  healPerHour: number;
  /** Landed normal hits, and the damage range one deals, for big-hit tasks. */
  landedPerHour: number;
  hit: { low: number; high: number; multiplier: number; crit: number; critMultiplier: number };
  xpPerHour: Record<string, number>;
  /** With a weapon suggested for a stance none of your loadouts has, rather than one of your own loadouts. */
  suggested?: boolean;
}

/** The weapon to get for a stance none of your loadouts can use, and the loadout it makes. */
export interface WeaponSuggestion {
  stance: string;
  style: string;
  item: string;
  name: string;
  owned: boolean;
  /** How to get it (the bank, a shop, a recipe, a drop), and roughly how long; 0 when owned. */
  how: string;
  hours: number;
  /** Your loadout of that style it goes into, and the title its fights carry with the weapon in. */
  base: string;
  loadout: string;
  /** The enemy weapons were compared on, and kills per hour there with it and with your own loadout. */
  reference: string;
  killsPerHour: number;
  baseKillsPerHour: number;
}

export interface CombatRates {
  enemies: EnemyFacts[];
  fights: FightRate[];
  /** Every loadout the rates used, with its style and the stances its weapon allows. */
  loadouts: { title: string; style: string; stances: string[]; prayerCost: number }[];
  /** Weapon types that fight in each stance. */
  stanceWeapons: Record<string, string[]>;
  suggestions: WeaponSuggestion[];
}

export interface CombatTaskTime {
  seconds: number | null;
  blocked: string | null;
  note: string | null;
}

const COUNT_GOALS: Record<string, (fight: FightRate, data: Record<string, unknown>) => number> = {
  CombatKillEnemy: (fight) => fight.killsPerHour,
  CombatDamageEnemy: (fight) => fight.damagePerHour,
  CombatEvadeAttacks: (fight) => fight.evadesPerHour,
  SpendPrayerCurrency: (fight) => fight.prayerPerHour,
  CombatHealFromAutoEat: (fight) => fight.healPerHour,
  CombatSingleHitDamage: (fight, data) => fight.landedPerHour * chanceAtLeast(fight.hit, num(data.MinDamage)),
};

/** Whether this goal type is one the combat rates can time. */
export const isCombatGoal = (type: string) => type in COUNT_GOALS || type === 'CombatKillEnemyTime';

const shortId = (value: unknown) => (typeof value === 'string' ? value.slice(value.lastIndexOf(':') + 1) : '');
const num = (value: unknown, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {});
const within = (value: number, min: unknown, max: unknown) =>
  (typeof min !== 'number' || value >= min) && (typeof max !== 'number' || value <= max);

/** The chance one landed hit deals at least `damage`, for damage spread evenly between `low` and `high`. */
export function chanceAtLeast(hit: FightRate['hit'], damage: number): number {
  const atLeast = (raw: number) => (hit.high <= hit.low ? (hit.high >= raw ? 1 : 0) : Math.min(1, Math.max(0, (hit.high - raw) / (hit.high - hit.low))));
  if (!(hit.multiplier > 0) || damage <= 1) return 1;
  return (1 - hit.crit) * atLeast(damage / hit.multiplier) + hit.crit * atLeast(damage / (hit.multiplier * hit.critMultiplier));
}

const formatTime = (ms: number) => {
  const seconds = Math.round(ms / 1000);
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`;
  return seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds} s`;
};

/**
 * How long a combat task takes with the player's own loadouts: the fight among those its goal and
 * conditions allow that gets there soonest. Null when the goal or one of its conditions is not modelled.
 */
export function combatTaskTime(rates: CombatRates, type: string, data: Record<string, unknown>, remaining: number): CombatTaskTime | null {
  if (!isCombatGoal(type)) return null;
  const conditions = Array.isArray(data.Conditions) ? data.Conditions.map(record) : [];
  const wantedEnemy = shortId(data.Enemy);
  const wantedStyle = shortId(data.PlayerCombatStyle);
  const wantedStance = shortId(data.PlayerStance);
  let slayer = false;
  const enemyTests: ((facts: EnemyFacts) => boolean)[] = [];
  const fightTests: ((fight: FightRate) => boolean)[] = [];
  if (wantedEnemy) enemyTests.push((facts) => facts.id === wantedEnemy);
  if (wantedStyle) fightTests.push((fight) => fight.style === wantedStyle);
  if (wantedStance) fightTests.push((fight) => fight.stance === wantedStance);
  for (const condition of conditions) {
    const conditionData = record(condition.Data);
    const about = record(conditionData.Component).Component;
    switch (shortId(condition.Type)) {
      case 'EnemyCombatLevelCondition':
        enemyTests.push((facts) => within(facts.level, conditionData.MinCombatLevel, conditionData.MaxCombatLevel));
        break;
      case 'CharacterUsingCombatStyle': {
        const style = shortId(conditionData.Style);
        if (about === 'Player') fightTests.push((fight) => fight.style === style);
        else enemyTests.push((facts) => facts.style === style);
        break;
      }
      case 'CharacterUsingStance': {
        const stance = shortId(conditionData.Stance);
        if (about === 'Player') fightTests.push((fight) => fight.stance === stance);
        else return null;
        break;
      }
      case 'CharacterHasArmour':
        enemyTests.push((facts) => within(facts.armour, conditionData.MinArmour, conditionData.MaxArmour));
        break;
      case 'CharacterHasWard':
        enemyTests.push((facts) => within(facts.ward, conditionData.MinWard, conditionData.MaxWard));
        break;
      case 'TotalPrayerCostActive':
        fightTests.push((fight) => within(fight.prayerCost, conditionData.MinBaseTotalCost, conditionData.MaxBaseTotalCost));
        break;
      case 'FightingSlayerTask':
        slayer = true;
        break;
      default:
        return null;
    }
  }
  const enemies = rates.enemies.map((facts) => enemyTests.every((test) => test(facts)));
  if (!enemies.some(Boolean)) return { seconds: null, blocked: null, note: 'no enemy fits' };
  const fitting = rates.fights.filter((fight) => enemies[fight.enemy] && fightTests.every((test) => test(fight)));
  if (fitting.length === 0) return missing(rates, data, conditions, rates.enemies.filter((_facts, index) => enemies[index]));
  const where = (fight: FightRate) => {
    const facts = rates.enemies[fight.enemy];
    return facts.inArea ? facts.name : `${facts.name} in ${facts.where ?? 'its dungeon'} runs`;
  };
  const label = (fight: FightRate) => [where(fight), fight.loadout, fight.stance, slayer ? 'on a Slayer task' : null].filter(Boolean).join(', ');
  // Open and safe first, then open, then safe; the best rate within each.
  const rank = (fight: FightRate) => (rates.enemies[fight.enemy].unlocked ? 2 : 0) + (fight.safe ? 1 : 0);
  const blockedBy = (fight: FightRate) => {
    const facts = rates.enemies[fight.enemy];
    const weapon = fight.suggested ? rates.suggestions.find((entry) => entry.loadout === fight.loadout) : undefined;
    if (weapon && !weapon.owned) return `get a ${weapon.name} first: ${lowerFirst(weapon.how)}`;
    if (!facts.unlocked) return `${facts.where ?? facts.name} is locked`;
    return fight.safe ? null : 'not safe with your loadouts yet';
  };

  // Your own loadouts first; a weapon suggested for a stance they lack only when none of them can do the task.
  const own = fitting.filter((fight) => !fight.suggested);
  const suggested = fitting.filter((fight) => fight.suggested);

  if (type === 'CombatKillEnemyTime') {
    const limit = num(data.TimeMS);
    const quickest = (fights: FightRate[]) => fights.reduce<FightRate | null>((top, fight) =>
      (!top || rank(fight) > rank(top) || (rank(fight) === rank(top) && fight.killMs < top.killMs) ? fight : top), null);
    const fast = (fight: FightRate | null) => fight && (limit <= 0 || fight.killMs <= limit) ? fight : null;
    const best = fast(quickest(own)) ?? fast(quickest(suggested));
    if (best) return { seconds: best.killMs / 1000, blocked: blockedBy(best), note: label(best) };
    const closest = quickest(fitting)!;
    return { seconds: null, blocked: `your quickest kill takes about ${formatTime(closest.killMs)}; it needs under ${formatTime(limit)}`, note: closest.loadout };
  }

  const perHour = COUNT_GOALS[type];
  const fastest = (fights: FightRate[]) => {
    let best: { fight: FightRate; rate: number } | null = null;
    for (const fight of fights) {
      const rate = perHour(fight, data);
      if (!(rate > 0)) continue;
      if (!best || rank(fight) > rank(best.fight) || (rank(fight) === rank(best.fight) && rate > best.rate)) best = { fight, rate };
    }
    return best;
  };
  const best = fastest(own) ?? fastest(suggested);
  if (!best) {
    if (type === 'CombatSingleHitDamage') {
      const hardest = Math.max(...fitting.map((fight) => fight.hit.high * fight.hit.multiplier * (fight.hit.crit > 0 ? fight.hit.critMultiplier : 1)));
      return { seconds: null, blocked: `your hardest hits reach about ${Math.floor(hardest).toLocaleString('en-US')}; it needs ${num(data.MinDamage).toLocaleString('en-US')}`, note: null };
    }
    const dungeon = fitting.every((fight) => !rates.enemies[fight.enemy].inArea);
    return { seconds: null, blocked: null, note: dungeon ? 'only fought in dungeons, which this does not count' : 'your loadouts do not get there' };
  }
  return { seconds: remaining / best.rate * 3600, blocked: blockedBy(best.fight), note: label(best.fight) };
}

/** Why no loadout fits a task: the style or stance it asks for, and what would give it. */
function missing(rates: CombatRates, data: Record<string, unknown>, conditions: Record<string, unknown>[], fitting: EnemyFacts[]): CombatTaskTime {
  const player = conditions.map((condition) => record(condition.Data)).filter((conditionData) => record(conditionData.Component).Component === 'Player');
  const stance = shortId(data.PlayerStance) || shortId(player.find((conditionData) => conditionData.Stance)?.Stance);
  const style = shortId(data.PlayerCombatStyle) || shortId(player.find((conditionData) => conditionData.Style)?.Style);
  if (stance && !rates.loadouts.some((loadout) => loadout.stances.includes(stance))) {
    const weapons = rates.stanceWeapons[stance] ?? [];
    return { seconds: null, blocked: `none of your loadouts can use ${stance}${weapons.length ? `: needs a ${listOr(weapons)}` : ''}`, note: null };
  }
  if (style && !rates.loadouts.some((loadout) => loadout.style === style)) return { seconds: null, blocked: `you have no ${style} loadout`, note: null };
  const prayer = conditions.find((condition) => shortId(condition.Type) === 'TotalPrayerCostActive');
  const minCost = num(record(prayer?.Data).MinBaseTotalCost);
  if (prayer && !rates.loadouts.some((loadout) => loadout.prayerCost >= minCost)) {
    const most = Math.max(0, ...rates.loadouts.map((loadout) => loadout.prayerCost));
    return { seconds: null, blocked: `needs prayers costing ${minCost} or more in all; your loadouts' come to ${most}`, note: null };
  }
  const problem = fitting.find((facts) => facts.problem)?.problem;
  return { seconds: null, blocked: problem ?? null, note: problem ? null : 'none of your loadouts can fight these enemies' };
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

const listOr = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`);

/** The best XP per hour for a combat skill among safe fights in open areas, for level tasks. */
export function combatXpRate(rates: CombatRates, skill: string): { xpPerHour: number; name: string } | null {
  let best: { xpPerHour: number; name: string } | null = null;
  for (const fight of rates.fights) {
    const facts = rates.enemies[fight.enemy];
    const xpPerHour = fight.xpPerHour[skill] ?? 0;
    // Levels train on your own loadouts; a suggested weapon is only there for tasks that ask for its stance.
    if (fight.suggested || !fight.safe || !facts.unlocked || !facts.inArea || !(xpPerHour > (best?.xpPerHour ?? 0))) continue;
    best = { xpPerHour, name: `${facts.name}, ${fight.loadout}` };
  }
  return best;
}
