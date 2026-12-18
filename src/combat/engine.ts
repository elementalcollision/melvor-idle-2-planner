// The combat simulator's questions and answers: what a loadout does against an enemy or dungeon, the best
// loadout from what you own, from what you could farm soon and from everything (best in slot), and what to get
// or level next. Runs in a worker (worker.ts); everything in and out is plain data.

import { actionTotals, bonusesFor, collectBonuses, type ActiveBonus } from '../gamedata/bonuses.ts';
import type { GameDataPackage, GameObject } from '../gamedata/game-data.ts';
import { evaluateRequirements, ProgressContext } from '../gamedata/requirements.ts';
import { actionRate, perHour, RECIPE_TYPES, recipeScope, skillRecipes, type SkillRecipe } from '../gamedata/skill-rates.ts';
import type { DecodedSave } from '../schemas/save.ts';
import { Acquirer, type Acquisition, type ActionRateFinder, type SourceTiming } from './acquire.ts';
import { combatData, short, type AreaDef, type CombatData, type Requirements } from './data.ts';
import { estimate, eventCount, goalValue, type Estimate, type Goal, type Preference } from './estimate.ts';
import { itemValue } from './loot.ts';
import type { FightContext, Setup } from './fighter.ts';
import { combatProfile, COMBAT_SKILLS, type CombatProfile } from './profile.ts';
import {
  buildPool, cloneSetup, COMBAT_STYLES, levelsMet, Searcher, setupItems, setupKey, slotLabel, styleOf, weaponStyle,
  type Candidate, type DontUseKind, type Pool, type StyleChoice,
} from './search.ts';
import { simulate, type Encounter, type SimSummary } from './simulate.ts';

export type Target = { kind: 'enemy'; id: string } | { kind: 'dungeon'; id: string };

export interface CombatOptions {
  goal: Goal;
  style: StyleChoice;
  prefer: Preference;
  mustUse: string[];
  dontUse: string[];
  dontUseKinds: DontUseKind[];
  /** Longest time to get an item for "If I farm a bit", in hours. */
  farmHours: number;
  includeLowStock: boolean;
  /** Null: on a task when the save has one for this enemy. */
  onSlayerTask: boolean | null;
  /** Levels for best in slot; null puts every skill at 120. */
  bisLevels: Record<string, number> | null;
}

export const defaultOptions = (): CombatOptions => ({
  goal: { kind: 'runs' }, style: 'any', prefer: 'fastest', mustUse: [], dontUse: [], dontUseKinds: [],
  farmHours: 8, includeLowStock: false, onSlayerTask: null, bisLevels: null,
});

export const MAX_LEVEL = 120;

export type PoolKind = 'owned' | 'farm' | 'bis';

export interface ItemToGet {
  item: string;
  hours: number | null;
  how: string;
  status: Acquisition['status'];
}

export interface LoadoutCard {
  key: string;
  title: string;
  note: string;
  pool: PoolKind;
  setup: Setup;
  levels: Record<string, number>;
  estimate: Estimate;
  sim: SimSummary;
  /** The goal's rate from the simulation. */
  value: number;
  toGet: ItemToGet[];
  /** Items of your live loadout this card could not use, and why. */
  leftOut: { item: string; reason: 'lowStock' | 'dontUse'; have: number; perHour: number }[];
}

export interface QuickLoadout {
  key: string;
  title: string;
  setup: Setup;
  style: string;
  value: number;
  safe: boolean;
  problems: string[];
}

export interface Analysis {
  target: TargetInfo;
  onSlayerTask: boolean;
  cards: LoadoutCard[];
  saved: QuickLoadout[];
  bestPerStyle: QuickLoadout[];
  otherLoadouts: QuickLoadout[];
  improve: Improvements;
  detail: Detail;
  evaluations: number;
  ms: number;
}

export interface TargetInfo {
  kind: 'enemy' | 'dungeon';
  id: string;
  name: string;
  area: string | null;
  darkness: number;
  enemies: { id: string; name: string; count: number; hp: number; style: string }[];
  unlocked: boolean;
  lockedReason: string | null;
  task: { master: string; done: number; total: number } | null;
}

export interface Improvements {
  items: (ItemToGet & { gain: number; value: number; slot: string })[];
  levels: { skill: string; from: number; to: number; gain: number }[];
  unlocks: { skill: string; level: number; item: string; gain: number }[];
  /**
   * The next gear for each slot as your levels rise: items a few more levels let you wear, each the first at its
   * level to beat the ones before it in that slot. `gain` and `base` are at those levels, against your best loadout
   * from the bank there.
   */
  path: (ItemToGet & {
    slot: string;
    needs: { skill: string; level: number }[];
    gain: number;
    base: number;
    /** The step before it in the same slot, and how much more this one adds at its levels (0.1 = 10% more). */
    previous: string | null;
    overPrevious: number;
  })[];
  /** How many levels ahead `path` looks. */
  pathLevels: number;
  base: number;
}

/** How many levels ahead the next gear for each slot looks. */
export const PATH_LEVELS = 25;
/** Most steps shown for one slot. */
const PATH_STEPS = 3;
/** Easiest to get first: what you have, what you can make now, what you can farm, then what is locked. */
const STATUS_ORDER: Acquisition['status'][] = ['owned', 'now', 'farm', 'locked', 'unknown'];

export interface Detail {
  key: string;
  setup: Setup;
  pool: PoolKind;
  value: number;
  pieces: ReturnType<Searcher['pieceByPiece']>;
  choices: ReturnType<Searcher['choicesPerSlot']>;
  sim: SimSummary;
  estimate: Estimate;
}

