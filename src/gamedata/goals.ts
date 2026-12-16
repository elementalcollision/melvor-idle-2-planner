// Plain-language descriptions of the game's goals (quest steps, Mastery Guild
// tasks): "Defeat Golbin ×6", "Make Climbing Hook ×6", "Get Raw Sardine ×15".

import { shortId, type ProgressContext } from './requirements.ts';

export interface GameGoal {
  Type?: unknown;
  Data?: Record<string, unknown> & { MaxProgress?: unknown };
}

/** What a goal is about: the object it names and where that object lives in the game data. */
export interface GoalTarget {
  field: string;
  type: string;
  ref: string;
}

/** Goal types and how to phrase them; `{target}` is the named object, `{n}` the amount, `{times}` " ×n" when n > 1. */
const PHRASES: Record<string, string> = {
  CombatKillEnemy: 'Defeat {target}{times}',
  CombatKillEnemyTime: 'Defeat {target} within {time}{times}',
  CombatDamageEnemy: 'Deal {n} damage to {target}',
  CombatSingleHitDamage: 'Hit for at least {minDamage} damage in one blow{times}',
  CombatEvadeAttacks: 'Evade {n} attacks',
  ActionGainItem: 'Get {target}{times}',
  ActionGainItemValue: 'Gain items worth {n} {target}',
  WoodcuttingCutTree: 'Cut {target}{times}',
  WoodcuttingDamageTree: 'Deal {n} damage to trees',
  WoodcuttingInstantCut: 'Instantly cut a tree{times}',
  MiningMineRock: 'Mine {target}{times}',
  MiningEarlyBreak: 'Break a rock early{times}',
  FishingFishRecipe: 'Fish at {target}{times}',
  ArtisanCreateRecipe: 'Make {target}{times}',
  ArtisanCreateRecipeGoalCategory: 'Make {target}{times}',
  ArtisanCompleteStep: 'Complete {n} crafting steps on {target}',
  ArtisanSkipStep: 'Skip a crafting step{times}',
  ArtisanPreserveItem: 'Preserve {target}{times}',
  CookRecipe: 'Cook {target}{times}',
  PreserveCookingItem: 'Preserve an ingredient while cooking{times}',
  FiremakingBurnRecipe: 'Burn {target}{times}',
  HerbloreBrewPotionGroup: 'Brew {target}{times}',
  HerbloreBrewPotionCategory: 'Brew {target}{times}',
  PreserveHerbloreItem: 'Preserve {target} while brewing{times}',
  HuntingTrapAnimal: 'Trap {target}{times}',
  HuntingTrapAnimalLocation: 'Trap animals in {target}{times}',
  ThievingPickpocketTarget: 'Pickpocket {target}{times}',
  ThievingPickpocketTargetType: 'Pickpocket {target}{times}',
  CompleteDungeon: 'Complete {target}{times}',
  AgilityCompleteCourse: 'Complete the {target} course{times}',
  AstrologyObserveEvent: 'Observe {target}{times}',
  FarmingPlantRecipe: 'Plant {target}{times}',
  FarmingHarvestRecipe: 'Harvest {target}{times}',
  RanchingPetAnimal: 'Pet your animals{times}',
  SpendPrayerCurrency: 'Spend {n} prayer points',
  CombatHealFromAutoEat: 'Heal {n} HP by auto-eating',
  CombatStealHitpoints: 'Steal {n} HP',
  CombatDamageDealtByEffect: 'Deal {n} damage with {target}',
  CombatApplyEffect: 'Apply {target}{times}',
  CombatDamageNegatedByWard: 'Block {n} damage with wards',
};

/** Fields that name the goal's object, most specific first, with the object type to look it up in ('' = any). */
const TARGET_FIELDS: [string, string][] = [
  ['Enemy', 'Enemy'],
  ['Species', 'HuntingAnimalSpecies'],
  ['Animal', 'HuntingAnimal'],
  ['Item', 'Item'],
  ['Target', 'ThievingRecipe'],
  ['TargetType', ''],
  ['Dungeon', 'Dungeon'],
  ['Course', 'AgilityCourse'],
  ['Event', 'AstrologyObservationEvent'],
  ['PotionGroup', ''],
  ['Recipe', ''],
  ['Category', ''],
  ['Subcategory', ''],
  ['GoalCategory', ''],
  ['Location', ''],
  ['Effect', ''],
  ['CombatEffect', ''],
  ['Currency', 'Currency'],
];

