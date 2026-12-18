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
  /** Most hitpoints: a hit only counts for single-hit tasks if the enemy has that much left. */
  hp: number;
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
  /**
   * Hitpoints healed by lifesteal: its share of the damage dealt, but no more than the damage taken, since it
   * cannot heal past full health.
   */
  stealPerHour: number;
  /** Your damage the enemy's ward soaks up, for tasks to have it negated. */
  wardPerHour: number;
  /** Landed hits, and the damage one deals, for big-hit tasks. */
  landedPerHour: number;
  hit: HitSpread;
  xpPerHour: Record<string, number>;
  /** With one of `CombatRates.suggestions` made to a loadout, rather than one of your own loadouts as it is. */
  suggested?: boolean;
  /**
   * Effects put on the enemy, by effect, per hour: how often and the damage they deal. Only on fights that were
   * simulated for effect tasks: for loadouts that apply one, the likeliest quickest in each enemy level range.
   */
  effects?: Record<string, { applied: number; damage: number }>;
}

/**
 * A change to one of your loadouts for tasks none of them can do as they are: a weapon for a stance they lack,
 * prayers that add up to a cost theirs fall short of, or an item that gives lifesteal or puts an effect on enemies.
 */
export interface LoadoutSuggestion {
  kind: 'stance' | 'prayers' | 'lifesteal' | 'effect' | 'light' | 'hit';
  /**
   * The stance it opens, the prayers' total cost, the lifesteal it gives (a fraction of damage dealt), the effect
   * it puts on enemies, the light the loadout has with it, or the single-hit damage it was compared on.
   */
  need: string;
  style: string;
  /** The weapon or item to put in; null for prayers and light (which can be several items). */
  item: string | null;
  /** The weapon, the item, or the prayers or light items joined with " + ". */
  name: string;
  owned: boolean;
  /** How to get it (the bank, a shop, a recipe, a drop), and roughly how long; 0 when owned. */
  how: string;
  hours: number;
  /** Your loadout it goes into, and the title its fights carry with the change made. */
  base: string;
  loadout: string;
  /** The enemy changes were compared on, and kills per hour there with the change and without it. */
  reference: string;
  killsPerHour: number;
  baseKillsPerHour: number;
  /**
   * On the reference enemy, per hour: hitpoints stolen, the effect's applications or damage (see `measure`), or
   * hits of at least `need` damage (and `basePerHour` of them with your loadouts as they are).
   */
  perHour?: number;
  basePerHour?: number;
  /** For single hits: the stance, and the special attack that lands the big hits, if not the normal attack. */
  stance?: string;
  attack?: string | null;
  measure?: 'applied' | 'damage';
  /** For light: the dark area it is made for, and that area's darkness. */
  where?: string;
  darkness?: number;
  /** True when the fight it is compared on is still not safe with the change. */
  unsafe?: boolean;
}

/** A prayer cost tasks ask for that no prayers you can use add up to, and the Prayer level that opens a set that does. */
export interface PrayerCostTarget {
  cost: number;
  level: number | null;
  prayers: string[];
}

/**
 * The damage one landed hit deals: the normal attack's range before crits, and the multiplier from the enemy's
 * resistance and damage taken. With special attacks, `attacks` splits landed hits between the normal attack and
 * each special's hits, each with its own range.
 */
export interface HitSpread {
  low: number;
  high: number;
  multiplier: number;
  crit: number;
  critMultiplier: number;
  attacks?: { name: string | null; share: number; low: number; high: number }[];
}

/** A single-hit task none of your fights reaches yet, and what it would take with a weapon you own. */
export interface HitReach {
  stance: string;
  minLevel: number | null;
  maxLevel: number | null;
  damage: number;
  /** The skill whose level raises your max hit in this style. */
  skill: string;
  /** Your level in `skill` now. */
  current: number;
  /** The level at which `weapon` reaches `damage`; null when not even the highest level does. */
  level: number | null;
  /** The hardest hit `weapon` lands at that level (at the highest level when `level` is null). */
  hardest: number;
  weapon: string;
  /** The special attack that lands it, if not the normal attack. */
  attack: string | null;
  /**
   * When no weapon you own gets there: the weapon you could get that does at the lowest level (`level`), or failing
   * that the one that hits hardest at the highest level (`level` null, `hardest` its hit), the levels it needs to
   * wield, and how to get it.
   */
  stronger?: { weapon: string; attack: string | null; level: number | null; hardest: number; needs: string | null; how: string };
}

export interface CombatRates {
  enemies: EnemyFacts[];
  fights: FightRate[];
  /** Every loadout the rates used, with its style and the stances its weapon allows. */
  loadouts: { title: string; style: string; stances: string[]; prayerCost: number }[];
  /** Weapon types that fight in each stance. */
  stanceWeapons: Record<string, string[]>;
  suggestions: LoadoutSuggestion[];
  /** The highest total cost the prayers you can use reach in your prayer slots. */
  prayerReach: number;
  prayerTargets: PrayerCostTarget[];
  /** What it would take to reach the single-hit tasks your fights fall short of. */
  hitReach?: HitReach[];
}

