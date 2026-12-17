// Fight-by-fight simulation: every turn, hit roll, special attack, effect, auto-eat and respawn, repeated until
// the averages settle. Turn order, hit and damage rules are in fighter.ts; this file runs the clock.

import { short, type AreaDef, type AttackDef, type CombatData, type DamagePart, type EffectApplication, type EffectDef, type EnemyDef } from './data.ts';
import {
  buildFight, conditionsHold, damageTakenFromAttacks, derive, hitChance, isImmune, resistance, xpMultiplier,
  type BuiltFight, type Derived, type FightContext, type FighterBase, type Setup,
} from './fighter.ts';
import { addDrops, dropsValue, emptyDrops, expectedDrops, type Drops } from './loot.ts';

export const RESPAWN_MS = 3000;
const FIGHT_CAP_MS = 30 * 60 * 1000;

export type Encounter = { kind: 'enemy'; enemy: EnemyDef } | { kind: 'dungeon'; dungeon: AreaDef };

export interface SimOptions {
  /** Stop after this much fight time (ms) or this many runs, whichever comes first. */
  maxMs?: number;
  maxRuns?: number;
  seed?: number;
  /** Food in stock; the simulation stops eating when it runs out. */
  foodStock?: number;
}

export interface SimSummary {
  runs: number;
  kills: number;
  simulatedHours: number;
  runsPerHour: number;
  killsPerHour: number;
  /** Average time per run, respawns included. */
  secondsPerRun: number;
  /** Average fight time per kill, without respawn. */
  killSeconds: number;
  hitChance: number;
  enemyHitChance: number;
  minHit: number;
  maxHit: number;
  enemyMaxHit: number;
  biggestHit: number;
  biggestHitBy: string;
  maxHp: number;
  hpAtAutoEat: number;
  damageTakenPerHour: number;
  /** Where the damage you take comes from, per hour: an enemy's attacks, poison, … */
  damageBySource: Record<string, number>;
  foodPerHour: number;
  healPerFood: number;
  deathsPerHour: number;
  prayerPointsPerHour: number;
  xpPerHour: Record<string, number>;
  /** Items used per hour: food, potions, ammo, runes, lantern charges… */
  usedPerHour: Record<string, number>;
  /** Effects you put on the enemy per hour (stuns, bleeds, poisons…), by effect, and the damage those that hurt deal. */
  appliedPerHour: Record<string, number>;
  effectDamagePerHour: Record<string, number>;
  /** Your damage an enemy's ward soaked up, per hour. */
  wardNegatedPerHour: number;
  /** Hitpoints you healed by lifesteal, per hour: at least 1 for each time you deal damage, up to what you had lost. */
  stolenPerHour: number;
  slayerCoinsPerHour: number;
  dropsPerHour: Record<string, number>;
  gpPerHour: number;
  dropsGpPerHour: number;
  problems: string[];
  unsimulated: string[];
  timedOut: boolean;
}

// Small, fast, seedable random numbers so two runs of the same fight agree.
function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface TimedEffect { def: EffectDef; turns: number; stacks: number; attacks: number }
/** Damage over time: `perProc` is each stack's damage before the target's defences, which apply on every tick. */
interface Dot { def: EffectDef; nextAt: number; left: number; perProc: number; stacks: number; source: Fighter }

class Fighter {
  stats!: Derived;
  dirty = true;
  hp = 0;
  ward = 0;
  armourBroken = false;
  next = 0;
  stun: { def: EffectDef; turns: number } | null = null;
  timed = new Map<string, TimedEffect>();
  dots = new Map<string, Dot>();
  lastDealt = 0;
  attacksThisFight = 0;
  landedThisFight = 0;

  constructor(public base: FighterBase, private readonly data: CombatData) {
    this.refresh();
    this.hp = this.stats.maxHp;
  }

  get isPlayer() { return this.base.isPlayer; }

  refresh() {
    if (!this.dirty) return this.stats;
    const temporary = [];
    for (const effect of this.timed.values()) {
      const multiplier = effect.def.kind === 'TurnCounting' || effect.def.kind === 'AttackCounting' || effect.def.kind === 'EndOfTurnHealing' ? 1 : effect.stacks;
      for (const bonus of effect.def.block.bonuses) temporary.push({ bonus, multiplier });
    }
    if (this.stun) for (const bonus of this.stun.def.block.bonuses) temporary.push({ bonus, multiplier: 1 });
    this.stats = derive(this.base, this.data, temporary);
    this.dirty = false;
    return this.stats;
  }