export interface OverviewRow {
  kind: 'enemy' | 'dungeon';
  id: string;
  name: string;
  area: string | null;
  unlocked: boolean;
  value: number;
  runsPerHour: number;
  gpPerHour: number;
  xpPerHour: number;
  safe: boolean;
  biggestHit: number;
  hpAtAutoEat: number;
  loadout: string;
  task: { master: string; done: number; total: number; hoursLeft: number | null } | null;
}

export type Progress = (stage: string, fraction: number) => void;

const SEARCH_BUDGET_MS = 9000;

/** Everything about one save that does not depend on the question. */
export class CombatSession {
  readonly data: CombatData;
  readonly profile: CombatProfile;
  readonly context: ProgressContext;
  private readonly otherMemo = new Map<string, boolean>();
  private readonly rateMemo = new Map<string, number>();
  private readonly actionMemo = new Map<string, ReturnType<ActionRateFinder>>();
  private readonly recipeMemo = new Map<string, SkillRecipe[]>();
  private bonusMemo: ActiveBonus[] | null = null;
  private readonly detailSearchers = new Map<string, Searcher>();
  private runeMemo: Set<string> | null = null;

  constructor(readonly gameData: GameDataPackage, readonly save: DecodedSave) {
    this.data = combatData(gameData);
    this.profile = combatProfile(save, gameData);
    this.context = new ProgressContext(save, gameData);
  }

  /** The combat area an enemy is fought in: an unlocked one if there is one. */
  areaFor(enemy: string): AreaDef | null {
    const areas = [...this.data.areas.values()].filter((area) => area.kind === 'area' && area.enemies.includes(enemy));
    return areas.find((area) => this.unlocked(area.requirements)) ?? areas[0] ?? null;
  }

  unlocked(requirements: Requirements): boolean {
    return evaluateRequirements(requirements.raw, this.context).status !== 'unmet';
  }

  lockedReason(requirements: Requirements): string | null {
    const result = evaluateRequirements(requirements.raw, this.context);
    if (result.status !== 'unmet') return null;
    return result.groups.find((group) => group.status === 'unmet')?.options[0]?.label ?? 'Locked';
  }

  meetsOther(id: string, requirements: Requirements): boolean {
    if (requirements.other.length === 0) return true;
    let met = this.otherMemo.get(id);
    if (met === undefined) {
      met = evaluateRequirements(requirements.other, this.context).status !== 'unmet';
      this.otherMemo.set(id, met);
    }
    return met;
  }

  encounter(target: Target): { encounter: Encounter; area: AreaDef | null } | null {
    if (target.kind === 'dungeon') {
      const dungeon = this.data.areas.get(target.id);
      return dungeon?.kind === 'dungeon' ? { encounter: { kind: 'dungeon', dungeon }, area: dungeon } : null;
    }
    const enemy = this.data.enemies.get(target.id);
    return enemy ? { encounter: { kind: 'enemy', enemy }, area: this.areaFor(enemy.id) } : null;
  }

  fightContext(area: AreaDef | null, onSlayerTask: boolean, levels = this.profile.levels): FightContext {
    return { data: this.data, levels, account: this.profile.account, onSlayerTask, area };
  }

  /** The player's own loadouts: the live one and each saved one. */
  ownLoadouts(): { key: string; title: string; setup: Setup }[] {
    const list = [{ key: 'live', title: `Live: ${this.profile.liveName}`, setup: this.profile.live }];
    for (const loadout of this.profile.loadouts) {
      if (!loadout.active) list.push({ key: `saved:${loadout.id}`, title: loadout.name, setup: loadout.setup });
    }
    return list;
  }

  /** Kills or runs per hour with the best of the player's own loadouts, for working out farming times. */
  rate(kind: 'enemy' | 'dungeon', id: string): number {
    const key = `${kind}:${id}`;
    let rate = this.rateMemo.get(key);
    if (rate === undefined) {
      rate = 0;
      const found = this.encounter({ kind, id });
      if (found) {
        const context = this.fightContext(found.area, false);
        for (const { setup } of this.ownLoadouts()) {
          const result = estimate(context, setup, found.encounter);
          if (result.safe && result.problems.length === 0) rate = Math.max(rate, kind === 'enemy' ? result.killsPerHour : result.runsPerHour);
        }
      }
      this.rateMemo.set(key, rate);
    }
    return rate;
  }

  /** A skill's recipes, read once. */
  recipesFor(entity: string): SkillRecipe[] {
    let recipes = this.recipeMemo.get(entity);
    if (!recipes) this.recipeMemo.set(entity, recipes = skillRecipes(this.context, entity));
    return recipes;
  }

  /** Every bonus from the save: gear, guild ranks, purchases and the rest. */
  allBonuses(): ActiveBonus[] {
    return this.bonusMemo ??= collectBonuses(this.context);
  }

  /** The bonuses from the save that apply to a skill. */
  bonusesFor(entity: string): ActiveBonus[] {
    return bonusesFor(this.allBonuses(), entity);
  }