export interface CombatTaskTime {
  seconds: number | null;
  blocked: string | null;
  note: string | null;
}

const COUNT_GOALS: Record<string, (fight: FightRate, data: Record<string, unknown>, enemy: EnemyFacts) => number> = {
  CombatKillEnemy: (fight) => fight.killsPerHour,
  CombatDamageEnemy: (fight) => fight.damagePerHour,
  CombatEvadeAttacks: (fight) => fight.evadesPerHour,
  SpendPrayerCurrency: (fight) => fight.prayerPerHour,
  CombatHealFromAutoEat: (fight) => fight.healPerHour,
  CombatStealHitpoints: (fight) => fight.stealPerHour,
  CombatApplyEffect: (fight, data) => fight.effects?.[shortId(data.Effect)]?.applied ?? 0,
  CombatDamageDealtByEffect: (fight, data) => fight.effects?.[shortId(data.CombatEffect)]?.damage ?? 0,
  CombatDamageNegatedByWard: (fight) => fight.wardPerHour,
  CombatSingleHitDamage: (fight, data, enemy) =>
    fight.landedPerHour * chanceAtLeast(fight.hit, num(data.MinDamage)) * withHpLeft(fight, enemy, num(data.MinDamage)),
};

/**
 * The share of a fight's hits that land while the enemy still has `damage` hitpoints: the game counts only damage
 * actually dealt, so a big hit on an enemy nearly dead falls short.
 */
export function withHpLeft(fight: FightRate, enemy: EnemyFacts, damage: number): number {
  if (enemy.hp < damage) return 0;
  const hits = fight.killsPerHour > 0 ? fight.landedPerHour / fight.killsPerHour : 0;
  if (!(hits > 1)) return 1;
  const perHit = enemy.hp / hits;
  return Math.min(1, (Math.floor((enemy.hp - damage) / perHit) + 1) / hits);
}

/** Whether this goal type is one the combat rates can time. */
export const isCombatGoal = (type: string) => type in COUNT_GOALS || type === 'CombatKillEnemyTime';

const shortId = (value: unknown) => (typeof value === 'string' ? value.slice(value.lastIndexOf(':') + 1) : '');
const num = (value: unknown, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
/** The highest level a combat skill reaches. */
export const MAX_COMBAT_LEVEL = 120;

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {});
const within = (value: number, min: unknown, max: unknown) =>
  (typeof min !== 'number' || value >= min) && (typeof max !== 'number' || value <= max);

/** The chance one landed hit deals at least `damage`, for damage spread evenly over each attack's range. */
export function chanceAtLeast(hit: HitSpread, damage: number): number {
  if (!(hit.multiplier > 0) || damage <= 1) return 1;
  const atLeast = (low: number, high: number, raw: number) =>
    (high <= low ? (high >= raw ? 1 : 0) : Math.min(1, Math.max(0, (high - raw) / (high - low))));
  const one = (low: number, high: number) => (1 - hit.crit) * atLeast(low, high, damage / hit.multiplier)
    + hit.crit * atLeast(low, high, damage / (hit.multiplier * hit.critMultiplier));
  const attacks = hit.attacks ?? [{ name: null, share: 1, low: hit.low, high: hit.high }];
  return attacks.reduce((sum, attack) => sum + attack.share * one(attack.low, attack.high), 0);
}

/** The hardest hit a fight can land, and the special attack that lands it (null for the normal attack). */
export function hardestHit(hit: HitSpread): { damage: number; attack: string | null } {
  const crit = hit.crit > 0 ? hit.critMultiplier : 1;
  const attacks = hit.attacks ?? [{ name: null, share: 1, low: hit.low, high: hit.high }];
  return attacks.reduce<{ damage: number; attack: string | null }>((best, attack) =>
    (attack.share > 0 && attack.high * hit.multiplier * crit > best.damage ? { damage: attack.high * hit.multiplier * crit, attack: attack.name } : best),
  { damage: 0, attack: null });
}