  resetForFight(keepHp: boolean) {
    this.timed.clear();
    this.dots.clear();
    this.stun = null;
    this.dirty = true;
    this.refresh();
    if (!keepHp) this.hp = this.stats.maxHp;
    this.hp = Math.min(this.hp, this.stats.maxHp);
    this.ward = this.stats.maxWard;
    this.armourBroken = false;
    this.lastDealt = 0;
    this.attacksThisFight = 0;
    this.landedThisFight = 0;
  }
}

/** Running totals across a simulation. */
class Tally {
  fightMs = 0;
  totalMs = 0;
  kills = 0;
  runs = 0;
  taken = 0;
  takenBy: Record<string, number> = {};
  eaten = 0;
  deaths = 0;
  prayerPoints = 0;
  slayerCoins = 0;
  xp: Record<string, number> = {};
  used: Record<string, number> = {};
  applied: Record<string, number> = {};
  effectDamage: Record<string, number> = {};
  wardNegated = 0;
  stolen = 0;
  drops: Drops = emptyDrops();
  unsimulated = new Set<string>();
  timedOut = false;

  use(item: string, quantity = 1) { this.used[item] = (this.used[item] ?? 0) + quantity; }
  gainXp(skill: string, amount: number) { this.xp[skill] = (this.xp[skill] ?? 0) + amount; }
}

/** One enemy type in an encounter, built once and reused for every kill of it. */
interface Matchup {
  built: BuiltFight;
  enemy: EnemyDef;
  playerBase: FighterBase;
  prayerCost: number;
}

export class Simulation {
  private readonly random: () => number;
  private readonly tally = new Tally();
  private player!: Fighter;
  private enemy!: Fighter;
  private matchup!: Matchup;
  private readonly matchups = new Map<string, Matchup>();
  private foodLeft: number;
  private readonly heal: number;
  private readonly eatAt: number;
  private readonly eatUpTo: number;
  private readonly foodPreservation: number;
  private readonly foodItem: string | null;

  constructor(private readonly context: FightContext, private readonly setup: Setup, private readonly encounter: Encounter, private readonly options: SimOptions = {}) {
    this.random = rng(options.seed ?? 0x5eed);
    this.foodItem = setup.food;
    this.foodLeft = setup.food ? options.foodStock ?? Infinity : 0;
    const first = this.matchupFor(this.lineup()[0]);
    const food = setup.food ? context.data.foods.get(setup.food) : undefined;
    const rules = autoEatRules(first.built);
    this.heal = food ? Math.max(1, Math.trunc(Math.max(1, Math.trunc(food.healing * (1 + rules.percentHealing))) * rules.efficiency)) : 0;
    this.eatAt = rules.threshold;
    this.eatUpTo = rules.limit;
    this.foodPreservation = rules.preservation;
    this.player = new Fighter(first.playerBase, context.data);
  }

  private lineup(): EnemyDef[] {
    if (this.encounter.kind === 'enemy') return [this.encounter.enemy];
    const enemies: EnemyDef[] = [];
    for (const wave of this.encounter.dungeon.waves) {
      for (let index = 0; index < wave.count; index++) {
        const total = wave.enemies.reduce((sum, entry) => sum + entry.weight, 0);
        let roll = this.random() * total;
        const pick = wave.enemies.find((entry) => (roll -= entry.weight) < 0) ?? wave.enemies[0];
        const def = pick && this.context.data.enemies.get(pick.enemy);
        if (def) enemies.push(def);
      }
    }
    return enemies;
  }

  private matchupFor(enemy: EnemyDef): Matchup {
    let matchup = this.matchups.get(enemy.id);
    if (!matchup) {
      const built = buildFight(this.context, this.setup, enemy);
      const prayerCost = this.setup.prayers.reduce((sum, prayer) => sum + (this.context.data.prayers.get(prayer)?.cost ?? 0), 0);
      matchup = { built, enemy, playerBase: built.player, prayerCost };
      this.matchups.set(enemy.id, matchup);
    }
    return matchup;
  }

  run(): SimSummary {
    const maxMs = this.options.maxMs ?? 6 * 3600 * 1000;
    const maxRuns = this.options.maxRuns ?? 3000;
    const first = this.matchupFor(this.lineup()[0]);
    const problems = [...first.built.player.problems];
    if (derive(first.built.player, this.context.data).darknessFactor <= 0) problems.push('Too dark to hit anything here: bring a light, such as a lit lantern.');
    if (problems.length === 0) {
      while (this.tally.totalMs < maxMs && this.tally.runs < maxRuns && !this.tally.timedOut) {
        for (const enemy of this.lineup()) {
          if (!this.fight(enemy)) break;
          if (this.tally.timedOut) break;
        }
        if (this.tally.timedOut) break;
        this.tally.runs++;
        if (this.encounter.kind === 'dungeon' && this.encounter.dungeon.rewards) {
          addDrops(this.tally.drops, expectedDrops(this.encounter.dungeon.rewards, first.built.misc));
        }
      }
    }
    return this.summary(first, problems);
  }