  /** A skill action's rates with the player's tools and bonuses, for working out gathering and Thieving times. */
  actionRate(type: string, id: string, skillName: string | null = null): ReturnType<ActionRateFinder> {
    const key = `${type}:${id}:${skillName ?? ''}`;
    if (this.actionMemo.has(key)) return this.actionMemo.get(key) ?? null;
    let result: ReturnType<ActionRateFinder> = null;
    // Several skills share ArtisanRecipe, so the source's own skill picks the one. An Agility course's rewards come
    // with each completion of any of its paths, so the course is timed by its quickest path.
    const course = type === 'AgilityCourse';
    const skill = course ? 'Agility'
      : skillName && RECIPE_TYPES[skillName] === type ? skillName : Object.entries(RECIPE_TYPES).find(([, recipeType]) => recipeType === type)?.[0];
    if (skill) {
      const entity = `MelvorBase:${skill}`;
      const recipes = this.recipesFor(entity);
      const all = this.bonusesFor(entity);
      for (const recipe of recipes.filter((entry) => (course ? entry.extra?.course === short(id) : entry.id === short(id)))) {
        const rate = actionRate(recipe, actionTotals(all, recipeScope(recipe)));
        if (!rate || !(rate.seconds > 0) || rate.output) continue;
        const hourly = perHour(rate);
        if (!result || hourly.actions > result.actions) {
          result = { actions: hourly.actions, products: course ? 0 : hourly.products, product: course ? null : mainProductItem(recipe.object) };
        }
      }
    }
    this.actionMemo.set(key, result);
    return result;
  }

  private acquirerMemo: Acquirer | null = null;
  get acquirer(): Acquirer {
    this.acquirerMemo ??= new Acquirer(this.gameData, this.context, this.profile.owned, this.profile.gold,
      (kind, id) => this.rate(kind, id), (type, id, skill) => this.actionRate(type, id, skill));
    return this.acquirerMemo;
  }

  get runes(): Set<string> {
    this.runeMemo ??= new Set([...this.data.spells.values(), ...this.data.imbuements.values()].flatMap((entry) => entry.runes.map((rune) => rune.item)));
    return this.runeMemo;
  }

  bisLevels(options: CombatOptions): Record<string, number> {
    const levels: Record<string, number> = {};
    for (const skill of new Set([...Object.keys(this.profile.levels), ...COMBAT_SKILLS])) levels[skill] = MAX_LEVEL;
    return { ...levels, ...(options.bisLevels ?? {}) };
  }

  /** Roughly how many of an item a fight uses in an hour, from what the live loadout does in this fight. */
  usePerHour(item: string, live: Estimate): number {
    const known = live.usedPerHour[item];
    if (known) return known;
    const food = this.data.foods.get(item);
    if (food) {
      // Weaker food is eaten faster: scale the live loadout's eating by how much each bite heals.
      const liveFood = this.profile.live.food ? this.data.foods.get(this.profile.live.food) : undefined;
      const perHour = liveFood && live.foodPerHour > 0 ? live.foodPerHour * liveFood.healing / Math.max(1, food.healing)
        : live.damagePerHour / Math.max(1, food.healing);
      return Math.max(50, perHour);
    }
    const turns = live.playerTurnsPerHour > 0 ? live.playerTurnsPerHour : 1500;
    const rules = this.data.equipment.get(item)?.consumes ?? this.data.tools.get(item)?.consumes ?? [];
    if (rules.length > 0) {
      const events = { playerTurns: turns, enemyTurns: live.enemyTurnsPerHour || turns, hitsTaken: live.hitsTakenPerHour || turns / 2, kills: live.killsPerHour, food: live.foodPerHour };
      return rules.reduce((sum, rule) => sum + eventCount(rule, events) * Math.min(1, rule.chance), 0);
    }
    if (this.runes.has(item)) return turns * 2;
    return turns;
  }

  pool(kind: PoolKind | 'upgrades', options: CombatOptions, live: Estimate, levels?: Record<string, number>): Pool {
    const owned = this.profile.owned;
    const dontUse = new Set(options.dontUse);
    const dontUseKinds = new Set(options.dontUseKinds);
    const lowStock = (item: string) => {
      if (options.includeLowStock || kind === 'bis' || kind === 'upgrades') return false;
      return (owned[item] ?? 0) < this.usePerHour(item, live);
    };
    const stackable = (item: string) => Boolean(this.data.equipment.get(item)?.ammoType || this.data.equipment.get(item)?.consumes.length
      || this.data.tools.get(item)?.consumes.length || this.data.foods.has(item));
    const acquirer = this.acquirer;
    const available = (item: string): number => {
      const have = owned[item] ?? 0;
      if (kind === 'owned') return have;
      if (kind === 'bis' || kind === 'upgrades') return acquirer.obtainable(item) ? Infinity : have;
      if (have > 0) return have;
      // Farming a full stack of ammo, potions or food is not "a bit".
      if (stackable(item)) return 0;
      const got = acquirer.get(item);
      return got.hours !== null && got.hours <= options.farmHours ? 1 : 0;
    };
    return buildPool({
      kind: kind === 'upgrades' ? 'farm' : kind,
      data: this.data,
      levels: levels ?? (kind === 'bis' ? this.bisLevels(options) : this.profile.levels),
      available,
      meetsOther: (id, requirements) => kind === 'bis' || kind === 'upgrades' || this.meetsOther(id, requirements),
      dontUse,
      dontUseKinds,
      lowStock,
    });
  }

  rememberSearcher(key: string, searcher: Searcher) {
    this.detailSearchers.set(key, searcher);
    if (this.detailSearchers.size > 12) this.detailSearchers.delete(this.detailSearchers.keys().next().value!);
  }

  searcherFor(key: string): Searcher | undefined {
    return this.detailSearchers.get(key);
  }
}

const searchKey = (pool: PoolKind, target: Target, options: CombatOptions) => `${pool}|${target.kind}:${target.id}|${JSON.stringify(options)}`;

function slayerFor(session: CombatSession, target: Target) {
  return target.kind === 'enemy' ? session.profile.slayerTasks[target.id] ?? null : null;
}