/** A single-hit task's stance, enemy level range and damage, when those are all it asks for. */
export function singleHitTarget(data: Record<string, unknown>): { stance: string; minLevel: number | null; maxLevel: number | null; damage: number } | null {
  let stance = shortId(data.PlayerStance);
  let minLevel: number | null = null;
  let maxLevel: number | null = null;
  for (const condition of Array.isArray(data.Conditions) ? data.Conditions.map(record) : []) {
    const conditionData = record(condition.Data);
    const type = shortId(condition.Type);
    if (type === 'EnemyCombatLevelCondition') {
      minLevel = typeof conditionData.MinCombatLevel === 'number' ? conditionData.MinCombatLevel : null;
      maxLevel = typeof conditionData.MaxCombatLevel === 'number' ? conditionData.MaxCombatLevel : null;
    } else if (type === 'CharacterUsingStance' && record(conditionData.Component).Component === 'Player') {
      stance = shortId(conditionData.Stance);
    } else {
      return null;
    }
  }
  if (!stance || shortId(data.Enemy) || shortId(data.PlayerCombatStyle)) return null;
  return { stance, minLevel, maxLevel, damage: num(data.MinDamage) };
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
    const change = fight.suggested ? rates.suggestions.find((entry) => entry.loadout === fight.loadout) : undefined;
    if (change && !change.owned) return change.kind === 'light' ? `get the light first: ${change.how}` : `get a ${change.name} first: ${lowerFirst(change.how)}`;
    if (!facts.unlocked) return `${facts.where ?? facts.name} is locked`;
    return fight.safe ? null : 'not safe with your loadouts yet';
  };

  // Your own loadouts first; a weapon suggested for a stance they lack only when none of them can do the task.
  // Light you already own counts as your own loadout: it is only fought in dark areas, where it does better.
  // So does a weapon you own suggested for single hits, for those tasks.
  const ownLight = new Set(rates.suggestions.filter((change) => change.owned
    && (change.kind === 'light' || (change.kind === 'hit' && type === 'CombatSingleHitDamage'))).map((change) => change.loadout));
  const own = fitting.filter((fight) => !fight.suggested || ownLight.has(fight.loadout));
  const suggested = fitting.filter((fight) => fight.suggested && !ownLight.has(fight.loadout));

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
      const rate = perHour(fight, data, rates.enemies[fight.enemy]);
      if (!(rate > 0)) continue;
      if (!best || rank(fight) > rank(best.fight) || (rank(fight) === rank(best.fight) && rate > best.rate)) best = { fight, rate };
    }
    return best;
  };
  const best = fastest(own) ?? fastest(suggested);
  if (!best) {
    if (type === 'CombatSingleHitDamage') {
      const need = num(data.MinDamage);
      const hardest = Math.max(...fitting.map((fight) => hardestHit(fight.hit).damage));
      const most = Math.max(...fitting.map((fight) => rates.enemies[fight.enemy].hp));
      if (hardest >= need && most < need) {
        return { seconds: null, blocked: `a hit counts only up to the hitpoints the enemy has left, and none you can fight here has ${need.toLocaleString('en-US')}`, note: null };
      }
      const short = `your hardest hits reach about ${Math.floor(hardest).toLocaleString('en-US')}; it needs ${need.toLocaleString('en-US')}`;
      const target = singleHitTarget(data);
      const reach = target && rates.hitReach?.find((entry) => entry.stance === target.stance && entry.minLevel === target.minLevel
        && entry.maxLevel === target.maxLevel && entry.damage === target.damage);
      if (!reach) return { seconds: null, blocked: short, note: null };
      const weapon = reach.attack ? `${reach.weapon}'s ${reach.attack}` : `the ${reach.weapon}`;
      const what = reach.attack ? `the ${weapon}` : weapon;
      if (reach.level !== null && reach.level <= reach.current) {
        return { seconds: null, blocked: `${short}: ${what} in your bank already gets there, in a loadout that uses ${target.stance}`, note: null };
      }
      if (reach.level === null) {
        const most = `${short}. Even at ${reach.skill} ${MAX_COMBAT_LEVEL}, ${what} reaches only about ${Math.floor(reach.hardest).toLocaleString('en-US')}`;
        const other = reach.stronger;
        if (!other) return { seconds: null, blocked: `${most}: it needs stronger gear`, note: null };
        const named = other.attack ? `the ${other.weapon}'s ${other.attack}` : `a ${other.weapon}`;
        const needs = other.needs ? ` (needs ${other.needs})` : '';
        if (other.level === null) {
          return {
            seconds: null,
            blocked: `${most}, and the strongest weapon you could get, ${named}${needs}, about ${Math.floor(other.hardest).toLocaleString('en-US')}: `
              + 'it needs stronger armour and bonuses as well',
            note: null,
          };
        }
        return {
          seconds: null,
          blocked: `${most}. ${named.charAt(0).toUpperCase()}${named.slice(1)}${needs} gets there at ${reach.skill} ${other.level}: ${lowerFirst(other.how)}`,
          note: null,
        };
      }
      return { seconds: null, blocked: `${short}: ${reach.skill} ${reach.level} gets there with ${what}`, note: null };
    }
    if (type === 'CombatStealHitpoints') return { seconds: null, blocked: 'none of your loadouts has lifesteal, and no item you can get now gives any', note: null };
    if (type === 'CombatApplyEffect') return { seconds: null, blocked: `none of your loadouts applies ${shortId(data.Effect)}, and no item you can get now does`, note: null };
    if (type === 'CombatDamageDealtByEffect') return { seconds: null, blocked: `none of your loadouts deals ${shortId(data.CombatEffect)} damage, and no item you can get now does`, note: null };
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
    const blocked = `needs prayers costing ${minCost} or more in all; ${rates.prayerReach > most
      ? `the most yours reach together is ${rates.prayerReach}` : `your loadouts' come to ${most}`}`;
    const target = rates.prayerTargets.find((entry) => entry.cost === minCost);
    if (!target) return { seconds: null, blocked, note: null };
    return { seconds: null, blocked: target.level === null ? `${blocked}, and no Prayer level alone opens more`
      : `${blocked}. Prayer level ${target.level} opens ${target.prayers.join(' + ')}`, note: null };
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