  /** Fights one enemy to the death. Returns false when the fight could not finish. */
  private fight(enemyDef: EnemyDef): boolean {
    const matchup = this.matchupFor(enemyDef);
    this.matchup = matchup;
    if (this.player.base !== matchup.playerBase) {
      const hp = this.player.hp;
      this.player = new Fighter(matchup.playerBase, this.context.data);
      this.player.hp = hp;
    }
    this.enemy = new Fighter(matchup.built.enemy, this.context.data);
    this.player.resetForFight(true);
    this.enemy.resetForFight(false);
    const player = this.player;
    const enemy = this.enemy;
    player.next = player.stats.interval;
    enemy.next = enemy.stats.interval;
    this.consume('CharacterFightStarted');
    this.trigger(player, enemy, 'AtStartOfFight', 0);
    this.trigger(enemy, player, 'AtStartOfFight', 0);

    let t = 0;
    while (enemy.hp > 0) {
      let dotTime = Infinity;
      let dotOwner: Fighter | null = null;
      let dotId = '';
      for (const fighter of [enemy, player]) {
        for (const [id, dot] of fighter.dots) {
          if (dot.nextAt < dotTime) { dotTime = dot.nextAt; dotOwner = fighter; dotId = id; }
        }
      }
      t = Math.min(player.next, enemy.next, dotTime);
      if (t > FIGHT_CAP_MS) {
        this.tally.timedOut = true;
        return false;
      }
      if (dotOwner && dotTime <= Math.min(player.next, enemy.next)) {
        const dot = dotOwner.dots.get(dotId)!;
        // Each tick goes through the target's defences, and does nothing while its ward is up.
        if (dotOwner.ward <= 0) {
          const dealt = this.damage(dotOwner, this.reduce(dot.perProc * dot.stacks, dot.source, dotOwner, false, dotId), t, dot.def.name);
          if (dotOwner === enemy) this.tally.effectDamage[dotId] = (this.tally.effectDamage[dotId] ?? 0) + dealt;
          this.lifesteal(dot.source, dotOwner, dealt);
        }
        dot.nextAt += dot.def.procInterval;
        if (--dot.left <= 0) dotOwner.dots.delete(dotId);
        continue;
      }
      const end = player.next <= enemy.next ? this.turn(player, enemy, t) : this.turn(enemy, player, t);
      if (end !== null) t = end;
    }
    this.trigger(enemy, player, 'OnDeath', t);
    this.tally.fightMs += t;
    const spawn = this.spawnMs();
    this.tally.totalMs += t + spawn;
    this.tally.kills++;
    this.onKill(matchup);
    return true;
  }

  private spawnMs(): number {
    const misc = this.matchup.built.misc;
    return Math.max(250, Math.trunc(RESPAWN_MS * (1 + misc.any('CombatAction', 'PercentSpawnInterval')) + misc.any('CombatAction', 'FlatSpawnInterval')));
  }

  private onKill(matchup: Matchup) {
    const enemyStats = this.enemy.stats;
    const stance = matchup.playerBase.stance;
    const misc = matchup.built.misc;
    const bonusBase = 4 * enemyStats.armour + 50 * enemyStats.maxWard;
    for (const [skill, rate] of Object.entries(stance.xp)) this.tally.gainXp(skill, rate * bonusBase * xpMultiplier(misc, skill));
    if (this.context.onSlayerTask && this.encounter.kind === 'enemy') {
      this.tally.gainXp('Slayer', (enemyStats.maxHp / 8 + 4) * xpMultiplier(misc, 'Slayer'));
      this.tally.slayerCoins += 0.1 * enemyStats.maxHp ** 1.15;
    }
    if (this.encounter.kind === 'enemy') addDrops(this.tally.drops, expectedDrops(matchup.enemy.drops, misc));
    this.consume('EnemyKilled');
  }