function targetInfo(session: CombatSession, target: Target, area: AreaDef | null): TargetInfo {
  const data = session.data;
  const lineup = target.kind === 'dungeon' && area ? data.dungeonLineup(area) : [{ enemy: target.id, count: 1 }];
  const enemies = lineup.map(({ enemy, count }) => {
    const def = data.enemies.get(enemy);
    const stance = def ? data.stances.get(def.stance) : undefined;
    return { id: enemy, name: def?.name ?? enemy, count, hp: (def?.levels.Hitpoints ?? 1) * 10, style: stance?.style ?? 'Melee' };
  });
  const requirements = target.kind === 'dungeon' ? area?.requirements : data.enemies.get(target.id)?.requirements;
  const areaReasons = area ? session.lockedReason(area.requirements) : null;
  const ownReason = requirements && target.kind === 'enemy' ? session.lockedReason(requirements) : null;
  const task = slayerFor(session, target);
  return {
    kind: target.kind,
    id: target.id,
    name: target.kind === 'dungeon' ? area?.name ?? target.id : data.enemies.get(target.id)?.name ?? target.id,
    area: area?.name ?? null,
    darkness: area?.darkness ?? 0,
    enemies,
    unlocked: !areaReasons && !ownReason,
    lockedReason: areaReasons ?? ownReason,
    task: task ? { master: session.context.name('SlayerMaster', task.master), done: task.done, total: task.total } : null,
  };
}

function quick(key: string, title: string, candidate: Candidate): QuickLoadout {
  return { key, title, setup: candidate.setup, style: candidate.style, value: candidate.value, safe: candidate.estimate.safe, problems: candidate.estimate.problems };
}

function simulated(context: FightContext, setup: Setup, encounter: Encounter): SimSummary {
  return simulate(context, setup, encounter, { maxMs: 4 * 3_600_000, maxRuns: 1500 });
}

function toGet(session: CombatSession, setup: Setup): ItemToGet[] {
  return setupItems(setup)
    .filter((item) => (session.profile.owned[item] ?? 0) === 0 && (session.data.equipment.has(item) || session.data.tools.has(item) || session.data.foods.has(item)))
    .map((item) => {
      const got = session.acquirer.get(item);
      return { item, hours: got.hours, how: got.how, status: got.status };
    });
}

/** What a searched loadout dropped from the live one because of "Include low stock" or "Don't use". */
function leftOut(session: CombatSession, options: CombatOptions, live: Setup, setup: Setup, liveEstimate: Estimate): LoadoutCard['leftOut'] {
  const used = new Set(setupItems(setup));
  const dontUse = new Set(options.dontUse);
  const result: LoadoutCard['leftOut'] = [];
  for (const item of setupItems(live)) {
    if (used.has(item)) continue;
    const have = session.profile.owned[item] ?? 0;
    const perHour = session.usePerHour(item, liveEstimate);
    if (dontUse.has(item)) result.push({ item, reason: 'dontUse', have, perHour });
    else if (!options.includeLowStock && have < perHour && (session.data.foods.has(item) || session.data.tools.has(item)
      || session.runes.has(item) || session.data.equipment.get(item)?.ammoType || session.data.equipment.get(item)?.consumes.length)) {
      result.push({ item, reason: 'lowStock', have, perHour });
    }
  }
  return result;
}

function cardTitle(pool: PoolKind, options: CombatOptions): { title: string; note: string } {
  if (pool === 'owned') return { title: 'Best from your bank', note: 'Gear, potions and food you own now' };
  if (pool === 'farm') return { title: 'If I farm a bit', note: `Adds gear you could get within ${options.farmHours} h` };
  const custom = options.bisLevels && Object.values(options.bisLevels).some((level) => level !== MAX_LEVEL);
  return { title: 'Best in slot', note: custom ? 'At the levels you chose' : `Every level at ${MAX_LEVEL}` };
}

export function resolveSlayer(session: CombatSession, target: Target, options: CombatOptions): boolean {
  return options.onSlayerTask ?? Boolean(slayerFor(session, target));
}

