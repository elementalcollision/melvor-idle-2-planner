// How long one action takes, and what it gives, with a character's bonuses.
//
// Built straight from the game's recipes so an update's new recipes and
// changed numbers come through. Each skill's own mechanics follow the
// calculators: trees take hits until their health is gone (double damage, weak
// spots and instant cuts shorten that), rocks break on a chance per hit,
// artisan recipes take steps that can be skipped, a Herblore brew fills ten
// bottles, a hunt is surveys, tracking steps and trap attempts, an Agility path
// is obstacles that can fail against technique levels, a farm plot or ranch
// animal produces on its own timer. Where a skill's success depends on
// something the data cannot settle (Cooking proficiency, Thieving stealth), the
// rate is the time per attempt and the bonus is shown rather than counted.

import { agilityTechniqueLevel, evaluateAgilityPath } from '../data/agility.ts';
import type { AgilityAction, AgilityTechnique } from '../data/agility-courses.ts';
import { expectedArtisanSteps } from '../data/artisan.ts';
import { bottlingsPerBrew } from '../data/herblore.ts';
import { baseStunSeconds } from '../data/thieving.ts';
import { rockBreakTiming } from '../data/mining.ts';
import { expectedWoodcuttingInterval } from '../data/woodcutting-modifiers.ts';
import type { WoodcuttingAction } from '../data/woodcutting.ts';
import { journalLevel, type ActionScope, type ActionTotals } from './bonuses.ts';
import type { GameObject } from './game-data.ts';
import { evaluateRequirements, shortId, type ProgressContext, type RequirementResult } from './requirements.ts';

/** Where each skill keeps its recipes in the game data. */
export const RECIPE_TYPES: Record<string, string> = {
  Woodcutting: 'WoodcuttingRecipe',
  Mining: 'MiningRecipe',
  Fishing: 'FishingRecipe',
  Firemaking: 'FiremakingRecipe',
  Cooking: 'CookingRecipe',
  Smithing: 'ArtisanRecipe',
  Fletching: 'ArtisanRecipe',
  Crafting: 'ArtisanRecipe',
  Runecrafting: 'ArtisanRecipe',
  Beastcrafting: 'ArtisanRecipe',
  Herblore: 'HerbloreRecipe',
  Thieving: 'ThievingRecipe',
  Farming: 'FarmingRecipe',
  Astrology: 'AstrologyConstellation',
  Hunting: 'HuntingAnimal',
  Ranching: 'RanchingAnimal',
  Agility: 'AgilityCoursePath',
};

/** The skill config list that orders each recipe type; Agility's paths sit inside its courses. */
const RECIPE_LISTS: Record<string, string> = {
  AstrologyConstellation: 'Constellations', HuntingAnimal: 'Animals', RanchingAnimal: 'Animals', AgilityCoursePath: 'Courses',
};

/** What a skill's rate model needs from beyond the recipe itself, read from the game data and save. */
export interface RecipeExtra {
  /** Hunting: the location's survey interval, the best trap the bank holds and the animal's journal level. */
  surveyMs?: number;
  trap?: { name: string; success: number; perFailure: number } | null;
  journalLevel?: number;
  /** Agility: each obstacle as technique (null for a trap), difficulty, interval in ms and damage. */
  obstacles?: [technique: string | null, difficulty: number, ms: number, damage: number][];
  techniqueLevels?: Record<string, number>;
  /** Agility: the course a path belongs to. */
  course?: string;
  /** Thieving: the character's level, which adds to stealth. */
  skillLevel?: number;
}

export interface SkillRecipe {
  id: string;
  name: string;
  entity: string;
  level: number;
  object: GameObject;
  extra?: RecipeExtra;
}

/** What one action takes and gives, on average. */
export interface ActionRate {
  seconds: number;
  xp: number;
  /** The main product per action, after doubling and extra quantity. */
  products: number;
  /** Share of ingredients used per action, after preservation (1 = all of them). */
  inputShare: number;
  /** What one rate covers when it is not the character's own action: one farm plot, one ranch animal. */
  per?: 'plot' | 'animal';
  /** What `products` counts when it is not items. */
  output?: 'knowledge';
}

