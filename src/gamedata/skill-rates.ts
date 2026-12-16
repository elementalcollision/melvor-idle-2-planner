// How long one action takes, and what it gives, with a character's bonuses.
//
// Built straight from the game's recipes so an update's new recipes and
// changed numbers come through. Each skill's own mechanics follow the
// calculators: trees take hits until their health is gone (double damage, weak
// spots and instant cuts shorten that), rocks break on a chance per hit,
// artisan recipes take steps that can be skipped, a Herblore brew fills ten
// bottles. Where a skill's success depends on something the data cannot settle
// (Cooking proficiency, Thieving stealth, Hunting traps), the rate is the time
// per attempt and the bonus is shown rather than counted.

import { expectedArtisanSteps } from '../data/artisan.ts';
import { bottlingsPerBrew } from '../data/herblore.ts';
import { rockBreakTiming } from '../data/mining.ts';
import { expectedWoodcuttingInterval } from '../data/woodcutting-modifiers.ts';
import type { WoodcuttingAction } from '../data/woodcutting.ts';
import type { ActionScope, ActionTotals } from './bonuses.ts';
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
};

export interface SkillRecipe {
  id: string;
  name: string;
  entity: string;
  level: number;
  object: GameObject;
}

/** What one action takes and gives, on average. */
export interface ActionRate {
  seconds: number;
  xp: number;
  /** The main product per action, after doubling and extra quantity. */
  products: number;
  /** Share of ingredients used per action, after preservation (1 = all of them). */
  inputShare: number;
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

/** A skill's recipes in the game's order, or an empty list for skills without a rate model. */
export function skillRecipes(context: ProgressContext, entity: string): SkillRecipe[] {
  const type = RECIPE_TYPES[shortId(entity)];
  const config = context.data.EntityConfig?.[entity] as { Recipes?: { Id?: string; Priority?: number }[] } | undefined;
  if (!type || !Array.isArray(config?.Recipes)) return [];
  return [...config.Recipes]
    .sort((a, b) => num(a.Priority) - num(b.Priority))
    .map((entry) => context.object(type, String(entry.Id ?? '')))
    .filter((object): object is GameObject => !!object)
    .map((object) => ({
      id: object.Id,
      name: typeof object.DisplayName === 'string' ? object.DisplayName : object.Id,
      entity,
      level: recipeLevel(object, entity),
      object,
    }))
    .sort((a, b) => a.level - b.level);
}

export function recipeScope(recipe: SkillRecipe): ActionScope {
  const object = recipe.object;
  const str = (value: unknown) => (typeof value === 'string' && value ? shortId(value) : undefined);
  return { entity: recipe.entity, recipe: recipe.id, category: str(object.Category), subcategory: str(object.Subcategory), location: str(object.Location) };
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
    case 'Firemaking': case 'Cooking': case 'Thieving':
      return { seconds: interval(num(object.BaseInterval, 3000), totals), xp, products: output(mainProduct(object)), inputShare };
    default:
      return null;
  }
}

export const perHour = (rate: ActionRate) => ({ xp: rate.xp * 3600 / rate.seconds, products: rate.products * 3600 / rate.seconds, actions: 3600 / rate.seconds });