/** The full answer for one enemy or dungeon. */
export function analyze(session: CombatSession, target: Target, options: CombatOptions, progress: Progress = () => {}): Analysis {
  const started = performance.now();
  const found = session.encounter(target);
  if (!found) throw new Error('That enemy or dungeon is not in this game data.');
  const { encounter, area } = found;
  const onSlayerTask = resolveSlayer(session, target, options);
  const context = session.fightContext(area, onSlayerTask);
  const { goal } = options;
  const own = session.ownLoadouts();
  const live = own[0];
  const liveEstimate = estimate(context, live.setup, encounter);

  // Which styles to search: the one asked for, or the style a must-use weapon forces.
  const forcedWeapon = options.mustUse.map((item) => session.data.equipment.get(item)).find((item) => item?.slot === 'Weapon');
  const styles = forcedWeapon ? [weaponStyle(session.data, forcedWeapon)] : options.style === 'any' ? [...COMBAT_STYLES] : [options.style];
  const deadline = (share: number) => performance.now() + SEARCH_BUDGET_MS * share;

  progress('Searching what you own', 0.05);
  const ownedPool = session.pool('owned', options, liveEstimate);
  const ownedSearch = new Searcher(context, encounter, goal, options.prefer, ownedPool, options.mustUse, deadline(0.4));
  const owned = ownedSearch.run(styles, own.map((entry) => entry.setup));
  let evaluations = ownedSearch.evaluations;

  progress('Adding gear you could farm', 0.4);
  const farmPool = session.pool('farm', options, liveEstimate);
  const farmSearch = new Searcher(context, encounter, goal, options.prefer, farmPool, options.mustUse, deadline(0.25));
  const farmSeeds = [owned.best?.setup, live.setup].filter((setup): setup is Setup => Boolean(setup));
  const farm = farmSearch.run(owned.best ? [owned.best.style] : styles, farmSeeds);
  evaluations += farmSearch.evaluations;

  progress('Finding best in slot', 0.6);
  const bisLevels = session.bisLevels(options);
  const bisPool = session.pool('bis', options, liveEstimate);
  const bisSearch = new Searcher({ ...context, levels: bisLevels }, encounter, goal, options.prefer, bisPool, options.mustUse, deadline(0.25));
  const bis = bisSearch.run(styles, [farm.best?.setup, owned.best?.setup].filter((setup): setup is Setup => Boolean(setup)));
  evaluations += bisSearch.evaluations;

  progress('Simulating the fights', 0.8);
  const cards: LoadoutCard[] = [];
  const addCard = (key: string, title: string, note: string, pool: PoolKind, setup: Setup, levels: Record<string, number>) => {
    const fightContext = levels === session.profile.levels ? context : { ...context, levels };
    const sim = simulated(fightContext, setup, encounter);
    cards.push({
      key, title, note, pool, setup, levels,
      estimate: estimate(fightContext, setup, encounter),
      sim,
      value: goalValue(sim, goal),
      toGet: pool === 'owned' ? [] : toGet(session, setup),
      leftOut: key === 'live' || pool === 'bis' ? [] : leftOut(session, options, live.setup, setup, liveEstimate),
    });
  };
  addCard('live', 'Live', `Your ${session.profile.liveName} loadout as it is now`, 'owned', live.setup, session.profile.levels);
  if (owned.best) addCard('owned', cardTitle('owned', options).title, cardTitle('owned', options).note, 'owned', owned.best.setup, session.profile.levels);
  if (farm.best && (!owned.best || setupKey(farm.best.setup) !== setupKey(owned.best.setup))) {
    addCard('farm', cardTitle('farm', options).title, cardTitle('farm', options).note, 'farm', farm.best.setup, session.profile.levels);
  }
  if (bis.best) addCard('bis', cardTitle('bis', options).title, cardTitle('bis', options).note, 'bis', bis.best.setup, bisLevels);

  const saved = own.slice(1).map(({ key, title, setup }) => quick(key, title, ownedSearch.evaluate(setup)));
  const bestPerStyle = Object.entries(owned.perStyle).map(([style, candidate]) => quick(`style:${style}`, style, candidate))
    .sort((a, b) => b.value - a.value);
  const otherLoadouts = ownedSearch.alternatives(owned.best?.setup ?? null).map((candidate, index) => quick(`other:${index}`, describeLoadout(session.data, candidate.setup), candidate));

  progress('Working out what to improve', 0.9);
  const base = owned.best ?? ownedSearch.evaluate(live.setup);
  const improve = improvements(session, context, encounter, options, base, liveEstimate);

  const selected = cards.find((card) => card.key === 'owned') ?? cards[0];
  session.rememberSearcher(searchKey('owned', target, options), ownedSearch);
  session.rememberSearcher(searchKey('farm', target, options), farmSearch);
  session.rememberSearcher(searchKey('bis', target, options), bisSearch);
  const detail = describeDetail(ownedSearch, selected.key, selected.setup, 'owned', selected.sim);
  return {
    target: targetInfo(session, target, area),
    onSlayerTask,
    cards,
    saved,
    bestPerStyle,
    otherLoadouts,
    improve,
    detail,
    evaluations,
    ms: performance.now() - started,
  };
}

function describeDetail(searcher: Searcher, key: string, setup: Setup, pool: PoolKind, sim: SimSummary): Detail {
  const candidate = searcher.evaluate(setup);
  return {
    key,
    setup,
    pool,
    value: goalValue(sim, searcher.goal),
    pieces: searcher.pieceByPiece(setup),
    choices: searcher.choicesPerSlot(setup),
    sim,
    estimate: candidate.estimate,
  };
}

/** Piece by piece, other choices per slot and a fresh simulation for any loadout (also "Try a swap"). */
export function detail(session: CombatSession, target: Target, options: CombatOptions, key: string, setup: Setup, pool: PoolKind,
  change: { id: string; choice: string | null } | null = null): Detail {
  const found = session.encounter(target);
  if (!found) throw new Error('That enemy or dungeon is not in this game data.');
  const onSlayerTask = resolveSlayer(session, target, options);
  const levels = pool === 'bis' ? session.bisLevels(options) : session.profile.levels;
  const context = session.fightContext(found.area, onSlayerTask, levels);
  let searcher = session.searcherFor(searchKey(pool, target, options));
  if (!searcher) {
    const live = estimate(context, session.profile.live, found.encounter);
    searcher = new Searcher(context, found.encounter, options.goal, options.prefer, session.pool(pool, options, live), [], performance.now() + 4000);
  }
  const chosen = change ? searcher.apply(setup, change.id, change.choice) ?? cloneSetup(setup) : cloneSetup(setup);
  return describeDetail(searcher, key, chosen, pool, simulated(context, chosen, found.encounter));
}