  /** Runs one turn. Returns the time the turn's last hit landed, or null. */
  private turn(self: Fighter, other: Fighter, t: number): number | null {
    const stats = self.refresh();
    if (self.stun) {
      self.stun.turns--;
      this.endTurn(self, other, t);
      if (self.stun && self.stun.turns <= 0) {
        const removal = self.stun.def.removal;
        self.stun = null;
        self.dirty = true;
        if (removal) this.apply({ owner: self.isPlayer ? 'Player' : 'Enemy', ...removal, trigger: 'Removal', appliesTo: 'Self', chance: 1, condition: null }, self, other, t);
      }
      self.next = t + self.refresh().interval;
      return null;
    }
    if (self.isPlayer) this.payPlayerTurn();
    else this.payPrayers('Enemy');

    const attack = this.pickAttack(self);
    const first = self.attacksThisFight === 0;
    self.attacksThisFight++;
    this.trigger(self, other, 'OnAttack', t);
    if (first) this.trigger(self, other, 'OnFirstAttack', t);
    if (self.isPlayer) this.consume('CharacterAttacked');

    let time = t;
    let firstHit = true;
    let landedAny = false;
    let index = 0;
    for (const group of attack.hits) {
      for (let count = 0; count < group.count; count++) {
        if (index++ > 0) time += group.interval;
        const landed = this.hit(self, other, attack, group.damage, time, firstHit && !landedAny);
        if (landed) landedAny = true;
        firstHit = false;
        if (this.enemy.hp <= 0) return time;
      }
    }
    // Effects that last for a number of attacks received.
    for (const [id, effect] of other.timed) {
      if (effect.def.kind !== 'AttackCounting') continue;
      if (--effect.attacks <= 0) { other.timed.delete(id); other.dirty = true; }
    }
    if (!self.isPlayer && landedAny) this.consume('CharacterDefended', true);
    if (!self.isPlayer && !landedAny) this.consume('CharacterDefended', false);
    this.endTurn(self, other, time);
    self.next = time + (self.dirty ? self.refresh() : stats).interval;
    return time;
  }

  private pickAttack(self: Fighter): AttackDef {
    const specials = self.base.specials;
    if (specials.length === 0) return self.base.normal;
    let roll = this.random();
    for (const special of specials) {
      if ((roll -= special.chance) < 0) return special.attack;
    }
    return self.base.normal;
  }

  private rollPart(part: DamagePart, attacker: Fighter, target: Fighter): number {
    const who = part.character === 'Target' ? target : attacker;
    const stats = who.refresh();
    switch (part.formula) {
      case 'NormalDamage': {
        const low = Math.trunc(stats.minHit * part.percent);
        const high = Math.max(low, Math.trunc(stats.maxHit * part.percent));
        return low + Math.floor(this.random() * (high - low + 1));
      }
      case 'MaxHit': return Math.trunc(stats.maxHit * part.percent);
      case 'CurrentHitpoints': return Math.trunc(who.hp * part.percent);
      case 'MaxHitpoints': return Math.trunc(stats.maxHp * part.percent);
      case 'Fixed': return part.fixed;
      case 'DamageDealt': return Math.trunc(attacker.lastDealt * part.percent);
      default:
        this.tally.unsimulated.add(`damage formula ${part.formula}`);
        return 0;
    }
  }

  /** Damage after the defender's resistance, damage taken, ward and armour. */
  private reduce(raw: number, attacker: Fighter, defender: Fighter, fromAttack: boolean, effect?: string): number {
    const a = attacker.refresh();
    const d = defender.refresh();
    const taken = fromAttack
      ? d.damageTaken + damageTakenFromAttacks(attacker.base, d)
      : d.damageTaken + d.totals.get('CombatEffect', 'PercentDamageTaken') + (effect ? d.totals.get('CombatEffect', 'PercentDamageTaken', { effect }) : 0);
    let value = raw * (1 + taken) * (1 - resistance(a, d));
    if (fromAttack && d.maxWard > 0) {
      // A ward soaks up the share of an attack that is still left of it.
      const warded = value * (1 - defender.ward / d.maxWard);
      if (attacker.isPlayer) this.tally.wardNegated += Math.trunc(value - warded);
      value = warded;
    }
    const armour = defender.armourBroken ? 0 : d.armour;
    const modified = Math.trunc(Math.max(1, value - armour));
    // Armour breaks once an attack gets through it with at least the armour's own value left over.
    if (fromAttack && d.armour > 0 && modified >= d.armour) defender.armourBroken = true;
    return modified;
  }

  /** Lifesteal heals a share of every point of damage dealt, at least 1, up to the hitpoints the attacker had lost. */
  private lifesteal(source: Fighter, target: Fighter, dealt: number) {
    if (dealt <= 0 || source === target || source.hp <= 0) return;
    const stats = source.refresh();
    if (!(stats.lifesteal > 0)) return;
    const healed = Math.min(Math.max(1, Math.floor(dealt * stats.lifesteal)), stats.maxHp - source.hp);
    if (healed <= 0) return;
    source.hp += healed;
    if (source.isPlayer) this.tally.stolen += healed;
  }

