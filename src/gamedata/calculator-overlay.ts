// Brings the calculators up to date with imported game data.
//
// The bundled datasets carry mechanics the game data does not spell out
// (woodcutting hit timing, mining rock health, brewing time…), so they stay
// the base. Imported game data is laid over them:
// - actions the game still has take their level, XP and, where the fields
//   mean the same thing, interval and ingredients from the game;
// - recipes added by a game update are built from the game data for skills
//   whose recipes have a generic shape (artisan skills and Firemaking);
// - bundled actions the game no longer lists are kept but flagged.

import type { ItemAmount, SkillAction } from '../calculator';
import type { ArtisanAction } from '../data/artisan';
import type { FiremakingAction } from '../data/firemaking';
import { skillCalculators, type CalculatorSkill, type SkillCalculators } from '../data/skill-calculators';
import type { GameDataPackage, GameObject } from './game-data.ts';
import { requirementSkill } from './progression.ts';

export type { SkillCalculators };

type Field = 'level' | 'xp' | 'interval' | 'recipe';
type Builder = 'artisan' | 'firemaking';

/** Where each calculator's actions live in the game data, and which fields share the bundled meaning. */
const SOURCES: Record<CalculatorSkill, { type: string; fields: Field[]; builder?: Builder }> = {
  Woodcutting: { type: 'WoodcuttingRecipe', fields: ['level', 'xp'] },
  Fishing: { type: 'FishingRecipe', fields: ['level', 'xp'] },
  Mining: { type: 'MiningRecipe', fields: ['level', 'xp'] }, // Bundled interval is per rock, the game's per hit.
  Firemaking: { type: 'FiremakingRecipe', fields: ['level', 'xp', 'interval'], builder: 'firemaking' },
  Cooking: { type: 'CookingRecipe', fields: ['level', 'xp'] },
  Smithing: { type: 'ArtisanRecipe', fields: ['level', 'xp', 'interval', 'recipe'], builder: 'artisan' },
  Fletching: { type: 'ArtisanRecipe', fields: ['level', 'xp', 'interval', 'recipe'], builder: 'artisan' },
  Crafting: { type: 'ArtisanRecipe', fields: ['level', 'xp', 'interval', 'recipe'], builder: 'artisan' },
  Runecrafting: { type: 'ArtisanRecipe', fields: ['level', 'xp', 'interval', 'recipe'], builder: 'artisan' },
  Beastcrafting: { type: 'ArtisanRecipe', fields: ['level', 'xp', 'interval', 'recipe'], builder: 'artisan' },
  Herblore: { type: 'HerbloreRecipe', fields: ['level', 'xp'] },
  Thieving: { type: 'ThievingRecipe', fields: ['level', 'xp'] },
  Hunting: { type: 'HuntingAnimal', fields: ['level', 'xp'] },
  Agility: { type: 'AgilityCoursePath', fields: ['level'] },
  Astrology: { type: 'AstrologyConstellation', fields: ['level'] },
};

export interface SkillOverlayReport {
  skill: CalculatorSkill;
  updated: { name: string; notes: string[] }[];
  added: string[];
  /** In the game data but not yet modelled by this calculator. */
  notAdded: string[];
  /** In the bundled data but not in the game data. */
  missing: string[];
}

interface GameRef { Item?: unknown; Quantity?: unknown; Chance?: unknown }

const shortId = (value: string) => value.slice(value.lastIndexOf(':') + 1);
const normalize = (id: string) => id.toLowerCase().replace(/[^a-z0-9]/g, '');
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

function displayName(object: GameObject | undefined, fallback: string): string {
  const name = object?.DisplayName;
  if (typeof name === 'string') return name;
  if (name && typeof name === 'object' && typeof (name as { Singular?: unknown }).Singular === 'string') return (name as { Singular: string }).Singular;
  return fallback;
}

class GameIndex {
  private readonly data: GameDataPackage;
  private readonly byType = new Map<string, Map<string, GameObject>>();

  constructor(data: GameDataPackage) {
    this.data = data;
  }

  get(type: string, ref: string): GameObject | undefined {
    let index = this.byType.get(type);
    if (!index) {
      index = new Map((this.data.Objects[type] ?? []).map((object) => [object.Id, object]));
      this.byType.set(type, index);
    }
    return index.get(shortId(ref));
  }

  itemAmount(entry: GameRef): ItemAmount | null {
    if (typeof entry.Item !== 'string' || !positive(entry.Quantity)) return null;
    const itemId = shortId(entry.Item);
    return { itemId, itemName: displayName(this.get('Item', entry.Item), itemId), quantity: entry.Quantity };
  }

  objects(type: string): GameObject[] {
    return this.data.Objects[type] ?? [];
  }
}

interface LevelRequirement { Type?: unknown; Data?: { Level?: unknown; Component?: { Entity?: unknown } } }