function improvements(session: CombatSession, context: FightContext, encounter: Encounter, options: CombatOptions, base: Candidate, live: Estimate): Improvements {
  const data = session.data;
  const owned = session.profile.owned;
  const upgrades = session.pool('upgrades', options, live);
  const searcher = new Searcher(context, encounter, options.goal, options.prefer, upgrades, options.mustUse, performance.now() + 3000);
  const baseValue = searcher.evaluate(base.setup).value;
  const items: Improvements['items'] = [];
  const style = styleOf(data, base.setup);
  const candidates = [...upgrades.equipment.values()].flat().map((item) => item.id)
    .concat(upgrades.potions.map((tool) => tool.id), upgrades.utilities.map((tool) => tool.id))
    .filter((item) => (owned[item] ?? 0) === 0);
  for (const item of candidates) {
    const equip = data.equipment.get(item);
    if (equip?.slot === 'Weapon' && weaponStyle(data, equip) !== style) continue;
    const result = searcher.bestWith(base.setup, item);
    if (!result || !result.estimate.safe || result.value <= baseValue * 1.005) continue;
    const got = session.acquirer.get(item);
    if (got.hours === null && got.status !== 'locked') continue;
    items.push({ item, hours: got.hours, how: got.how, status: got.status, gain: result.value - baseValue, value: result.value, slot: equip?.slot ?? data.tools.get(item)?.slotType.replace('Combat', '') ?? '' });
    if (searcher.outOfTime) break;
  }
  items.sort((a, b) => b.gain - a.gain);

  const levels: Improvements['levels'] = [];
  const skills = ['Attack', 'Strength', 'Defence', 'Hitpoints', 'Ranged', 'Magic', 'Prayer'];
  for (const skill of skills) {
    const from = session.profile.levels[skill] ?? 1;
    for (const step of [1, 5, 10]) {
      const to = Math.min(MAX_LEVEL, from + step);
      if (to === from) continue;
      const result = estimate({ ...context, levels: { ...context.levels, [skill]: to } }, base.setup, encounter);
      const gain = goalValue(result, options.goal) - baseValue;
      if (result.safe && gain > baseValue * 0.001) levels.push({ skill, from, to, gain });
      if (to === MAX_LEVEL) break;
    }
  }

  // Items you own but cannot use yet, and what they would add at the level that unlocks them.
  const unlocks: Improvements['unlocks'] = [];
  for (const [item, count] of Object.entries(owned)) {
    if (count <= 0) continue;
    const requirements = data.equipment.get(item)?.requirements ?? data.tools.get(item)?.requirements;
    if (!requirements || levelsMet(requirements, context.levels)) continue;
    const short = Object.entries(requirements.levels).filter(([skill, level]) => (context.levels[skill] ?? 1) < level);
    if (short.length !== 1) continue;
    const [skill, level] = short[0];
    if (level - (context.levels[skill] ?? 1) > 20) continue;
    const raised = { ...context.levels, [skill]: level };
    const raisedPool = session.pool('owned', options, live, raised);
    const raisedSearch = new Searcher({ ...context, levels: raised }, encounter, options.goal, options.prefer, raisedPool, options.mustUse, performance.now() + 500);
    const without = raisedSearch.evaluate(base.setup).value;
    const result = raisedSearch.bestWith(base.setup, item);
    if (result && result.estimate.safe && result.value > without * 1.005) unlocks.push({ skill, level, item, gain: result.value - without });
  }
  unlocks.sort((a, b) => b.gain - a.gain);
  return { items: items.slice(0, 20), levels, unlocks: unlocks.slice(0, 10), path: gearPath(session, context, encounter, options, base, live), pathLevels: PATH_LEVELS, base: baseValue };
}

/**
 * The next gear for each slot as your levels rise: every item you could get (or have) that needs levels you are
 * at most `PATH_LEVELS` short of, tried in your best loadout at exactly those levels. In each slot the items are
 * taken in the order you reach them, and one is kept when it beats everything before it there.
 */
