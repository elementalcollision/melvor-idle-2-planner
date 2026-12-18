// One skill's setup: what its bonuses add up to, which toolbelt gear would help
// most, and the quickest way to the next Mastery Guild rank.

import {
  actionTotals, affectsAction, bonusesFor, collectBonuses, itemBonuses, reachesAction, toolbeltItem, type ActionTotals, type ActiveBonus,
} from './bonuses.ts';
import type { AgilityModifiers } from '../data/agility.ts';
import { combatTaskTime, combatXpRate, isCombatGoal, type CombatRates } from './combat-tasks.ts';
import { xpAtLevel, xpAtLevelTable } from '../data/xp-table.ts';
import type { GameObject } from './game-data.ts';
import type { GuildProgress, GuildRank } from './mastery-guild.ts';
import { describeBonuses } from './modifiers.ts';
import { rankedSources, type ItemIndex, type RankedSource } from './item-sources.ts';
import { evaluateRequirements, shortId, type ProgressContext, type RequirementResult } from './requirements.ts';
import { actionRate, firstTrapChance, isRateStat, perHour, recipeAccess, recipeScope, skillRecipes, type ActionRate, type SkillRecipe } from './skill-rates.ts';

export interface RecipeRate {
  recipe: SkillRecipe;
  access: RequirementResult;
  rate: ActionRate | null;
  xpPerHour: number | null;
  productsPerHour: number | null;
}

export interface SetupSlot {
  id: string;
  name: string;
  type: string;
  x: number;
  y: number;
  /** Requirements to unlock the slot, when it is not open yet. */
  locked: RequirementResult | null;
  current: { item: string; name: string; quantity: number; potion: boolean } | null;
  bonuses: ActiveBonus[];
}

export interface GearOption {
  item: string;
  name: string;
  owned: number;
  equipped: boolean;
  requirements: RequirementResult;
  bonuses: ActiveBonus[];
  /** Change in XP per hour on the chosen recipe against the slot's current item, as a fraction; null when not modelled. */
  xpGain: number | null;
  outputGain: number | null;
  /** Bonuses that do not change the chosen recipe's rates (other recipes, drops, other skills). */
  uncounted: ActiveBonus[];
  source: RankedSource | null;
}

export interface TaskEstimate {
  id: string;
  label: string;
  category: string;
  points: number;
  progress: number;
  max: number;
  /** Seconds left with the current setup, when the task is a count of one modelled recipe. */
  seconds: number | null;
  /** The recipe the task counts, when its level or another requirement is not met yet. */
  blocked: string | null;
  /** How the estimate was made, when that is not plain: the recipe used, one farm plot… */
  note: string | null;
  /** Timed from fights with the player's own loadouts. */
  combat?: boolean;
}

export interface GuildPlan {
  progress: GuildProgress;
  next: GuildRank | null;
  pointsNeeded: number;
  /** What the next rank gives: bonuses, items and slots. */
  rewards: string[];
  tasks: TaskEstimate[];
  /** The quickest estimable open tasks towards the next rank: their points and hours. */
  quickest: { points: number; hours: number; tasks: number } | null;
}

export interface SkillSetup {
  entity: string;
  skill: string;
  level: number;
  bonuses: ActiveBonus[];
  recipes: RecipeRate[];
  reference: RecipeRate | null;
  totals: ActionTotals | null;
  slots: SetupSlot[];
  guild: GuildPlan | null;
}