  private hit(self: Fighter, other: Fighter, attack: AttackDef, parts: DamagePart[], t: number, firstOfAttack: boolean): boolean {
    for (const effect of attack.preHit) this.maybeApply(effect, self, other, t);
    const a = self.refresh();
    const d = other.refresh();
    const immune = isImmune(self.base, d);
    const landed = !immune && (!attack.avoidable || this.random() < hitChance(self.base, a, d));
    self.lastDealt = 0;
    if (!landed) {
      this.trigger(other, self, 'WhenAttackEvaded', t);
      return false;
    }
    let raw = 0;
    for (const part of parts) raw += this.rollPart(part, self, other);
    if (a.crit > 0 && this.random() < a.crit) raw = Math.trunc(raw * a.critMultiplier);
    if (d.negation > 0 && this.random() < d.negation) raw = 0;
    if (raw > 0) {
      const before = other.hp;
      const amount = this.reduce(raw, self, other, true);
      const dealt = this.damage(other, amount, t, attack.id === 'Normal' ? self.base.name : `${self.base.name}: ${attack.name}`);
      self.lastDealt = dealt;
      if (self.isPlayer) this.creditDamageXp(Math.min(dealt, before));
      this.lifesteal(self, other, dealt);
      if (d.reflect > 0 && dealt > 0) this.damage(self, Math.max(1, Math.floor(dealt * d.reflect)), t, 'Reflected damage');
      if (other.ward > 0) other.ward = Math.max(0, other.ward - (this.random() < a.doubleWard ? 2 : 1));
    }
    for (const effect of attack.onHit) this.maybeApply({ ...effect, owner: self.isPlayer ? 'Player' : 'Enemy' }, self, other, t);
    this.trigger(self, other, 'OnHit', t);
    if (firstOfAttack) {
      this.trigger(self, other, 'OnFirstHit', t);
      this.trigger(self, other, 'OnFirstAttackHit', t);
      this.trigger(other, self, 'WhenFirstHit', t);
    }
    this.trigger(other, self, 'WhenHit', t);
    if (self.isPlayer) self.landedThisFight++;
    return true;
  }

  private creditDamageXp(damage: number) {
    const matchup = this.matchup;
    const misc = matchup.built.misc;
    for (const [skill, rate] of Object.entries(matchup.playerBase.stance.xp)) this.tally.gainXp(skill, rate * damage * xpMultiplier(misc, skill));
    if (matchup.prayerCost > 0 && damage > 0) {
      this.tally.gainXp('Prayer', Math.sqrt(3 + 0.2 * damage * matchup.prayerCost) * xpMultiplier(misc, 'Prayer'));
    }
  }

  /** Takes damage; returns how much was dealt. The player eats when low and revives (counted as a death) at 0. */
  private damage(target: Fighter, amount: number, _t: number, source: string): number {
    if (!target.isPlayer) {
      const dealt = Math.min(amount, target.hp);
      target.hp -= dealt;
      return dealt;
    }
    this.tally.taken += amount;
    this.tally.takenBy[source] = (this.tally.takenBy[source] ?? 0) + amount;
    if (amount >= target.hp) {
      this.tally.deaths++;
      target.hp = target.refresh().maxHp;
      return amount;
    }
    target.hp -= amount;
    this.autoEat(target);
    return amount;
  }

  private autoEat(player: Fighter) {
    if (!this.foodItem || this.foodLeft <= 0 || this.heal <= 0) return;
    const maxHp = player.refresh().maxHp;
    if (player.hp > Math.round(this.eatAt * maxHp)) return;
    const count = Math.min(this.foodLeft, Math.max(1, Math.floor((this.eatUpTo * maxHp - player.hp) / this.heal)));
    player.hp = Math.min(maxHp, player.hp + count * this.heal);
    if (this.random() >= this.foodPreservation) {
      this.tally.eaten += count;
      this.foodLeft -= count;
      this.tally.use(this.foodItem, count);
    }
    this.trigger(player, this.enemy, 'FoodEaten', 0);
    this.consume('FoodEaten');
  }

  private payPrayers(on: 'Player' | 'Enemy') {
    const misc = this.matchup.built.misc;
    const preserve = Math.min(1, Math.max(0, misc.any('Prayer', 'CostPreservationChance')));
    const flat = misc.any('Prayer', 'FlatPrayerCost');
    for (const prayer of this.setup.prayers) {
      const def = this.context.data.prayers.get(prayer);
      if (!def || def.paidOn !== on) continue;
      if (preserve > 0 && this.random() < preserve) continue;
      this.tally.prayerPoints += Math.max(1, Math.trunc(def.cost + flat));
    }
  }