function gearPath(session: CombatSession, context: FightContext, encounter: Encounter, options: CombatOptions, base: Candidate, live: Estimate): Improvements['path'] {
  const data = session.data;
  const owned = session.profile.owned;
  const style = styleOf(data, base.setup);
  const deadline = performance.now() + 2500;
  const now = context.levels;
  const searchers = new Map<string, { searcher: Searcher; base: number }>();
  const searcherAt = (levels: Record<string, number>) => {
    const key = JSON.stringify(Object.entries(levels).filter(([skill, level]) => level !== (now[skill] ?? 1)).sort());
    let found = searchers.get(key);
    if (!found) {
      const searcher = new Searcher({ ...context, levels }, encounter, options.goal, options.prefer, session.pool('upgrades', options, live, levels), options.mustUse, deadline);
      found = { searcher, base: searcher.evaluate(base.setup).value };
      searchers.set(key, found);
    }
    return found;
  };
  // Items that need more levels than you have, but no more than PATH_LEVELS more in any skill.
  const ahead: { item: string; slot: string; needs: { skill: string; level: number }[]; reach: number }[] = [];
  for (const equip of data.equipment.values()) {
    if (equip.slot === 'Weapon' ? weaponStyle(data, equip) !== style : false) continue;
    if (options.dontUse.includes(equip.id)) continue;
    const needs = Object.entries(equip.requirements.levels).filter(([skill, level]) => level > (now[skill] ?? 1))
      .map(([skill, level]) => ({ skill, level }));
    if (needs.length === 0 || needs.some(({ skill, level }) => level - (now[skill] ?? 1) > PATH_LEVELS)) continue;
    if ((owned[equip.id] ?? 0) <= 0 && !session.acquirer.obtainable(equip.id)) continue;
    ahead.push({ item: equip.id, slot: equip.slot, needs, reach: Math.max(...needs.map(({ skill, level }) => level - (now[skill] ?? 1))) });
  }
  const toGetOne = (item: string): ItemToGet => {
    if ((owned[item] ?? 0) > 0) return { item, hours: 0, how: 'In your bank', status: 'owned' };
    const { hours, how, status } = session.acquirer.get(item);
    return { item, hours, how, status };
  };
  const path: Improvements['path'] = [];
  const bySlot = new Map<string, typeof ahead>();
  for (const entry of ahead) bySlot.set(entry.slot, [...(bySlot.get(entry.slot) ?? []), entry]);
  for (const [slot, entries] of bySlot) {
    // Items that unlock at the same point compete, and the best of them is the step; each step is tried at the
    // levels of the steps before it too, and kept only if it beats the last one there.
    const groups = new Map<number, typeof entries>();
    for (const entry of entries) groups.set(entry.reach, [...(groups.get(entry.reach) ?? []), entry]);
    let previous: { item: string; levels: Record<string, number> } | null = null;
    let steps = 0;
    for (const reach of [...groups.keys()].sort((a, b) => a - b)) {
      if (steps >= PATH_STEPS || performance.now() > deadline) break;
      let best: { entry: (typeof entries)[number]; value: number; levels: Record<string, number>; base: number; prior: number; got: ItemToGet } | null = null;
      for (const entry of groups.get(reach)!) {
        const levels: Record<string, number> = { ...now, ...(previous?.levels ?? {}) };
        for (const { skill, level } of entry.needs) levels[skill] = Math.max(levels[skill] ?? 1, level);
        const { searcher, base: baseValue } = searcherAt(levels);
        const result = searcher.bestWith(base.setup, entry.item);
        if (!result || !result.estimate.safe) continue;
        const prior: number = previous ? Math.max(baseValue, searcher.bestWith(base.setup, previous.item)?.value ?? 0) : baseValue;
        if (result.value <= prior * 1.01) continue;
        const got = toGetOne(entry.item);
        const ratio = result.value / baseValue;
        const bestRatio = best ? best.value / best.base : 0;
        // Within half a percent of each other, the one that is easier to get wins.
        const closeCall = best && Math.abs(ratio - bestRatio) <= bestRatio * 0.005;
        const easier = best && STATUS_ORDER.indexOf(got.status) < STATUS_ORDER.indexOf(best.got.status);
        if (!best || (closeCall ? easier : ratio > bestRatio)) best = { entry, value: result.value, levels, base: baseValue, prior, got };
      }
      if (!best) continue;
      path.push({
        ...best.got, slot: slotLabel(slot), needs: best.entry.needs, gain: best.value - best.base, base: best.base,
        previous: previous?.item ?? null, overPrevious: previous ? best.value / best.prior - 1 : 0,
      });
      previous = { item: best.entry.item, levels: best.levels };
      steps++;
    }
  }
  const order = data.slots.map((entry) => slotLabel(entry.fits));
  return path.sort((a, b) => (order.indexOf(a.slot) - order.indexOf(b.slot))
    || Math.max(...a.needs.map((need) => need.level)) - Math.max(...b.needs.map((need) => need.level)));
}

export function describeLoadout(data: CombatData, setup: Setup): string {
  const weapon = setup.equipment.Weapon ? data.itemName(setup.equipment.Weapon) : 'Unarmed';
  const extra = setup.spell ? data.spells.get(setup.spell)?.name : setup.equipment.Ammo ? data.itemName(setup.equipment.Ammo) : null;
  return extra ? `${weapon} + ${extra}` : weapon;
}

/** Where to train, dungeons or Slayer tasks, ranked by the goal with the best of your own loadouts. */
export function overview(session: CombatSession, tab: 'train' | 'dungeons' | 'slayer', options: CombatOptions): OverviewRow[] {
  const data = session.data;
  const own = session.ownLoadouts();
  const targets: Target[] = tab === 'dungeons'
    ? [...data.areas.values()].filter((area) => area.kind === 'dungeon' && area.waves.length > 0).map((area) => ({ kind: 'dungeon', id: area.id }))
    : tab === 'slayer'
      ? Object.keys(session.profile.slayerTasks).map((id) => ({ kind: 'enemy', id }))
      : [...new Set([...data.areas.values()].filter((area) => area.kind === 'area').flatMap((area) => area.enemies))]
        .filter((id) => data.enemies.has(id)).map((id) => ({ kind: 'enemy', id }));
  const rows: OverviewRow[] = [];
  for (const target of targets) {
    const found = session.encounter(target);
    if (!found) continue;
    const onSlayerTask = resolveSlayer(session, target, options);
    const context = session.fightContext(found.area, onSlayerTask);
    let best: { title: string; result: Estimate; value: number } | null = null;
    for (const { title, setup } of own) {
      const result = estimate(context, setup, found.encounter);
      const value = goalValue(result, options.goal);
      const ok = result.safe && result.problems.length === 0;
      const bestOk = best ? best.result.safe && best.result.problems.length === 0 : false;
      if (!best || (ok && !bestOk) || (ok === bestOk && value > best.value)) best = { title, result, value };
    }
    if (!best) continue;
    const info = targetInfo(session, target, found.area);
    const task = info.task;
    const killsPerHour = best.result.killsPerHour;
    rows.push({
      kind: target.kind,
      id: target.id,
      name: info.name,
      area: target.kind === 'enemy' ? info.area : null,
      unlocked: info.unlocked,
      value: best.value,
      runsPerHour: best.result.runsPerHour,
      gpPerHour: best.result.gpPerHour,
      xpPerHour: Object.values(best.result.xpPerHour).reduce((sum, value) => sum + value, 0),
      safe: best.result.safe && best.result.problems.length === 0,
      biggestHit: best.result.biggestHit,
      hpAtAutoEat: best.result.hpAtAutoEat,
      loadout: best.title,
      task: task ? { ...task, hoursLeft: killsPerHour > 0 ? (task.total - task.done) / killsPerHour : null } : null,
    });
  }
  return rows.sort((a, b) => Number(b.unlocked) - Number(a.unlocked) || Number(b.safe) - Number(a.safe) || b.value - a.value);
}