function skillLevel(object: GameObject, skill: string): number | null {
  const requirements = Array.isArray(object.Requirements) ? (object.Requirements as LevelRequirement[]) : [];
  const match = requirements.find((requirement) =>
    requirement?.Type === 'MelvorBase:Level' && typeof requirement.Data?.Component?.Entity === 'string'
    && shortId(requirement.Data.Component.Entity) === skill);
  if (match && typeof match.Data?.Level === 'number') return match.Data.Level;
  return typeof object.Level === 'number' ? object.Level : null;
}

function hasOtherRequirements(object: GameObject, skill: string): boolean {
  const requirements = Array.isArray(object.Requirements) ? (object.Requirements as LevelRequirement[]) : [];
  return requirements.some((requirement) => !(requirement?.Type === 'MelvorBase:Level'
    && typeof requirement.Data?.Component?.Entity === 'string' && shortId(requirement.Data.Component.Entity) === skill));
}

/** Splits products into guaranteed outputs and chance rolls. The game uses Chance ≥ 1 for guaranteed. */
function products(index: GameIndex, object: GameObject) {
  const outputs: ItemAmount[] = [];
  const rolls: (ItemAmount & { chance: number })[] = [];
  for (const product of Array.isArray(object.Products) ? (object.Products as GameRef[]) : []) {
    const amount = index.itemAmount(product);
    if (!amount) continue;
    const chance = typeof product.Chance === 'number' ? product.Chance : 1;
    if (chance >= 1) outputs.push(amount);
    else if (chance > 0) rolls.push({ ...amount, chance });
  }
  return { outputs, rolls };
}

function ingredients(index: GameIndex, object: GameObject): ItemAmount[] {
  const items = (object.Ingredients as { Items?: GameRef[] } | undefined)?.Items;
  return Array.isArray(items) ? items.map((entry) => index.itemAmount(entry)).filter((entry): entry is ItemAmount => entry !== null) : [];
}

const amountsKey = (amounts: readonly ItemAmount[]) =>
  amounts.map(({ itemId, quantity }) => `${itemId}×${quantity}`).sort().join(', ');

const OTHER_REQUIREMENTS_NOTE = 'Has requirements besides level; the Unlocks view checks them against your save.';

function buildArtisan(index: GameIndex, object: GameObject, skill: string): ArtisanAction | null {
  const level = skillLevel(object, skill);
  if (!positive(object.BaseExperience) || !positive(object.BaseInterval)) return null;
  const steps = positive(object.Steps) ? object.Steps : 1;
  const secondsPerStep = object.BaseInterval / 1000;
  const { outputs, rolls } = products(index, object);
  const category = typeof object.Category === 'string' ? index.get('RecipeCategory', object.Category) : undefined;
  return {
    id: object.Id,
    name: displayName(object, object.Id),
    requiredLevel: level ?? 1,
    hasLevelRequirement: level !== null,
    baseXp: object.BaseExperience,
    recipeGroup: displayName(category, 'New in this game version'),
    steps,
    secondsPerStep,
    intervalSeconds: steps * secondsPerStep,
    inputs: ingredients(index, object),
    outputs,
    ...(rolls.length > 0 ? { productRolls: rolls } : {}),
    source: `https://db.melvor.aevv.net/artisan-recipe/${object.Id}`,
    prerequisiteNote: hasOtherRequirements(object, skill) ? OTHER_REQUIREMENTS_NOTE : undefined,
    gameDataStatus: 'added',
    gameDataNotes: ['New in the imported game data'],
  };
}

function buildFiremaking(index: GameIndex, object: GameObject): FiremakingAction | null {
  if (!positive(object.BaseExperience) || !positive(object.BaseInterval)) return null;
  const { outputs, rolls } = products(index, object);
  const reward = object.CurrencyReward as { Currency?: unknown; Quantity?: unknown } | null | undefined;
  return {
    id: object.Id,
    name: displayName(object, object.Id),
    requiredLevel: skillLevel(object, 'Firemaking') ?? 1,
    baseXp: object.BaseExperience,
    intervalSeconds: object.BaseInterval / 1000,
    inputs: ingredients(index, object),
    outputs,
    drops: rolls,
    ...(reward?.Currency === 'MelvorBase:PrayerPoints' && positive(reward.Quantity) ? { prayerPoints: reward.Quantity } : {}),
    source: `https://db.melvor.aevv.net/firemaking-recipe/${object.Id}`,
    prerequisiteNote: hasOtherRequirements(object, 'Firemaking') ? OTHER_REQUIREMENTS_NOTE : undefined,
    gameDataStatus: 'added',
    gameDataNotes: ['New in the imported game data'],
  };
}