  private payPlayerTurn() {
    this.payPrayers('Player');
    const built = this.matchup.built;
    const misc = built.misc;
    if (built.ammoItem) {
      const ammo = this.context.data.equipment.get(built.ammoItem);
      const keep = misc.any('AmmoConsumption', 'AmmoPreservationChance') === 0 ? 0
        : misc.get('AmmoConsumption', 'AmmoPreservationChance') + (ammo?.ammoType ? misc.get('AmmoConsumption', 'AmmoPreservationChance', { ammoType: ammo.ammoType }) : 0);
      if (this.random() >= keep) this.tally.use(built.ammoItem);
    }
    if (built.runes.length > 0) {
      const element = built.player.element;
      const keep = misc.get('MagicSpell', 'RunePreservationChance') + misc.get('MagicSpell', 'RunePreservationChance', { element });
      if (this.random() >= keep) {
        for (const rune of built.runes) {
          this.tally.use(rune.item, Math.max(1, rune.quantity + Math.trunc(misc.get('MagicSpell', 'FlatRuneCost', { rune: rune.item }))));
        }
      }
    }
  }

  /** Counts items that are used up when an event happens: potions each turn, lantern charges when hit, … */
  private consume(event: string, wasHit?: boolean) {
    const data = this.context.data;
    const rules: { item: string; rules: { event: string; chance: number; wasHit: boolean | null; conditions: Parameters<typeof conditionsHold>[0] }[] }[] = [];
    for (const item of Object.values(this.setup.equipment)) {
      const def = data.equipment.get(item);
      if (def?.consumes.length) rules.push({ item, rules: def.consumes });
    }
    for (const tool of [this.setup.potion, ...this.setup.utilities]) {
      const def = tool ? data.tools.get(tool) : undefined;
      if (def?.consumes.length) rules.push({ item: def.id, rules: def.consumes });
    }
    for (const { item, rules: itemRules } of rules) {
      for (const rule of itemRules) {
        if (rule.event !== event) continue;
        if (rule.wasHit !== null && wasHit !== undefined && rule.wasHit !== wasHit) continue;
        if (!conditionsHold(rule.conditions, { area: this.context.area, onSlayerTask: this.context.onSlayerTask })) continue;
        if (rule.chance >= 1 || this.random() < rule.chance) this.tally.use(item);
      }
    }
  }

  private endTurn(self: Fighter, other: Fighter, t: number) {
    for (const [id, effect] of [...self.timed]) {
      if (effect.def.kind === 'EndOfTurnHealing' && effect.def.healing) {
        self.hp = Math.min(self.refresh().maxHp, self.hp + Math.max(0, this.rollPart(effect.def.healing, self, other)));
        continue;
      }
      if (effect.def.kind !== 'TurnCounting' && effect.def.kind !== 'RandomMagnitude') continue;
      if (--effect.turns > 0) continue;
      self.timed.delete(id);
      self.dirty = true;
      if (effect.def.removal) this.apply({ owner: self.isPlayer ? 'Player' : 'Enemy', ...effect.def.removal, trigger: 'Removal', appliesTo: 'Self', chance: 1, condition: null }, self, other, t);
    }
    if (self.isPlayer) this.consume('CharacterTurnEnded');
  }

  /** Fires the owner's effects for an event (OnHit, WhenHit, AtStartOfFight…). */
  private trigger(owner: Fighter, other: Fighter, event: string, t: number) {
    for (const effect of owner.base.effects) {
      if (effect.trigger !== event) continue;
      this.maybeApply(effect, owner, other, t);
    }
  }

  private maybeApply(effect: EffectApplication, owner: Fighter, other: Fighter, t: number) {
    if (effect.chance < 1 && this.random() >= effect.chance) return;
    this.apply(effect, owner, other, t);
  }