const num = (value: unknown, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Skills with a toolbelt, in the game's order. Combat has its own simulator. */
export function setupSkills(context: ProgressContext): string[] {
  return Object.entries(context.data.EntityConfig ?? {})
    .filter(([entity, config]) => entity !== 'MelvorBase:Combat' && Array.isArray((config as Record<string, unknown>)?.ToolbeltSlots)
      && ((config as { ToolbeltSlots: unknown[] }).ToolbeltSlots.length > 0))
    .map(([entity]) => entity);
}

function rateFor(recipe: SkillRecipe, bonuses: ActiveBonus[], context: ProgressContext): RecipeRate {
  const rate = actionRate(recipe, actionTotals(bonuses, recipeScope(recipe)));
  const hourly = rate ? perHour(rate) : null;
  return { recipe, access: recipeAccess(context, recipe), rate, xpPerHour: hourly?.xp ?? null, productsPerHour: hourly?.products ?? null };
}

function slotsFor(context: ProgressContext, entity: string, bonuses: ActiveBonus[]): SetupSlot[] {
  const config = context.data.EntityConfig?.[entity] as { ToolbeltSlots?: { Id?: string }[] } | undefined;
  const equipped = context.save.toolbelts?.[entity] ?? {};
  return (config?.ToolbeltSlots ?? []).flatMap((entry) => {
    const slot = context.object('ToolbeltSlot', String(entry.Id ?? ''));
    if (!slot) return [];
    const unlock = evaluateRequirements(slot.UnlockRequirements, context);
    const held = equipped[`MelvorBase:${slot.Id}`] ?? equipped[slot.Id];
    const grid = isRecord(slot.GridPosition) ? slot.GridPosition : {};
    const type = shortId(String(slot.FitsType ?? slot.Id));
    return [{
      id: slot.Id,
      name: typeof slot.DisplayName === 'string' ? slot.DisplayName : slot.Id,
      type,
      x: num(grid.X),
      y: num(grid.Y),
      locked: unlock.status === 'met' ? null : unlock,
      current: held ? { item: shortId(held.item), name: context.name('Item', held.item), quantity: held.quantity, potion: toolbeltItem(context, held.item)?.consumable ?? false } : null,
      bonuses: bonuses.filter((bonus) => bonus.source.slot === slot.Id),
    }];
  }).sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Builds a skill's setup with every bonus the save shows. `referenceId` picks the recipe gains are measured on. */
export function skillSetup(context: ProgressContext, entity: string, referenceId?: string | null, all = collectBonuses(context)): SkillSetup {
  const bonuses = bonusesFor(all, entity);
  const recipes = skillRecipes(context, entity).map((recipe) => rateFor(recipe, bonuses, context));
  // Measure on the recipe asked for, else the one the character is doing now, else the best XP the bank can keep going.
  const activity = context.save.activity.kind && shortId(context.save.activity.kind) === shortId(entity) && context.save.activity.target
    ? shortId(context.save.activity.target) : null;
  const stocked = recipes.filter((entry) => entry.access.status !== 'unmet' && entry.xpPerHour !== null && hasIngredients(context, entry.recipe.object));
  const reference = recipes.find((entry) => entry.recipe.id === referenceId)
    ?? recipes.find((entry) => entry.recipe.id === activity && entry.xpPerHour !== null)
    ?? stocked.reduce<RecipeRate | null>((best, entry) => (!best || (entry.xpPerHour ?? 0) > (best.xpPerHour ?? 0) ? entry : best), null);
  return {
    entity,
    skill: shortId(entity),
    level: context.level(entity) ?? 1,
    bonuses,
    recipes,
    reference,
    totals: reference ? actionTotals(bonuses, recipeScope(reference.recipe)) : null,
    slots: slotsFor(context, entity, bonuses),
    guild: guildPlan(context, entity, bonuses),
  };
}

/** Whether the bank holds one action's worth of a recipe's ingredients (recipes without any always do). */
export function hasIngredients(context: ProgressContext, recipe: GameObject): boolean {
  const ingredients = isRecord(recipe.Ingredients) ? recipe.Ingredients.Items : null;
  return !Array.isArray(ingredients) || (ingredients as { Item?: unknown; Quantity?: unknown }[])
    .every((entry) => typeof entry.Item !== 'string' || context.banked(entry.Item) >= num(entry.Quantity, 1));
}

/** Every item that fits a slot, with what it would change on the reference recipe. */
export function slotOptions(context: ProgressContext, setup: SkillSetup, slot: SetupSlot, index: ItemIndex): GearOption[] {
  const without = setup.bonuses.filter((bonus) => bonus.source.slot !== slot.id);
  const reference = setup.reference;
  const scope = reference ? recipeScope(reference.recipe) : null;
  const base = reference ? actionRate(reference.recipe, actionTotals(setup.bonuses, scope!)) : null;
  const options: GearOption[] = [];
  for (const object of context.data.Objects.Item ?? []) {
    const info = toolbeltItem(context, object.Id);
    if (!info || info.slotType !== slot.type) continue;
    const bonuses = itemBonuses(context, object.Id, slot.id);
    const rate = reference && base ? actionRate(reference.recipe, actionTotals([...without, ...bonuses], scope!)) : null;
    const xpGain = rate && base ? (rate.xp / rate.seconds) / (base.xp / base.seconds) - 1 : null;
    const outputGain = rate && base ? (rate.products / rate.seconds) / (base.products / base.seconds) - 1 : null;
    options.push({
      item: object.Id,
      name: context.name('Item', object.Id),
      owned: context.banked(object.Id),
      equipped: slot.current?.item === object.Id,
      requirements: evaluateRequirements(info.requirements, context),
      bonuses,
      xpGain: xpGain === null ? null : round(xpGain),
      outputGain: outputGain === null ? null : round(outputGain),
      uncounted: scope ? bonuses.filter((bonus) => !affectsAction(bonus, scope) || !isRateStat(bonus.stat)) : bonuses,
      source: rankedSources(index, object.Id, context)[0] ?? null,
    });
  }
  return options.sort((a, b) => Number(b.equipped) - Number(a.equipped)
    || score(b) - score(a)
    || Number(b.owned > 0) - Number(a.owned > 0)
    || a.name.localeCompare(b.name));
}

/** Stats the rate model counts; anything else is listed beside the gain. */

const round = (value: number) => Math.round(value * 1e6) / 1e6;
const score = (option: GearOption) => Math.max(option.xpGain ?? 0, option.outputGain ?? 0) + (option.bonuses.length > 0 ? 1e-6 : 0);

/** Task goals that count one recipe, by goal type. */
/**
 * How a guild task's goal maps onto a skill's recipes: which recipes count
 * towards it, and how much one action adds. Goal fields name a recipe outright
 * (`Recipe`, `Animal`) or narrow by a field the recipes share (`Category`,
 * `PotionGroup`, a pickpocket's `Location` is its area).
 */
const GOAL_RECIPE_FIELDS: Record<string, string> = { Recipe: 'Id', Animal: 'Id', Target: 'Id' };
const GOAL_MATCH_FIELDS: Record<string, string> = {
  Category: 'Category', Subcategory: 'Subcategory', PotionGroup: 'PotionGroup', Potency: 'Potency', TargetType: 'RecipeType',
};
const COUNT_GOALS = new Set([
  'WoodcuttingCutTree', 'MiningMineRock', 'FishingFishRecipe', 'CookRecipe', 'ArtisanCreateRecipe', 'FiremakingBurnRecipe',
  'FarmingPlantRecipe', 'FarmingHarvestRecipe', 'HuntingTrapAnimal', 'HuntingTrapAnimalLocation', 'ThievingPickpocketTarget',
  'ThievingPickpocketTargetType', 'HerbloreBrewPotionGroup', 'HerbloreBrewPotionCategory',
]);

/** The skills whose recipes a goal type counts; Artisan goals could be any of the crafting skills. */
const GOAL_SKILLS: Record<string, string[]> = {
  WoodcuttingCutTree: ['Woodcutting'], MiningMineRock: ['Mining'], FishingFishRecipe: ['Fishing'], CookRecipe: ['Cooking'],
  FiremakingBurnRecipe: ['Firemaking'], FarmingPlantRecipe: ['Farming'], FarmingHarvestRecipe: ['Farming'],
  HuntingTrapAnimal: ['Hunting'], HuntingTrapAnimalLocation: ['Hunting'], ThievingPickpocketTarget: ['Thieving'],
  ThievingPickpocketTargetType: ['Thieving'], HerbloreBrewPotionGroup: ['Herblore'], HerbloreBrewPotionCategory: ['Herblore'],
  ArtisanCreateRecipe: ['Smithing', 'Fletching', 'Crafting', 'Runecrafting', 'Beastcrafting'],
  ArtisanCreateRecipeGoalCategory: ['Smithing', 'Fletching', 'Crafting', 'Runecrafting', 'Beastcrafting'],
  ArtisanCompleteStep: ['Smithing', 'Fletching', 'Crafting', 'Runecrafting', 'Beastcrafting'],
};

/** Skill entities whose recipes might count towards a goal of this type, for goals outside a guild. */
export function goalSkills(goalType: string): string[] {
  return (GOAL_SKILLS[goalType] ?? []).map((skill) => `MelvorBase:${skill}`);
}

/** Time left on a skill goal: the open recipe that gets there soonest, or failing that the soonest one still locked. */
export interface SkillGoalTime {
  seconds: number;
  /** The recipe used, when its level or another requirement is not met yet. */
  blocked: string | null;
  /** The recipe used when several count, and how the estimate was made when that is not plain. */
  note: string | null;
  recipe: string;
  /** How the estimate was made, without the recipe: one farm plot, first-attempt catches… */
  method: string | null;
}

/**
 * How long a count goal (cut, mine, make, steal…) takes on one skill's recipes with the player's bonuses for it;
 * null when no recipe of the skill counts towards it.
 */
export function skillGoalTime(context: ProgressContext, recipes: SkillRecipe[], bonuses: ActiveBonus[], goalType: string,
  data: Record<string, unknown>, remaining: number): SkillGoalTime | null {
  const fit = goalFit(context, goalType, data, recipes);
  let best: { seconds: number; recipe: SkillRecipe; open: boolean } | null = null;
  for (const candidate of fit?.recipes ?? []) {
    const totals = actionTotals(bonuses, recipeScope(candidate));
    const rate = actionRate(candidate, totals);
    const each = rate ? fit!.perAction(candidate, rate, totals) : 0;
    if (!rate || !(each > 0)) continue;
    const open = recipeAccess(context, candidate).status !== 'unmet';
    const time = (remaining / each) * rate.seconds;
    if (!best || (open && !best.open) || (open === best.open && time < best.seconds)) best = { seconds: time, recipe: candidate, open };
  }
  if (!best) return null;
  const many = (fit?.recipes.length ?? 0) > 1;
  return {
    seconds: best.seconds,
    blocked: best.open ? null : `${best.recipe.name} needs level ${best.recipe.level}`,
    note: [many ? best.recipe.name : null, fit?.note ?? null].filter(Boolean).join(', ') || null,
    recipe: best.recipe.name,
    method: fit?.note ?? null,
  };
}

interface GoalFit { recipes: SkillRecipe[]; perAction: (recipe: SkillRecipe, rate: ActionRate, totals: ActionTotals) => number; note?: string }

function goalFit(context: ProgressContext, type: string, data: Record<string, unknown>, recipes: SkillRecipe[]): GoalFit | null {
  const field = (object: GameObject, name: string) => (typeof object[name] === 'string' ? shortId(object[name] as string) : null);
  const matches = (recipe: SkillRecipe) => Object.entries(data).every(([key, value]) => {
    if (typeof value !== 'string' || !value) return true;
    const wanted = shortId(value);
    if (GOAL_RECIPE_FIELDS[key]) return recipe.id === wanted;
    // A pickpocket area is the target's category; a hunting area is the animal's location.
    if (key === 'Location') return (type === 'ThievingPickpocketTargetType' ? field(recipe.object, 'Category') : field(recipe.object, 'Location')) === wanted;
    if (GOAL_MATCH_FIELDS[key]) return field(recipe.object, GOAL_MATCH_FIELDS[key]) === wanted;
    if (key === 'GoalCategory') return Array.isArray(recipe.object.GoalCategories)
      && (recipe.object.GoalCategories as unknown[]).some((entry) => typeof entry === 'string' && shortId(entry) === wanted);
    return true;
  });
  const count = (_recipe: SkillRecipe, rate: ActionRate) => (data.UseOutputQuantity === true ? rate.products : 1);
  if (data.WithoutFail === true) {
    // Only catches on the first attempt count.
    return { recipes: recipes.filter(matches), perAction: (recipe, _rate, totals) => firstTrapChance(recipe, totals), note: 'counting first-attempt catches' };
  }
  if (COUNT_GOALS.has(type) || type === 'ArtisanCreateRecipeGoalCategory') {
    const fit: GoalFit = { recipes: recipes.filter(matches), perAction: count };
    return shortId(recipes[0]?.entity ?? '') === 'Farming' ? { ...fit, note: 'on one plot' } : fit;
  }
  if (type === 'ArtisanCompleteStep') {
    // Every step counts, skipped ones too; a recipe of n steps adds n.
    return { recipes: recipes.filter(matches), perAction: (recipe) => Math.max(1, num(recipe.object.Steps, 1)) };
  }
  if (type === 'ActionGainItemValue') {
    // The products' sale value in the goal's currency.
    const currency = typeof data.Currency === 'string' ? shortId(data.Currency) : 'GoldPieces';
    const value = (recipe: SkillRecipe) => {
      const product = (recipe.object.Product ?? (Array.isArray(recipe.object.Products) ? recipe.object.Products[0] : null)) as { Item?: unknown } | null;
      const item = typeof product?.Item === 'string' ? context.object('Item', product.Item) : undefined;
      const sells = item?.SellsFor as { Currency?: unknown; Quantity?: unknown } | undefined;
      return typeof sells?.Currency === 'string' && shortId(sells.Currency) === currency ? num(sells.Quantity) : 0;
    };
    return { recipes: recipes.filter((recipe) => value(recipe) > 0), perAction: (recipe, rate) => value(recipe) * rate.products, note: 'selling value of the products' };
  }
  if ((type === 'ArtisanPreserveItem' || type === 'PreserveHerbloreItem') && typeof data.Item === 'string') {
    // Each action saves its ingredients at the preservation chance.
    const item = shortId(data.Item);
    const uses = (recipe: SkillRecipe) => {
      const ingredients = isRecord(recipe.object.Ingredients) && Array.isArray(recipe.object.Ingredients.Items)
        ? recipe.object.Ingredients.Items as { Item?: unknown; Quantity?: unknown }[] : [];
      return ingredients.reduce((total, entry) => total + (typeof entry.Item === 'string' && shortId(entry.Item) === item ? num(entry.Quantity, 1) : 0), 0);
    };
    return {
      recipes: recipes.filter((recipe) => uses(recipe) > 0),
      perAction: (recipe, _rate, totals) => uses(recipe) * Math.min(0.8, totals.preservation),
      note: 'at your Input Preservation chance',
    };
  }
  return null;
}

/**
 * A skill's guild progress with a time for each open task it can estimate, quickest first. Combat tasks need
 * `combat`: fight rates for the player's own loadouts, from the combat worker.
 */
export function guildPlan(context: ProgressContext, entity: string, bonuses: ActiveBonus[], combat: CombatRates | null = null): GuildPlan | null {
  const progress = context.guild(entity);
  if (!progress) return null;
  const next = progress.ranks[progress.rankIndex + 1] ?? null;
  const pointsNeeded = next ? Math.max(0, next.threshold - progress.earned) : 0;
  const recipes = skillRecipes(context, entity);

  const tasks: TaskEstimate[] = [];
  // Level tasks: the XP still to gain at the best XP per hour among open recipes.
  const skillXp = context.save.skills.find((skill) => skill.name === shortId(entity))?.xp ?? 0;
  let fastest: { xpPerHour: number; name: string } | null = null;
  for (const candidate of recipes) {
    if (recipeAccess(context, candidate).status === 'unmet') continue;
    const rate = actionRate(candidate, actionTotals(bonuses, recipeScope(candidate)));
    const xpPerHour = rate && rate.seconds > 0 && !rate.per ? rate.xp * 3600 / rate.seconds : 0;
    if (xpPerHour > (fastest?.xpPerHour ?? 0)) fastest = { xpPerHour, name: candidate.name };
  }
  // Combat skills train by fighting: the best XP per hour among your own loadouts' fights.
  const fighting = !fastest && combat ? combatXpRate(combat, shortId(entity)) : null;
  if (fighting) fastest = fighting;
  for (const task of progress.tasks) {
    if (task.status === 'met') continue;
    if (task.max === null) {
      // Only a level in this guild's own skill can be reached by training here.
      const component = isRecord(task.check?.data?.Component) ? task.check.data.Component : null;
      const level = task.check?.type === 'Level' && typeof task.check.data?.Level === 'number'
        && (!component || component.Entity === entity) ? task.check.data.Level : null;
      if (level === null || level > xpAtLevelTable.length) continue;
      const remaining = Math.max(0, xpAtLevel(level) - skillXp);
      tasks.push({
        id: task.id, label: task.label, category: task.categoryName, points: task.points,
        progress: Math.floor(Math.min(skillXp, xpAtLevel(level))), max: xpAtLevel(level),
        seconds: fastest ? remaining / fastest.xpPerHour * 3600 : null,
        blocked: null,
        note: fastest ? `${fastest.name}, ${whole(remaining)} XP to go`
          : combat && shortId(entity) === 'Slayer' ? 'Slayer XP comes only from kills on Slayer tasks, which these times do not plan' : null,
        combat: fighting !== null,
      });
      continue;
    }
    const object = context.object('MasteryGuildTask', task.id);
    const goal = isRecord(object?.Goal) ? object.Goal : null;
    const data = isRecord(goal?.Data) ? goal.Data : {};
    const remaining = Math.max(0, task.max - (task.progress ?? 0));
    const goalType = shortId(String(goal?.Type ?? ''));
    if (combat && isCombatGoal(goalType)) {
      const time = combatTaskTime(combat, goalType, data, remaining);
      tasks.push({
        id: task.id, label: task.label, category: task.categoryName, points: task.points,
        progress: task.progress ?? 0, max: task.max,
        seconds: time?.seconds ?? null, blocked: time?.blocked ?? null, note: time?.note ?? null, combat: time?.seconds != null,
      });
      continue;
    }
    const time = goal ? skillGoalTime(context, recipes, bonuses, goalType, data, remaining) : null;
    tasks.push({
      id: task.id, label: task.label, category: task.categoryName, points: task.points,
      progress: task.progress ?? 0, max: task.max,
      seconds: time ? time.seconds : null, blocked: time?.blocked ?? null, note: time?.note ?? null,
    });
  }
  // Quickest first: open tasks with an estimate by time per point, then the rest by how far along they are.
  tasks.sort((a, b) => {
    const aTime = a.seconds !== null && !a.blocked ? a.seconds / Math.max(1, a.points) : Infinity;
    const bTime = b.seconds !== null && !b.blocked ? b.seconds / Math.max(1, b.points) : Infinity;
    return aTime - bTime || b.progress / b.max - a.progress / a.max;
  });

  let quickest: GuildPlan['quickest'] = null;
  if (next && pointsNeeded > 0) {
    let points = 0;
    let seconds = 0;
    let count = 0;
    for (const task of tasks) {
      if (points >= pointsNeeded || task.seconds === null || task.blocked) break;
      points += task.points;
      seconds += task.seconds;
      count += 1;
    }
    if (count > 0) quickest = { points, hours: seconds / 3600, tasks: count };
  }
  return { progress, next, pointsNeeded, rewards: next ? rankRewards(context, entity, next.id) : [], tasks, quickest };
}

function requiresRank(requirements: unknown, entity: string, rank: string): boolean {
  return Array.isArray(requirements) && requirements.some((requirement) => {
    const data = isRecord(requirement) && isRecord(requirement.Data) ? requirement.Data : null;
    const component = data && isRecord(data.Component) ? data.Component : null;
    return shortId(String((requirement as { Type?: unknown }).Type ?? '')) === 'MasteryGuildRank'
      && component?.Entity === entity && typeof data?.Rank === 'string' && shortId(data.Rank) === rank;
  });
}

/** What reaching a guild rank gives: bonuses, items and toolbelt slots. */
export function rankRewards(context: ProgressContext, entity: string, rank: string): string[] {
  const out: string[] = [];
  for (const bonus of context.data.Objects.MasteryGuildBonus ?? []) {
    if (!requiresRank(bonus.Requirements, entity, rank)) continue;
    const rewards = isRecord(bonus.Rewards) ? bonus.Rewards : {};
    out.push(...describeBonuses(rewards.Bonuses, context));
    for (const item of Array.isArray(rewards.Items) ? rewards.Items as { Item?: unknown; Quantity?: unknown }[] : []) {
      if (typeof item.Item === 'string') out.push(`${num(item.Quantity, 1).toLocaleString()} × ${context.name('Item', item.Item)}`);
    }
  }
  const config = context.data.EntityConfig?.[entity] as { ToolbeltSlots?: { Id?: string }[] } | undefined;
  for (const entry of config?.ToolbeltSlots ?? []) {
    const slot: GameObject | undefined = context.object('ToolbeltSlot', String(entry.Id ?? ''));
    if (slot && requiresRank(slot.UnlockRequirements, entity, rank)) out.push(`Opens the ${typeof slot.DisplayName === 'string' ? slot.DisplayName : slot.Id} slot`);
  }
  return out;
}

/** What the save's bonuses do to one calculator action, in the calculator's own units. */
export interface CalculatorBonuses {
  recipe: SkillRecipe;
  /** The bonuses that reach this recipe, for listing. */
  bonuses: ActiveBonus[];
  /** Percent, e.g. 18 for +18% XP. */
  xpPercent: number;
  doublingPercent: number;
  stepSkippingPercent: number;
  /** Seconds per action with these bonuses, over seconds without them (step skipping left out). */
  intervalFactor: number;
  /** Extra items per action on the main product. */
  flatProduct: number;
  cookingProficiency: number;
  thievingStealth: number;
  thievingPerceptionPercent: number;
  /** Astrology: percent more knowledge per observation. */
  knowledgePercent: number;
  /** Agility: the path modifiers, as fractions. */
  agility: AgilityModifiers;
  /** Hunting: the animal's journal level from the save. */
  journalLevel: number | null;
  /** Woodcutting drops, in percent and extra items: Bird and Eagle Nests per hit, other items per cut. */
  birdNestChancePercent: number;
  eagleNestChancePercent: number;
  onCutChancePercent: number;
  nestQuantityBonus: number;
}

const normalized = (id: string) => shortId(id).toLowerCase().replace(/[^a-z0-9]/g, '');
const ITEM_KEY = new Set(['Item']);
const whole = (value: number) => Math.round(value).toLocaleString('en-US');

/** Finds the game recipe behind a calculator action and adds up what the save's bonuses do to it. */
export function calculatorBonuses(context: ProgressContext, all: ActiveBonus[], skill: string, actionId: string): CalculatorBonuses | null {
  const entity = `MelvorBase:${skill}`;
  const recipe = skillRecipes(context, entity).find((entry) => normalized(entry.id) === normalized(actionId));
  if (!recipe) return null;
  const scope = recipeScope(recipe);
  const bonuses = bonusesFor(all, entity).filter((bonus) => reachesAction(bonus, scope));
  const totals = actionTotals(bonuses, scope);
  const base = actionRate(recipe, actionTotals([], scope));
  const boosted = actionRate(recipe, { ...totals, skipStep: 0 });
  const sum = (stat: string) => bonuses.reduce((total, bonus) => total + (bonus.stat === stat ? bonus.value : 0), 0);
  // Drop bonuses name the item they are for, so they never reach the action as a whole.
  const drops = bonusesFor(all, entity).filter((bonus) => !bonus.conditional && reachesAction(bonus, scope, ITEM_KEY));
  const drop = (stat: string, item?: string) => drops.reduce((total, bonus) =>
    total + (bonus.stat === stat && (item === undefined ? !bonus.scope.Item : bonus.scope.Item === item) ? bonus.value : 0), 0);
  const other = (name: string) => totals.other[name] ?? 0;
  return {
    recipe,
    bonuses,
    xpPercent: round(totals.xpPercent * 100),
    doublingPercent: round(Math.min(1, totals.doubling) * 100),
    stepSkippingPercent: round(Math.min(1, totals.skipStep) * 100),
    intervalFactor: base && boosted && base.seconds > 0 ? boosted.seconds / base.seconds : 1,
    flatProduct: totals.flatProduct,
    cookingProficiency: sum('CookingAction.FlatProficiency'),
    thievingStealth: sum('ThievingAction.FlatStealth'),
    thievingPerceptionPercent: round(sum('ThievingAction.PercentPerception') * 100),
    knowledgePercent: round(other('PercentKnowledge') * 100),
    agility: {
      intervalReduction: Math.max(0, -totals.intervalPercent),
      difficultyReduction: Math.max(0, -other('FlatObstacleDifficulty')),
      trapSuccessBonus: other('FlatTrapSuccessChance'),
      skipChance: other('SkipObstacleChance'),
      retryChance: other('RepeatFailedObstacleChance'),
      damageAvoidance: other('AvoidDamageChance'),
      damageReduction: Math.max(0, -other('PercentDamageTaken')),
      entryPreservation: other('EntryCostPreservationChance'),
    },
    journalLevel: recipe.extra?.journalLevel ?? null,
    birdNestChancePercent: round(drop('WoodcuttingAction.FlatOnHitItemChance', 'BirdNest') * 100),
    eagleNestChancePercent: round(drop('WoodcuttingAction.FlatOnHitItemChance', 'EagleNest') * 100),
    onCutChancePercent: round(drop('WoodcuttingAction.FlatOnCutItemChance') * 100),
    nestQuantityBonus: drop('WoodcuttingAction.FlatOnHitItemQuantity', 'BirdNest'),
  };
}