function updateAction<T extends SkillAction>(action: T, object: GameObject, index: GameIndex, skill: string, fields: Field[]): T {
  const notes: string[] = [];
  const next = { ...action } as SkillAction & Record<string, unknown>;

  const level = skillLevel(object, skill);
  if (fields.includes('level') && level !== null && level !== action.requiredLevel) {
    notes.push(`Level ${action.requiredLevel} → ${level}`);
    next.requiredLevel = level;
  }
  if (fields.includes('xp') && positive(object.BaseExperience) && object.BaseExperience !== action.baseXp) {
    notes.push(`XP ${action.baseXp} → ${object.BaseExperience}`);
    next.baseXp = object.BaseExperience;
  }
  if (fields.includes('interval') && positive(object.BaseInterval)) {
    const steps = 'steps' in action && positive(object.Steps) ? object.Steps : 'steps' in action ? (action as unknown as ArtisanAction).steps : 1;
    const secondsPerStep = object.BaseInterval / 1000;
    const interval = steps * secondsPerStep;
    if (Math.abs(interval - action.intervalSeconds) > 1e-9) {
      notes.push(`Time ${action.intervalSeconds}s → ${interval}s`);
      next.intervalSeconds = interval;
      if ('secondsPerStep' in action) Object.assign(next, { steps, secondsPerStep });
    }
  }
  if (fields.includes('recipe') && object.Ingredients) {
    const inputs = ingredients(index, object);
    if (inputs.length > 0 && amountsKey(inputs) !== amountsKey(action.inputs)) {
      notes.push(`Ingredients now ${amountsKey(inputs)}`);
      next.inputs = inputs;
    }
    const { outputs, rolls } = products(index, object);
    const currentRolls = 'productRolls' in action ? (action as unknown as ArtisanAction).productRolls ?? [] : [];
    if (outputs.length + rolls.length > 0 && (amountsKey(outputs) !== amountsKey(action.outputs) || amountsKey(rolls) !== amountsKey(currentRolls))) {
      notes.push(`Products now ${amountsKey([...outputs, ...rolls])}`);
      next.outputs = outputs;
      if (rolls.length > 0 || currentRolls.length > 0) next.productRolls = rolls;
    }
  }
  if (notes.length === 0) return action;
  return { ...next, gameDataStatus: 'updated', gameDataNotes: notes } as unknown as T;
}

export function overlayCalculators(data: GameDataPackage, base: SkillCalculators = skillCalculators): { calculators: SkillCalculators; reports: SkillOverlayReport[] } {
  const index = new GameIndex(data);
  const calculators = { ...base } as Record<CalculatorSkill, SkillCalculators[CalculatorSkill]>;
  const reports: SkillOverlayReport[] = [];

  for (const skill of Object.keys(base) as CalculatorSkill[]) {
    const { type, fields, builder } = SOURCES[skill];
    let objects = index.objects(type);
    if (type === 'ArtisanRecipe') objects = objects.filter((object) => requirementSkill(object.Requirements) === skill);
    // Skills whose game type is missing entirely keep the bundled data untouched.
    if (objects.length === 0) continue;

    const gameById = new Map(objects.map((object) => [normalize(object.Id), object]));
    // A few bundled ids differ from the game's (fortress-wall is FortressWall1); match those by name when unambiguous.
    const nameCounts = new Map<string, number>();
    for (const object of objects) nameCounts.set(normalize(displayName(object, '')), (nameCounts.get(normalize(displayName(object, ''))) ?? 0) + 1);
    const gameByName = new Map(objects.filter((object) => nameCounts.get(normalize(displayName(object, ''))) === 1)
      .map((object) => [normalize(displayName(object, '')), object]));
    const report: SkillOverlayReport = { skill, updated: [], added: [], notAdded: [], missing: [] };
    const seen = new Set<string>();

    const actions = (base[skill].actions as SkillAction[]).map((action) => {
      const byId = gameById.get(normalize(action.id));
      const byName = byId ? undefined : gameByName.get(normalize(action.name));
      const object = byId ?? (byName && !base[skill].actions.some((other) => normalize(other.id) === normalize(byName.Id)) ? byName : undefined);
      if (!object) {
        report.missing.push(action.name);
        return { ...action, gameDataStatus: 'missing' as const, gameDataNotes: ['Not in the imported game data; it may have been removed or renamed.'] };
      }
      seen.add(normalize(object.Id));
      const updated = updateAction(action, object, index, skill, fields);
      if (updated !== action) report.updated.push({ name: action.name, notes: updated.gameDataNotes ?? [] });
      return updated;
    });

    for (const [id, object] of gameById) {
      if (seen.has(id)) continue;
      const built = builder === 'artisan' ? buildArtisan(index, object, skill) : builder === 'firemaking' ? buildFiremaking(index, object) : null;
      if (built) {
        actions.push(built);
        report.added.push(built.name);
      } else {
        // Several game objects share a display name (four "Advanced Path"s), so name the id too.
        const name = displayName(object, object.Id);
        report.notAdded.push(name === object.Id ? name : `${name} (${object.Id})`);
      }
    }

    calculators[skill] = { ...base[skill], actions } as unknown as SkillCalculators[CalculatorSkill];
    reports.push(report);
  }

  return { calculators: calculators as SkillCalculators, reports };
}

export function summarizeOverlay(reports: SkillOverlayReport[]) {
  const count = (key: 'added' | 'notAdded' | 'missing') => reports.reduce((sum, report) => sum + report[key].length, 0);
  return {
    updated: reports.reduce((sum, report) => sum + report.updated.length, 0),
    added: count('added'),
    notAdded: count('notAdded'),
    missing: count('missing'),
  };
}