  private apply(application: EffectApplication, owner: Fighter, other: Fighter, t: number) {
    const target = application.appliesTo === 'Self' ? owner : other;
    const def = this.context.data.effects.get(application.effect);
    if (!def) {
      this.tally.unsimulated.add(`effect ${short(application.effect)}`);
      return;
    }
    // No harmful effect lands on a target whose ward is still up, or on one immune to the attacker.
    if (!def.positive && target.ward > 0) return;
    if (target !== owner && isImmune(owner.base, target.refresh())) return;
    const totals = target.refresh().totals;
    const avoid = totals.get('CombatEffect', 'AvoidanceChance') + totals.get('CombatEffect', 'AvoidanceChance', { effect: def.id });
    if (avoid > 0 && this.random() < avoid) return;
    const config = application.config;
    // Counts the effects you put on the enemy, for tasks that ask for them.
    const landed = () => { if (owner.isPlayer && target !== owner) this.tally.applied[def.id] = (this.tally.applied[def.id] ?? 0) + 1; };
    switch (def.kind) {
      case 'Stun': {
        if (target.stun) return;
        target.stun = { def, turns: config.turns ?? def.turns };
        target.dirty = true;
        target.next = t + target.refresh().interval;
        landed();
        return;
      }
      // Applying one of these again while it is active does nothing: it neither refreshes nor counts.
      case 'TurnCounting':
      case 'EndOfTurnHealing': {
        if (target.timed.has(def.id)) return;
        target.timed.set(def.id, { def, turns: config.turns ?? def.turns, stacks: 1, attacks: 0 });
        target.dirty = true;
        landed();
        return;
      }
      case 'RandomMagnitude': {
        if (target.timed.has(def.id)) return;
        const low = config.minStacks ?? def.minStacks;
        const high = Math.max(low, config.maxStacks ?? def.maxStacks);
        target.timed.set(def.id, { def, turns: config.turns ?? def.turns, stacks: low + Math.floor(this.random() * (high - low + 1)), attacks: 0 });
        target.dirty = true;
        landed();
        return;
      }
      case 'Stacking':
      case 'AttackCharging': {
        const current = target.timed.get(def.id);
        if (current && current.stacks >= (def.maxStacks || Infinity)) return;
        const stacks = Math.min(def.maxStacks || Infinity, (current?.stacks ?? 0) + (config.stacks ?? def.stacksToAdd));
        target.timed.set(def.id, { def, turns: Infinity, stacks, attacks: 0 });
        target.dirty = true;
        landed();
        return;
      }
      case 'AttackCounting': {
        if (target.timed.has(def.id)) return;
        target.timed.set(def.id, { def, turns: Infinity, stacks: 1, attacks: config.attacks ?? def.attacks });
        target.dirty = true;
        landed();
        return;
      }
      case 'DamageOverTime':
      case 'Bleed': {
        const existing = target.dots.get(def.id);
        const add = config.stacks ?? def.stacksToAdd;
        // Again while active, it only adds stacks up to the most it can have; its ticks carry on as they were.
        if (existing) {
          const most = def.maxStacks || 1;
          if (existing.stacks >= most) return;
          existing.stacks = Math.min(most, existing.stacks + add);
          landed();
          return;
        }
        const raw = def.kind === 'Bleed'
          ? Math.max(1, Math.trunc(owner.lastDealt * def.percentDealt))
          : def.damage ? Math.max(1, this.rollPart(def.damage, owner, target)) : 0;
        if (raw <= 0) return;
        target.dots.set(def.id, { def, nextAt: t + def.procInterval, left: def.procCount, perProc: raw, stacks: Math.min(def.maxStacks || 1, add), source: owner });
        landed();
        return;
      }
      case 'EndOfTurnDamage': {
        if (!def.damage) return;
        const dealt = this.damage(target, this.reduce(Math.max(1, this.rollPart(def.damage, owner, target)), owner, target, false, def.id), t, def.name);
        this.lifesteal(owner, target, dealt);
        landed();
        if (owner.isPlayer && target !== owner) this.tally.effectDamage[def.id] = (this.tally.effectDamage[def.id] ?? 0) + dealt;
        return;
      }
      default:
        this.tally.unsimulated.add(`${def.kind} effect ${def.name}`);
    }
  }

  private summary(first: Matchup, problems: string[]): SimSummary {
    const tally = this.tally;
    const hours = tally.totalMs / 3_600_000;
    const perHour = (value: number) => (hours > 0 ? value / hours : 0);
    const player = new Fighter(first.playerBase, this.context.data);
    const enemy = new Fighter(first.built.enemy, this.context.data);
    const biggest = biggestHits(this.context, this.setup, this.encounter);
    const xpPerHour = Object.fromEntries(Object.entries(tally.xp).map(([skill, xp]) => [skill, perHour(xp)]));
    const usedPerHour = Object.fromEntries(Object.entries(tally.used).map(([item, count]) => [item, perHour(count)]));
    const appliedPerHour = Object.fromEntries(Object.entries(tally.applied).map(([effect, count]) => [effect, perHour(count)]));
    const effectDamagePerHour = Object.fromEntries(Object.entries(tally.effectDamage).map(([effect, damage]) => [effect, perHour(damage)]));
    const dropsPerHour: Record<string, number> = {};
    for (const [item, quantity] of tally.drops.items) dropsPerHour[item] = perHour(quantity);
    const data = this.context.data;
    const dropsGp = perHour(dropsValue(data, tally.drops));
    let usedGp = 0;
    for (const [item, count] of Object.entries(usedPerHour)) usedGp += count * (data.sellPrices.get(item) ?? 0);
    return {
      runs: tally.runs,
      kills: tally.kills,
      simulatedHours: hours,
      runsPerHour: perHour(tally.runs),
      killsPerHour: perHour(tally.kills),
      secondsPerRun: tally.runs > 0 ? tally.totalMs / tally.runs / 1000 : Infinity,
      killSeconds: tally.kills > 0 ? tally.fightMs / tally.kills / 1000 : Infinity,
      hitChance: hitChance(player.base, player.stats, enemy.stats),
      enemyHitChance: hitChance(enemy.base, enemy.stats, player.stats),
      minHit: player.stats.minHit,
      maxHit: player.stats.maxHit,
      enemyMaxHit: enemy.stats.maxHit,
      biggestHit: biggest.damage,
      biggestHitBy: biggest.by,
      maxHp: player.stats.maxHp,
      hpAtAutoEat: Math.round(this.eatAt * player.stats.maxHp),
      damageTakenPerHour: perHour(tally.taken),
      damageBySource: Object.fromEntries(Object.entries(tally.takenBy).sort((a, b) => b[1] - a[1]).map(([source, amount]) => [source, perHour(amount)])),
      foodPerHour: perHour(tally.eaten),
      healPerFood: this.heal,
      deathsPerHour: perHour(tally.deaths),
      prayerPointsPerHour: perHour(tally.prayerPoints),
      xpPerHour,
      usedPerHour,
      appliedPerHour,
      effectDamagePerHour,
      wardNegatedPerHour: perHour(tally.wardNegated),
      stolenPerHour: perHour(tally.stolen),
      slayerCoinsPerHour: perHour(tally.slayerCoins),
      dropsPerHour,
      gpPerHour: dropsGp - usedGp,
      dropsGpPerHour: dropsGp,
      problems,
      unsimulated: [...tally.unsimulated].sort(),
      timedOut: tally.timedOut,
    };
  }
}

