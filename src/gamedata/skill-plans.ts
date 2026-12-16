// Plans built on the rate models: the fastest route to a skill level, what an
// upgrade costs to get, and which Mastery Guild rank is closest across skills.
//
// All of it uses the same game recipes and save bonuses as Skill setup, so a
// game update's new recipes and changed numbers come through here too.

import { levelForXp, xpAtLevel, xpAtLevelTable } from '../data/xp-table.ts';
import { actionTotals, bonusesFor, type ActiveBonus } from './bonuses.ts';
import type { RankedSource } from './item-sources.ts';
import { guildSkills } from './mastery-guild.ts';
import { shortId, type ProgressContext, type RequirementResult } from './requirements.ts';
import { actionRate, recipeAccess, recipeScope, skillRecipes, type ActionRate, type SkillRecipe } from './skill-rates.ts';
import type { CombatRates } from './combat-tasks.ts';
import { guildPlan, hasIngredients, type TaskEstimate } from './skill-setup.ts';

const num = (value: unknown, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const entityOf = (skill: string) => (skill.includes(':') ? skill : `MelvorBase:${skill}`);
/** A recipe whose bank stock lasts less than this (in hours) waits until bigger stocks are used up. */
const SMALL_STOCK_HOURS = 5 / 60;

/** An item a plan uses, against what the bank (or wallet) holds. */
export interface MaterialNeed {
  item: string;
  name: string;
  need: number;
  have: number;
}

// Skill recipes are rebuilt from the game data on each call; plans ask for the same skills many times.
const recipeCache = new WeakMap<ProgressContext, Map<string, SkillRecipe[]>>();
function recipesOf(context: ProgressContext, entity: string): SkillRecipe[] {
  let byEntity = recipeCache.get(context);
  if (!byEntity) recipeCache.set(context, byEntity = new Map());
  let recipes = byEntity.get(entity);
  if (!recipes) byEntity.set(entity, recipes = skillRecipes(context, entity));
  return recipes;
}

function ingredients(recipe: SkillRecipe): { item: string; quantity: number }[] {
  const items = isRecord(recipe.object.Ingredients) && Array.isArray(recipe.object.Ingredients.Items) ? recipe.object.Ingredients.Items : [];
  return (items as { Item?: unknown; Quantity?: unknown }[])
    .flatMap((entry) => (typeof entry.Item === 'string' ? [{ item: shortId(entry.Item), quantity: num(entry.Quantity, 1) }] : []));
}

function addNeed(needs: Map<string, MaterialNeed>, context: ProgressContext, item: string, amount: number) {
  const entry = needs.get(item) ?? { item, name: context.name('Item', item), need: 0, have: context.banked(item) };
  entry.need += amount;
  needs.set(item, entry);
}

// ---------------------------------------------------------------------------
// Fastest route to a level

export interface RouteStep {
  /** Levels this step covers, from `from` up to `to`. */
  from: number;
  to: number;
  recipe: SkillRecipe;
  rate: ActionRate;
  xpPerHour: number;
  xp: number;
  actions: number;
  seconds: number;
  materials: MaterialNeed[];
}

export interface LevelRoute {
  from: number;
  target: number;
  xp: number;
  seconds: number;
  steps: RouteStep[];
  /** Every ingredient the route uses, against the bank. */
  materials: MaterialNeed[];
  /** The level where no open recipe with a rate model is left, if the route stops short. */
  stuck: number | null;
}

/** Whether a recipe is open at a level of its own skill: every unmet requirement is that skill's level, at or below `level`. */
export function openAtLevel(access: RequirementResult, entity: string, level: number): boolean {
  return access.groups.every((group) => group.status !== 'unmet' || group.options.some((option) => {
    const component = isRecord(option.data?.Component) ? option.data.Component : null;
    return option.status !== 'unmet' || (option.type === 'Level' && component?.Entity === entity && num(option.data?.Level, Infinity) <= level);
  }));
}

/**
 * Level by level, the recipe with the best XP per hour that is open by then,
 * with your current bonuses. A recipe whose level you reach on the way joins
 * the route at that level. With `fromBank`, the route only uses what the bank
 * holds: it takes the best recipe until that stock runs out, then the next
 * best, and stops where nothing is left. Skills that run on their own timers
 * (Farming, Ranching) have no route: their XP depends on how many plots or
 * animals run.
 */
export function levelRoute(context: ProgressContext, entity: string, target: number, all: ActiveBonus[], options: { fromBank?: boolean } = {}): LevelRoute | null {
  const startXp = context.save.skills.find((skill) => skill.name === shortId(entity))?.xp ?? 0;
  const from = levelForXp(startXp);
  const goal = Math.min(xpAtLevelTable.length, Math.max(from + 1, Math.round(target)));
  if (from >= xpAtLevelTable.length) return null;
  const bonuses = bonusesFor(all, entity);
  const candidates = recipesOf(context, entity).flatMap((recipe) => {
    const rate = actionRate(recipe, actionTotals(bonuses, recipeScope(recipe)));
    if (!rate || rate.per || !(rate.seconds > 0) || !(rate.xp > 0)) return [];
    if (options.fromBank && !hasIngredients(context, recipe.object)) return [];
    return [{ recipe, rate, access: recipeAccess(context, recipe), xpPerHour: rate.xp * 3600 / rate.seconds, uses: ingredients(recipe) }];
  });
  if (candidates.length === 0) return null;

  const steps: RouteStep[] = [];
  const stock = new Map<string, number>();
  const left = (item: string) => stock.get(item) ?? context.banked(item);
  // The XP the bank can still supply for a recipe, in whole actions; unlimited for recipes without ingredients.
  const supply = (candidate: (typeof candidates)[number]) => {
    if (!options.fromBank || candidate.uses.length === 0) return Infinity;
    const actions = Math.min(...candidate.uses.map(({ item, quantity }) => left(item) / (quantity * candidate.rate.inputShare)));
    return actions >= 1 ? actions * candidate.rate.xp : 0;
  };
  const byRate = [...candidates].sort((a, b) => b.xpPerHour - a.xpPerHour);
  const goalXp = xpAtLevel(goal);
  let stuck: number | null = null;
  let xp = startXp;
  while (xp < goalXp) {
    const level = levelForXp(xp);
    const levelEnd = Math.min(xpAtLevel(level + 1), goalXp);
    // The best open recipe the bank can still supply; when its stock runs out mid-level, the next best takes over.
    // Stock that would last under a few minutes is left for the end, so the route is not a string of tiny steps.
    let best: (typeof candidates)[number] | null = null;
    let reach = 0;
    for (const enough of [true, false]) {
      for (const candidate of byRate) {
        if (!openAtLevel(candidate.access, entity, level)) continue;
        const can = supply(candidate);
        if (can > 0 && (!enough || can >= Math.min(levelEnd - xp, candidate.xpPerHour * SMALL_STOCK_HOURS))) { best = candidate; reach = can; break; }
      }
      if (best) break;
    }
    if (!best) { stuck = level; break; }
    let gain = Math.min(levelEnd - xp, reach);
    if (levelEnd - (xp + gain) < 1e-6) gain = levelEnd - xp;
    if (options.fromBank) {
      for (const { item, quantity } of best.uses) stock.set(item, left(item) - quantity * (gain / best.rate.xp) * best.rate.inputShare);
    }
    xp += gain;
    const reached = xp >= levelEnd ? levelForXp(levelEnd) : level;
    const last = steps.at(-1);
    if (last && last.recipe.id === best.recipe.id) {
      last.to = reached;
      last.xp += gain;
    } else {
      steps.push({ from: level, to: reached, recipe: best.recipe, rate: best.rate, xpPerHour: best.xpPerHour, xp: gain, actions: 0, seconds: 0, materials: [] });
    }
  }

  const total = new Map<string, MaterialNeed>();
  for (const step of steps) {
    step.actions = step.xp / step.rate.xp;
    step.seconds = step.actions * step.rate.seconds;
    const own = new Map<string, MaterialNeed>();
    for (const { item, quantity } of ingredients(step.recipe)) {
      addNeed(own, context, item, quantity * step.actions * step.rate.inputShare);
      addNeed(total, context, item, quantity * step.actions * step.rate.inputShare);
    }
    step.materials = [...own.values()];
  }
  return {
    from, target: goal, xp: xp - startXp,
    seconds: steps.reduce((sum, step) => sum + step.seconds, 0),
    steps, materials: [...total.values()], stuck,
  };
}

// ---------------------------------------------------------------------------
// What an upgrade costs to get

export interface UpgradeCost {
  kind: 'make' | 'shop';
  /** For a made item: the skill, one action's seconds with your bonuses in that skill, and how many it makes on average. */
  skill?: string;
  seconds?: number | null;
  yield?: number;
  /** One action's ingredients as the recipe lists them, or the shop price, against what you hold. */
  costs: MaterialNeed[];
}

/** What it takes to get one of an item from its best source, when that is a modelled recipe or a shop purchase. */
export function upgradeCost(context: ProgressContext, source: RankedSource | null, all: ActiveBonus[]): UpgradeCost | null {
  if (!source) return null;
  if (source.kind === 'make' && source.skill) {
    const entity = entityOf(source.skill);
    const recipe = recipesOf(context, entity).find((entry) => entry.id === shortId(source.id));
    if (!recipe) return null;
    const rate = actionRate(recipe, actionTotals(bonusesFor(all, entity), recipeScope(recipe)));
    return {
      kind: 'make', skill: shortId(entity),
      seconds: rate?.seconds ?? null,
      yield: rate && rate.products > 0 ? rate.products : 1,
      costs: ingredients(recipe).map(({ item, quantity }) => ({ item, name: context.name('Item', item), need: quantity, have: context.banked(item) })),
    };
  }
  if (source.kind === 'shop') {
    const purchase = context.object('ShopPurchase', source.id);
    const costs = isRecord(purchase?.Costs) ? purchase.Costs : {};
    const items = Array.isArray(costs.Items) ? costs.Items as { Item?: unknown; Quantity?: unknown }[] : [];
    const currencies = Array.isArray(costs.Currencies) ? costs.Currencies as { Currency?: unknown; Quantity?: unknown }[] : [];
    return {
      kind: 'shop',
      costs: [
        ...currencies.flatMap((entry) => (typeof entry.Currency === 'string'
          ? [{ item: shortId(entry.Currency), name: context.name('Currency', entry.Currency), need: num(entry.Quantity), have: walletAmount(context, entry.Currency) }] : [])),
        ...items.flatMap((entry) => (typeof entry.Item === 'string'
          ? [{ item: shortId(entry.Item), name: context.name('Item', entry.Item), need: num(entry.Quantity, 1), have: context.banked(entry.Item) }] : [])),
      ],
    };
  }
  return null;
}

function walletAmount(context: ProgressContext, currency: string): number {
  const wallet = context.save.wallet ?? {};
  const value = wallet[currency] ?? wallet[shortId(currency)] ?? wallet[entityOf(shortId(currency))]
    ?? (shortId(currency) === 'GoldPieces' ? context.save.gp : undefined);
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? amount : 0;
}

// ---------------------------------------------------------------------------
// The closest Mastery Guild rank across skills

export interface GuildOutlook {
  entity: string;
  skill: string;
  rank: string;
  earned: number;
  total: number;
  next: string | null;
  pointsNeeded: number;
  /** Hours for the quickest estimable tasks towards the next rank, and whether they cover all the points. */
  hours: number | null;
  covers: boolean;
  tasks: number;
  rewards: string[];
  /** How the estimate was made when that matters: Farming tasks are timed on one plot. */
  note: string | null;
}

/** Every guild's next rank with the quickest estimated way to it: ranks the estimates fully reach first, soonest first. */
function outlookNote(tasks: TaskEstimate[], combat: CombatRates | null): string | null {
  if (tasks.some((task) => task.note?.includes('one plot'))) return 'harvests timed on one plot';
  if (combat && tasks.some((task) => task.combat)) return 'fights timed with your own loadouts';
  return null;
}

export function guildOutlook(context: ProgressContext, all: ActiveBonus[], combat: CombatRates | null = null): GuildOutlook[] {
  return guildSkills(context).flatMap((entity) => {
    const plan = guildPlan(context, entity, bonusesFor(all, entity), combat);
    if (!plan) return [];
    const { progress } = plan;
    return [{
      entity, skill: shortId(entity), rank: progress.ranks[progress.rankIndex]?.name ?? '—', earned: progress.earned, total: progress.total,
      next: plan.next?.name ?? null, pointsNeeded: plan.pointsNeeded,
      hours: plan.quickest?.hours ?? null, covers: !!plan.quickest && plan.quickest.points >= plan.pointsNeeded, tasks: plan.quickest?.tasks ?? 0,
      rewards: plan.rewards,
      note: outlookNote(plan.tasks.slice(0, plan.quickest?.tasks ?? 0), combat),
    }];
  }).sort((a, b) => Number(!a.next) - Number(!b.next) || Number(b.covers) - Number(a.covers)
    || (a.hours ?? Infinity) - (b.hours ?? Infinity) || a.pointsNeeded - b.pointsNeeded);
}