/** Words for goals with no target, so "Defeat {target}" reads "Defeat any enemy". */
const NO_TARGET: Record<string, string> = {
  CombatKillEnemy: 'any enemy',
  CombatKillEnemyTime: 'an enemy',
  CombatDamageEnemy: 'enemies',
  ArtisanCompleteStep: 'any recipe',
};

/** Recipe types by goal type, for goals that name a recipe. */
const RECIPE_TYPES: Record<string, string> = {
  WoodcuttingCutTree: 'WoodcuttingRecipe',
  WoodcuttingDamageTree: 'WoodcuttingRecipe',
  WoodcuttingInstantCut: 'WoodcuttingRecipe',
  MiningMineRock: 'MiningRecipe',
  MiningEarlyBreak: 'MiningRecipe',
  FishingFishRecipe: 'FishingRecipe',
  ArtisanCreateRecipe: 'ArtisanRecipe',
  ArtisanCompleteStep: 'ArtisanRecipe',
  ArtisanSkipStep: 'ArtisanRecipe',
  CookRecipe: 'CookingRecipe',
  FiremakingBurnRecipe: 'FiremakingRecipe',
  FarmingPlantRecipe: 'FarmingRecipe',
  FarmingHarvestRecipe: 'FarmingRecipe',
};

export function goalType(goal: GameGoal): string {
  return typeof goal.Type === 'string' ? shortId(goal.Type) : '';
}

export function goalTarget(goal: GameGoal): GoalTarget | null {
  const data = goal.Data ?? {};
  const type = goalType(goal);
  for (const [field, objectType] of TARGET_FIELDS) {
    const ref = data[field];
    if (typeof ref !== 'string' || !ref) continue;
    return { field, type: objectType || RECIPE_TYPES[type] || '', ref };
  }
  return null;
}

export function goalMax(goal: GameGoal): number {
  return typeof goal.Data?.MaxProgress === 'number' ? goal.Data.MaxProgress : 1;
}

export function describeGoal(goal: GameGoal, context: ProgressContext): string {
  const type = goalType(goal);
  const data = goal.Data ?? {};
  const max = goalMax(goal);
  const target = goalTarget(goal);
  const nameOf = (field: string, objectType = '') => {
    const ref = data[field];
    if (typeof ref !== 'string' || !ref) return null;
    return objectType ? context.name(objectType, ref) : context.anyName(ref);
  };
  let name = target ? (target.type ? context.name(target.type, target.ref) : context.anyName(target.ref)) : NO_TARGET[type] ?? null;
  // Goals that combine two fields.
  if (target?.field === 'Category' && typeof data.Subcategory === 'string') name = `${name} (${nameOf('Subcategory')})`;
  if (type === 'ThievingPickpocketTargetType' && data.Location) name = `${name} in ${nameOf('Location')}`;
  if (data.Potency) name = `${name} (${nameOf('Potency')})`;
  if (target?.field === 'Species' && data.Animal) name = `${name} (${nameOf('Animal', 'HuntingAnimal')})`;

  const words = type.replace(/([a-z])([A-Z])/g, '$1 $2');
  const phrase = PHRASES[type] ?? (name ? `${words}: {target}{times}` : `${words}{times}`);
  const seconds = typeof data.TimeMS === 'number' ? Math.round(data.TimeMS / 1000) : 0;
  let text = phrase
    .replace('{target}', name ?? 'anything')
    .replace('{times}', max > 1 ? ` ×${max.toLocaleString()}` : '')
    .replace('{n}', max.toLocaleString())
    .replace('{time}', seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds} s`)
    .replace('{minDamage}', typeof data.MinDamage === 'number' ? data.MinDamage.toLocaleString() : '?');
  if (data.UsingBait === true) text += ' using bait';
  if (data.WithoutFail === true) text += ' without a failed attempt';
  if (typeof data.PlayerCombatStyle === 'string' && data.PlayerCombatStyle) text += ` using ${shortId(data.PlayerCombatStyle)}`;
  return text;
}