/** The largest single hit each enemy in the encounter can deal you, after your resistance. */
export function biggestHits(context: FightContext, setup: Setup, encounter: Encounter): { damage: number; by: string } {
  const enemies = encounter.kind === 'enemy' ? [encounter.enemy]
    : [...new Set(encounter.dungeon.waves.flatMap((wave) => wave.enemies.map((entry) => entry.enemy)))]
      .map((id) => context.data.enemies.get(id)).filter((enemy): enemy is EnemyDef => enemy !== undefined);
  let best = { damage: 0, by: '' };
  for (const def of enemies) {
    const built = buildFight(context, setup, def);
    const player = derive(built.player, context.data);
    const enemy = derive(built.enemy, context.data);
    const attacks = [built.enemy.normal, ...built.enemy.specials.map((special) => special.attack)];
    const res = resistance(enemy, player);
    for (const attack of attacks) {
      for (const group of attack.hits) {
        let raw = 0;
        for (const part of group.damage) {
          if (part.formula === 'NormalDamage' || part.formula === 'MaxHit') raw += Math.trunc(enemy.maxHit * part.percent);
          else if (part.formula === 'Fixed') raw += part.fixed;
          else if (part.formula === 'CurrentHitpoints' || part.formula === 'MaxHitpoints') raw += Math.trunc((part.character === 'Target' ? player.maxHp : enemy.maxHp) * part.percent);
        }
        if (enemy.crit > 0) raw = Math.trunc(raw * enemy.critMultiplier);
        const damage = Math.trunc(Math.max(1, raw * (1 + player.damageTaken) * (1 - res)));
        if (damage > best.damage) best = { damage, by: attack.id === 'Normal' ? def.name : `${def.name} (${attack.name})` };
      }
    }
    // Some enemies explode when they die.
    for (const effect of built.enemy.effects) {
      if (effect.trigger !== 'OnDeath' || effect.appliesTo !== 'Target') continue;
      const def = context.data.effects.get(effect.effect);
      if (def?.kind !== 'EndOfTurnDamage' || !def.damage) continue;
      const damage = Math.trunc(Math.max(1, Math.trunc(enemy.maxHit * def.damage.percent) * (1 - res)));
      if (damage > best.damage) best = { damage, by: `${def.name} when ${def.name === 'Explosive' ? 'it dies' : 'it is killed'}` };
    }
  }
  return best;
}

/** Auto-eat settings: eat at 25% HP up to full, better with the shop's auto-eat upgrades and some gear. */
export function autoEatRules(built: BuiltFight) {
  const misc = built.misc;
  const total = (name: string) => misc.any('CombatFood', name) + misc.any('Global', `Global${name}`);
  return {
    threshold: Math.min(1, Math.max(0, 0.25 + total('FlatAutoEatThreshold'))),
    limit: Math.min(1, Math.max(0, 1 + total('FlatAutoEatLimit'))),
    efficiency: Math.max(0.01, 1 + total('FlatAutoEatEfficiency')),
    percentHealing: total('PercentHealing'),
    preservation: Math.min(1, Math.max(0, total('FoodPreservationChance'))),
  };
}

export function simulate(context: FightContext, setup: Setup, encounter: Encounter, options?: SimOptions): SimSummary {
  return new Simulation(context, setup, encounter, options).run();
}