export interface CatalogEnemy { id: string; name: string; area: string | null; areaId: string | null; category: string; hp: number; style: string; unlocked: boolean }
export interface CatalogDungeon { id: string; name: string; enemies: number; unlocked: boolean; lockedReason: string | null }

/** Names and lists the page needs to show the engine's answers: sent once per save. */
export interface Catalog {
  names: Record<string, string>;
  /** Sell value of anything a fight can drop or use (a chest counts as what is inside). */
  prices: Record<string, number>;
  owned: Record<string, number>;
  levels: Record<string, number>;
  enemies: CatalogEnemy[];
  dungeons: CatalogDungeon[];
  equipment: { id: string; name: string; slot: string; style: string }[];
  tools: { id: string; name: string; slot: string }[];
  slots: { id: string; label: string; x: number; y: number }[];
  stances: { id: string; name: string; style: string }[];
  liveName: string;
  loadouts: { key: string; title: string }[];
  slayerTasks: { enemy: string; master: string; done: number; total: number }[];
}

export function catalog(session: CombatSession): Catalog {
  const data = session.data;
  const names: Record<string, string> = Object.fromEntries(data.itemNames);
  for (const map of [data.prayers, data.spells, data.imbuements, data.stances, data.enemies, data.areas] as Map<string, { id: string; name: string }>[]) {
    for (const entry of map.values()) names[entry.id] ??= entry.name;
  }
  const prices: Record<string, number> = {};
  for (const id of data.itemNames.keys()) {
    const value = itemValue(data, id);
    if (value > 0) prices[id] = value;
  }
  const enemies: CatalogEnemy[] = [];
  const seen = new Set<string>();
  for (const area of data.areas.values()) {
    if (area.kind !== 'area') continue;
    for (const id of area.enemies) {
      const def = data.enemies.get(id);
      if (!def || seen.has(id)) continue;
      seen.add(id);
      const home = session.areaFor(id);
      enemies.push({
        id, name: def.name, area: home?.name ?? null, areaId: home?.id ?? null, category: home?.category ?? area.category,
        hp: (def.levels.Hitpoints ?? 1) * 10, style: data.stances.get(def.stance)?.style ?? 'Melee',
        unlocked: (!home || session.unlocked(home.requirements)) && session.unlocked(def.requirements),
      });
    }
  }
  const dungeons: CatalogDungeon[] = [...data.areas.values()].filter((area) => area.kind === 'dungeon' && area.waves.length > 0).map((area) => ({
    id: area.id, name: area.name, enemies: data.dungeonLineup(area).reduce((sum, entry) => sum + entry.count, 0),
    unlocked: session.unlocked(area.requirements), lockedReason: session.lockedReason(area.requirements),
  }));
  return {
    names,
    prices,
    owned: session.profile.owned,
    levels: session.profile.levels,
    enemies,
    dungeons,
    equipment: [...data.equipment.values()].map((item) => ({ id: item.id, name: item.name, slot: item.slot, style: item.slot === 'Weapon' ? weaponStyle(data, item) : '' })),
    tools: [...data.tools.values()].map((tool) => ({ id: tool.id, name: tool.name, slot: tool.slotType })),
    slots: data.slots.map((slot) => ({ id: slot.id, label: slotLabel(slot.id), x: slot.grid.x, y: slot.grid.y })),
    stances: [...data.stances.values()].map((stance) => ({ id: stance.id, name: stance.name, style: stance.style })),
    liveName: session.profile.liveName,
    loadouts: session.ownLoadouts().map(({ key, title }) => ({ key, title })),
    slayerTasks: Object.entries(session.profile.slayerTasks).map(([enemy, task]) => ({ enemy, master: session.context.name('SlayerMaster', task.master), done: task.done, total: task.total })),
  };
}

/** The item a skill recipe makes first: its Product, or the first of its Products. */
function mainProductItem(recipe: GameObject): string | null {
  const product = recipe.Product && typeof recipe.Product === 'object' ? (recipe.Product as { Item?: unknown }).Item : undefined;
  const first = Array.isArray(recipe.Products) ? (recipe.Products[0] as { Item?: unknown } | undefined)?.Item : undefined;
  return short(product ?? first) || null;
}

// ---- Time to get items ------------------------------------------------------------------------------------------

export interface ItemTiming {
  item: string;
  /** How many the bank holds now. */
  owned: number;
  /** The quickest way to one more than the bank holds. */
  next: Acquisition;
  /** How many more `sources` are timed for. */
  count: number;
  /** Every source, in the order Item sources lists them, each with how long `count` more take from it. */
  sources: SourceTiming[];
}

/** At most this many items are timed per request: a gear family's ladder fits, a whole bank does not. */
const MAX_TIMED_ITEMS = 80;

/**
 * How long the player would take to get more of each item, from every source, with their own kill rates, tools and
 * bonuses: `count` more from each source, and one more by the quickest way.
 */
export function acquireTimes(session: CombatSession, items: string[], count = 1): Record<string, ItemTiming> {
  const out: Record<string, ItemTiming> = {};
  const want = Math.max(1, Math.round(Number.isFinite(count) ? count : 1));
  for (const item of [...new Set(items.map(short))].slice(0, MAX_TIMED_ITEMS)) {
    if (!item) continue;
    out[item] = { item, owned: session.profile.owned[item] ?? 0, next: session.acquirer.get(item, 0, true), count: want, sources: session.acquirer.sources(item, want) };
  }
  return out;
}