const num = (value: unknown, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function recipeLevel(recipe: GameObject, entity: string): number {
  for (const requirement of Array.isArray(recipe.Requirements) ? recipe.Requirements as { Type?: string; Data?: Record<string, unknown> }[] : []) {
    const data = requirement.Data ?? {};
    const component = data.Component as { Entity?: string } | undefined;
    if (shortId(String(requirement.Type ?? '')) === 'Level' && component?.Entity === entity) return num(data.Level, 1);
  }
  return num(recipe.Level, 1);
}

const nameOf = (object: GameObject) => {
  const name = object.DisplayName;
  if (typeof name === 'string') return name;
  if (name && typeof name === 'object' && typeof (name as { Singular?: unknown }).Singular === 'string') return (name as { Singular: string }).Singular;
  return object.Id;
};

/** The trap of the right type that the bank holds with the best first-attempt catch chance. */
function bestTrap(context: ProgressContext, trapType: string) {
  let best: RecipeExtra['trap'] = null;
  for (const item of context.data.Objects.Item ?? []) {
    const capabilities = item.Capabilities as Record<string, { TrapType?: unknown; TrapBonuses?: unknown; FailBonuses?: unknown }> | undefined;
    const trap = capabilities?.['MelvorBase:HuntingTrap'];
    if (!trap || typeof trap.TrapType !== 'string' || shortId(trap.TrapType) !== trapType || context.banked(item.Id) <= 0) continue;
    const sum = (bonuses: unknown) => (Array.isArray(bonuses) ? bonuses as { Stat?: { Name?: string }; Value?: unknown }[] : [])
      .reduce((total, bonus) => total + (bonus.Stat?.Name === 'FlatTrappingSuccessChance' ? num(bonus.Value) : 0), 0);
    const candidate = { name: nameOf(item), success: sum(trap.TrapBonuses), perFailure: sum(trap.FailBonuses) };
    if (!best || candidate.success + candidate.perFailure > best.success + best.perFailure) best = candidate;
  }
  return best;
}

function techniqueLevels(context: ProgressContext): Record<string, number> {
  return Object.fromEntries(Object.entries(context.save.agilityTechniqueXp ?? {})
    .map(([technique, xp]) => [technique, agilityTechniqueLevel(xp ?? 0)]));
}

/** A skill's recipes in the game's order, or an empty list for skills without a rate model. */
export function skillRecipes(context: ProgressContext, entity: string): SkillRecipe[] {
  const type = RECIPE_TYPES[shortId(entity)];
  const config = context.data.EntityConfig?.[entity] as Record<string, unknown> | undefined;
  const list = config?.[RECIPE_LISTS[type] ?? 'Recipes'];
  if (!type || !Array.isArray(list)) return [];
  const ordered = [...(list as { Id?: string; Priority?: number }[])].sort((a, b) => num(a.Priority) - num(b.Priority));
  const recipe = (object: GameObject, name: string, extra?: RecipeExtra): SkillRecipe =>
    ({ id: object.Id, name, entity, level: recipeLevel(object, entity), object, ...(extra ? { extra } : {}) });

  if (type === 'AgilityCoursePath') {
    const levels = techniqueLevels(context);
    return ordered.flatMap((entry) => {
      const course = context.object('AgilityCourse', String(entry.Id ?? ''));
      if (!course || !Array.isArray(course.Paths)) return [];
      const many = course.Paths.length > 1;
      return (course.Paths as unknown[]).flatMap((ref) => {
        const path = typeof ref === 'string' ? context.object('AgilityCoursePath', ref) : undefined;
        if (!path) return [];
        const obstacles = (Array.isArray(path.Obstacles) ? path.Obstacles as unknown[] : []).flatMap((id) => {
          const obstacle = typeof id === 'string' ? context.object('AgilityObstacle', id) : undefined;
          if (!obstacle) return [];
          const technique = !obstacle.IsTrap && typeof obstacle.Technique === 'string' ? shortId(obstacle.Technique) : null;
          return [[technique, num(obstacle.Difficulty), num(obstacle.BaseInterval, 1000), num(obstacle.Damage)] as [string | null, number, number, number]];
        });
        // A path is done as part of its course: the course's place and requirements apply to it.
        const object = { ...path, Location: course.Location, Requirements: course.Requirements };
        return [recipe(object, many ? `${nameOf(course)} · ${nameOf(path)}` : nameOf(course), { obstacles, techniqueLevels: levels, course: course.Id })];
      });
    });
  }

  const skillLevel = context.level(entity) ?? 1;
  return ordered
    .map((entry) => context.object(type, String(entry.Id ?? '')))
    .filter((object): object is GameObject => !!object)
    .map((object) => {
      if (type === 'ThievingRecipe') return recipe(object, nameOf(object), { skillLevel });
      if (type !== 'HuntingAnimal') return recipe(object, nameOf(object));
      const location = typeof object.Location === 'string' ? context.object('HuntingLocation', object.Location) : undefined;
      const journal = context.save.huntingJournal?.animals[`MelvorBase:${object.Id}`] ?? context.save.huntingJournal?.animals[object.Id];
      return recipe(object, nameOf(object), {
        surveyMs: num(location?.BaseSurveyInterval, 10_000),
        trap: typeof object.TrapType === 'string' ? bestTrap(context, shortId(object.TrapType)) : null,
        journalLevel: journalLevel(journal?.xp ?? 0),
      });
    })
    .sort((a, b) => a.level - b.level);
}

export function recipeScope(recipe: SkillRecipe): ActionScope {
  const object = recipe.object;
  const str = (value: unknown) => (typeof value === 'string' && value ? shortId(value) : undefined);
  const keys: Record<string, string> = {};
  const add = (key: string, value: unknown) => { const id = str(value); if (id) keys[key] = id; };
  switch (shortId(recipe.entity)) {
    case 'Hunting': add('Animal', recipe.id); add('Tool', object.Tool); add('TrapType', object.TrapType); break;
    case 'Ranching': add('Animal', recipe.id); break;
    case 'Astrology': add('Constellation', recipe.id); break;
    case 'Agility': add('Path', recipe.id); add('Course', recipe.extra?.course); break;
    case 'Thieving': add('RecipeType', object.RecipeType); break;
  }
  return {
    entity: recipe.entity, recipe: recipe.id, category: str(object.Category), subcategory: str(object.Subcategory), location: str(object.Location),
    ...(Object.keys(keys).length > 0 ? { keys } : {}),
  };
}

/** Whether the character can do a recipe now: its level and any other requirement. */
export function recipeAccess(context: ProgressContext, recipe: SkillRecipe): RequirementResult {
  return evaluateRequirements(recipe.object.Requirements, context);
}

function mainProduct(recipe: GameObject): number {
  if (recipe.Product && typeof recipe.Product === 'object') return num((recipe.Product as { Quantity?: unknown }).Quantity, 1);
  const products = Array.isArray(recipe.Products) ? recipe.Products as { Quantity?: unknown; Chance?: unknown }[] : [];
  const first = products[0];
  return first ? num(first.Quantity, 1) * num(first.Chance, 1) : 1;
}

/** Interval in seconds from a base in milliseconds, with flat and percent changes. Never below a tenth of a second. */
function interval(baseMs: number, totals: ActionTotals): number {
  return Math.max(100, (baseMs + totals.flatIntervalMs) * (1 + totals.intervalPercent)) / 1000;
}

/** The average action with these bonuses, or null when the skill has no rate model. */
export function actionRate(recipe: SkillRecipe, totals: ActionTotals): ActionRate | null {
  const object = recipe.object;
  const skill = shortId(recipe.entity);
  const xp = num(object.BaseExperience) * (1 + totals.xpPercent);
  const output = (base: number) => (base + totals.flatProduct) * (1 + totals.percentProduct) * (1 + clamp(totals.doubling, 0, 1));
  const inputShare = 1 - clamp(totals.preservation, 0, 0.8);
  const other = (name: string) => totals.other[name] ?? 0;

  switch (skill) {
    case 'Woodcutting': {
      const category = shortId(String(object.Category ?? ''));
      const hit = interval(num(object.BaseInterval, 1000), totals);
      const health = Math.max(1, num(object.BaseMaxHealth, 1));
      const tree = {
        category: category === 'Bushes' ? 'bush' : category === 'Quests' ? 'quest' : 'tree',
        health, hitIntervalSeconds: hit, intervalSeconds: health * hit,
      } as WoodcuttingAction;
      const seconds = expectedWoodcuttingInterval(
        tree, clamp(other('DoubleDamageChance'), 0, 1), clamp(other('WeakSpotChance'), 0, 1), clamp(other('InstantCutChance'), 0, 1),
        Math.max(0, -other('FlatMaxHealth')), clamp(-other('PercentMaxHealth') * 100, 0, 99),
      );
      return { seconds, xp, products: output(mainProduct(object)), inputShare: 1 };
    }
    case 'Mining': {
      const hit = interval(num(object.BaseInterval, 1500), totals);
      const breakChance = clamp(num(object.BaseProductChance, 1) * (1 + other('PercentIncreaseRockBreakChance')), 0.0001, 1);
      const { expectedHits } = rockBreakTiming(breakChance, hit);
      return { seconds: expectedHits * hit, xp, products: output(mainProduct(object)), inputShare: 1 };
    }
    case 'Fishing': {
      const min = num(object.BaseMinInterval) * (1 + other('PercentMinInterval') + totals.intervalPercent);
      const max = (num(object.BaseMaxInterval) + other('FlatMaxInterval')) * (1 + other('PercentMaxInterval') + totals.intervalPercent);
      const cast = Math.max(100, (min + max) / 2) / 1000;
      const fishChance = clamp(num(object.FishChance, 1) + other('FlatFishChance'), 0.01, 1);
      // XP and fish come from a catch; a cast that finds junk gives neither.
      return { seconds: cast / fishChance, xp, products: output(1), inputShare: 1 };
    }
    case 'Herblore': {
      const stage = (field: string, stat: string) => num(object[field]) * (1 + other(stat));
      const brewMs = (stage('BasePreparingInterval', 'PercentPreparingInterval') + stage('BaseHeatingInterval', 'PercentHeatingInterval')
        + stage('BaseStirringInterval', 'PercentStirringInterval')) * (1 + totals.intervalPercent);
      const bottleMs = num(object.BaseBottlingInterval) * (1 + totals.intervalPercent);
      // A brew fills ten bottles; XP and potions come with each bottle.
      return { seconds: Math.max(100, brewMs / bottlingsPerBrew + bottleMs) / 1000, xp, products: output(mainProduct(object)), inputShare };
    }
    case 'Smithing': case 'Fletching': case 'Crafting': case 'Runecrafting': case 'Beastcrafting': {
      const steps = Math.max(1, Math.round(num(object.Steps, 1)));
      const expected = expectedArtisanSteps(steps, clamp(totals.skipStep, 0, 1));
      return { seconds: expected * interval(num(object.BaseInterval, 2000), totals), xp, products: output(mainProduct(object)), inputShare };
    }
    case 'Firemaking': case 'Cooking':
      return { seconds: interval(num(object.BaseInterval, 3000), totals), xp, products: output(mainProduct(object)), inputShare };
    case 'Thieving': {
      // A target takes every stage to finish (a heist has many). Each stage
      // succeeds on stealth against the target's perception; a failure stuns
      // before the next try. After the planner's Thieving calculator.
      const stages = Math.max(1, num(object.Stages, 1) + other('FlatStages'));
      const stealth = Math.max(0, Math.floor(Math.max(recipe.extra?.skillLevel ?? recipe.level, recipe.level) + other('FlatStealth')));
      const perception = Math.max(0, Math.floor(num(object.Perception) * (1 + other('PercentPerception'))));
      const chance = Math.min(1, (100 + stealth) / (100 + perception));
      const stun = baseStunSeconds * Math.max(0.1, 1 + other('PercentStunInterval')) * (1 - clamp(other('StunAvoidanceChance'), 0, 1));
      const seconds = stages * (interval(num(object.BaseInterval, 3000), totals) + (1 - chance) * stun) / chance;
      return { seconds, xp, products: output(mainProduct(object)), inputShare };
    }
    case 'Astrology':
      // Each observation gives XP and knowledge of the constellation.
      return { seconds: interval(num(object.BaseInterval, 3000), totals), xp, products: num(object.BaseKnowledge, 1) * (1 + other('PercentKnowledge')), inputShare: 1, output: 'knowledge' };
    case 'Farming': {
      // XP comes with each harvest; a crop that regrows is harvested again after a shorter wait.
      const grow = interval(num(object.BaseInterval, 60_000), totals);
      const regrows = Math.max(0, Math.round(num(object.Regrows)));
      const regrow = regrows > 0 ? interval(num(object.RegrowInterval, num(object.BaseInterval, 60_000)), totals) : 0;
      return { seconds: (grow + regrows * regrow) / (1 + regrows), xp, products: output(mainProduct(object)), inputShare, per: 'plot' };
    }
    case 'Ranching': {
      // A grown animal gives XP and its products every production interval.
      const seconds = Math.max(1, num(object.ProductInterval, 3_600_000) * (1 + other('PercentProductInterval'))) / 1000;
      return { seconds, xp, products: output(mainProduct(object)), inputShare: 1, per: 'animal' };
    }
    case 'Hunting':
      return huntingRate(recipe, totals, xp);
    case 'Agility':
      return agilityRate(recipe, totals, xp);
    default:
      return null;
  }
}

/**
 * One catch: surveying the area, tracking the animal step by step, then trap
 * attempts until one holds. Each failed attempt tracks again from the shortest
 * trail and makes the next attempt likelier with traps that learn from
 * failure. The catch's size and weight scale its XP and products; the journal
 * level raises them. After the planner's Hunting calculator and the game's
 * mechanics as the Melvor Idle 2 wiki describes them.
 */
function huntingRate(recipe: SkillRecipe, totals: ActionTotals, baseXp: number): ActionRate {
  const object = recipe.object;
  const other = (name: string) => totals.other[name] ?? 0;
  const extra = recipe.extra ?? {};
  const midpoint = (min: number, max: number) => (min + max) / 2;
  const tracking = other('PercentTrackingInterval');
  const stepMs = midpoint(
    num(object.BaseMinTrackInterval, 4000) * (1 + other('PercentMinTrackingInterval') + tracking),
    (num(object.BaseMaxTrackInterval, 6000) + other('FlatMaxTrackingInterval')) * (1 + other('PercentMaxTrackingInterval') + tracking),
  );
  const minSteps = Math.max(1, num(object.BaseMinTrackingSteps, 1) + other('FlatTrackingSteps'));
  const steps = Math.max(minSteps, midpoint(num(object.BaseMinTrackingSteps, 1), num(object.BaseMaxTrackingSteps, 1)) + other('FlatTrackingSteps'));
  const stepShare = 1 - clamp(other('SkipTrackingStepChance'), 0, 0.95);
  const trapping = totals.intervalPercent + other('PercentTrappingInterval');
  const trapMs = midpoint(
    num(object.BaseMinTrapInterval, 7000) * (1 + other('PercentMinTrappingInterval') + trapping),
    num(object.BaseMaxTrapInterval, 11000) * (1 + other('PercentMaxTrappingInterval') + trapping),
  );
  const first = firstTrapChance(recipe, totals);
  const perFailure = extra.trap?.perFailure ?? 0;
  let attempts = 0;
  for (let failures = 0, remaining = 1; remaining > 1e-9 && failures < 1000; failures += 1) {
    attempts += remaining;
    remaining *= 1 - clamp(first + failures * perFailure, 0, 1);
  }
  const surveyMs = 1.75 * (extra.surveyMs ?? 10_000) * (1 + other('PercentSurveyInterval'));
  const trackMs = (steps + (attempts - 1) * minSteps) * stepMs * stepShare;
  const seconds = Math.max(100, surveyMs + trackMs + attempts * Math.max(100, trapMs)) / 1000;
  const stat = 0.9 + (extra.journalLevel ?? 1) / 100;
  const products = mainProduct(object) * stat * (1 + totals.percentProduct) * (1 + clamp(totals.doubling, 0, 1));
  return { seconds, xp: baseXp * stat, products, inputShare: 1 };
}

/** The chance a trap holds on its first attempt, with the best trap the bank has. */
export function firstTrapChance(recipe: SkillRecipe, totals: ActionTotals): number {
  return clamp(num(recipe.object.BaseTrapSuccessChance, 0.4) + (totals.other.FlatTrappingSuccessChance ?? 0) + (recipe.extra?.trap?.success ?? 0), 0.01, 1);
}

/**
 * One completed path: every obstacle in turn, where a failed obstacle can be
 * retried or sends you back to the start. Success depends on the technique
 * level against the obstacle's difficulty (the planner's Agility model).
 */
function agilityRate(recipe: SkillRecipe, totals: ActionTotals, xp: number): ActionRate | null {
  const extra = recipe.extra;
  if (!extra?.obstacles?.length) return null;
  const other = (name: string) => totals.other[name] ?? 0;
  const obstacles = extra.obstacles.map(([technique, difficulty, ms, damage]) => [
    technique,
    Math.max(0, difficulty + (technique ? other(`FlatObstacleDifficulty@${technique}`) : 0)),
    Math.max(100, ms + totals.flatIntervalMs) / 1000,
    damage,
  ] as [AgilityTechnique | null, number, number, number]);
  const result = evaluateAgilityPath({ obstacles } as AgilityAction, extra.techniqueLevels ?? {}, {
    intervalReduction: clamp(-totals.intervalPercent, 0, 0.95),
    difficultyReduction: Math.max(0, -other('FlatObstacleDifficulty')),
    trapSuccessBonus: other('FlatTrapSuccessChance'),
    skipChance: clamp(other('SkipObstacleChance'), 0, 1),
    retryChance: clamp(other('RepeatFailedObstacleChance'), 0, 1),
    damageAvoidance: clamp(other('AvoidDamageChance'), 0, 1),
    damageReduction: clamp(-other('PercentDamageTaken'), 0, 1),
  });
  if (!(result.chance > 0)) return null;
  // The data gives a path's random products (Agility Marks) without saying how often they roll; counted once per completed path.
  const marks = (Array.isArray(recipe.object.RandomObstacleProducts) ? recipe.object.RandomObstacleProducts as { Quantity?: unknown; Chance?: unknown }[] : [])
    .reduce((total, product) => total + num(product.Quantity, 1) * num(product.Chance, 1), 0);
  return { seconds: result.seconds / result.chance, xp, products: marks * (1 + clamp(totals.doubling, 0, 1)), inputShare: 1 };
}

/** The stats the rate models read, so a bonus with any other stat is listed as not changing the rate. */
const RATE_STATS = new Set([
  'PercentXPGained', 'GlobalPercentXpGained', 'GlobalPercentActionInterval',
  'PercentInterval', 'FlatInterval', 'DoublingChance', 'PreservationChance', 'FlatProductQuantity', 'PercentProductQuantity', 'SkipStepChance',
  'DoubleDamageChance', 'WeakSpotChance', 'InstantCutChance', 'FlatMaxHealth', 'PercentMaxHealth',
  'PercentIncreaseRockBreakChance',
  'PercentMinInterval', 'PercentMaxInterval', 'FlatMaxInterval', 'FlatFishChance',
  'PercentPreparingInterval', 'PercentHeatingInterval', 'PercentStirringInterval',
  'PercentKnowledge', 'PercentProductInterval',
  'PercentTrackingInterval', 'PercentMinTrackingInterval', 'PercentMaxTrackingInterval', 'FlatMaxTrackingInterval', 'FlatTrackingSteps',
  'SkipTrackingStepChance', 'PercentTrappingInterval', 'PercentMinTrappingInterval', 'PercentMaxTrappingInterval',
  'FlatTrappingSuccessChance', 'PercentSurveyInterval',
  'FlatObstacleDifficulty', 'FlatTrapSuccessChance', 'SkipObstacleChance', 'RepeatFailedObstacleChance',
  'FlatStages', 'FlatStealth', 'PercentPerception', 'PercentStunInterval', 'StunAvoidanceChance',
]);

/** Whether a stat (`WoodcuttingAction.DoublingChance`) feeds a rate model. */
export function isRateStat(stat: string): boolean {
  return RATE_STATS.has(stat.slice(stat.indexOf('.') + 1));
}

export const perHour = (rate: ActionRate) => ({ xp: rate.xp * 3600 / rate.seconds, products: rate.products * 3600 / rate.seconds, actions: 3600 / rate.seconds });
