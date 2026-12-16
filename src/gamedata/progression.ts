// Lists every skill action in the imported game data and whether the
// character can do it yet, using the game's own requirements.

import type { GameDataPackage, GameObject } from './game-data.ts';
import { evaluateRequirements, ProgressContext, shortId, type RequirementGroup, type RequirementResult } from './requirements.ts';

/** Object types that are skill actions, with their skill when the type implies it. */
const ACTION_TYPES: Record<string, string | null> = {
  WoodcuttingRecipe: 'Woodcutting',
  MiningRecipe: 'Mining',
  FishingRecipe: 'Fishing',
  FiremakingRecipe: 'Firemaking',
  CookingRecipe: 'Cooking',
  FarmingRecipe: 'Farming',
  GrainMillRecipe: 'Farming',
  ThievingRecipe: 'Thieving',
  HerbloreRecipe: 'Herblore',
  HuntingAnimal: 'Hunting',
  RanchingAnimal: 'Ranching',
  AgilityCourse: 'Agility',
  ArtisanRecipe: null, // Smithing, Crafting, Fletching, Runecrafting, Beastcrafting…
};

export interface UnlockEntry {
  type: string;
  id: string;
  name: string;
  skill: string;
  /** The skill level the action needs, if it has one. */
  level: number | null;
  result: RequirementResult;
  /** Requirement groups other than the action's own skill level. */
  otherGroups: RequirementGroup[];
}

interface LevelRequirement {
  Type?: string;
  Data?: { Level?: number; Component?: { Entity?: string } };
}

function nameOf(object: GameObject): string {
  const name = object.DisplayName;
  if (typeof name === 'string') return name;
  if (name && typeof name === 'object' && typeof (name as { Singular?: unknown }).Singular === 'string') return (name as { Singular: string }).Singular;
  return object.Id;
}

function levelRequirement(requirements: unknown, skill: string | null): LevelRequirement | undefined {
  if (!Array.isArray(requirements)) return undefined;
  return (requirements as LevelRequirement[]).find((requirement) =>
    requirement?.Type === 'MelvorBase:Level' && (!skill || shortId(requirement.Data?.Component?.Entity ?? '') === skill));
}

/**
 * The skill a generic recipe (ArtisanRecipe) belongs to: the skill of its level requirement, or failing
 * that the skill any other requirement refers to (rune packs need only a Mastery Guild rank).
 */
export function requirementSkill(requirements: unknown): string | null {
  if (!Array.isArray(requirements)) return null;
  const level = levelRequirement(requirements, null)?.Data?.Component?.Entity;
  if (level) return shortId(level);
  for (const requirement of requirements as LevelRequirement[]) {
    const entity = requirement?.Data?.Component?.Entity;
    if (typeof entity === 'string' && entity) return shortId(entity);
  }
  return null;
}

export function listUnlocks(data: GameDataPackage, context: ProgressContext): UnlockEntry[] {
  const entries: UnlockEntry[] = [];
  for (const [type, impliedSkill] of Object.entries(ACTION_TYPES)) {
    for (const object of data.Objects[type] ?? []) {
      const requirements = object.Requirements;
      const levelReq = levelRequirement(requirements, impliedSkill);
      const skill = impliedSkill ?? requirementSkill(requirements);
      if (!skill) continue;
      const result = evaluateRequirements(requirements, context);
      const levelLabel = levelReq ? `${skill} level ${levelReq.Data?.Level}` : null;
      entries.push({
        type,
        id: object.Id,
        name: nameOf(object),
        skill,
        level: typeof levelReq?.Data?.Level === 'number' ? levelReq.Data.Level : typeof object.Level === 'number' ? object.Level : null,
        result,
        otherGroups: result.groups.filter((group) => !(group.options.length === 1 && group.options[0].label === levelLabel)),
      });
    }
  }
  return entries.sort((a, b) => a.skill.localeCompare(b.skill) || (a.level ?? 0) - (b.level ?? 0) || a.name.localeCompare(b.name));
}

export interface SkillUnlocks {
  skill: string;
  level: number | null;
  unlocked: UnlockEntry[];
  /** The skill level is high enough, but something else is missing or cannot be checked. */
  blocked: UnlockEntry[];
  /** Still needs a higher skill level, nearest first. */
  upcoming: UnlockEntry[];
}

export function skillUnlocks(entries: UnlockEntry[], skill: string, context: ProgressContext): SkillUnlocks {
  const level = context.level(skill);
  const mine = entries.filter((entry) => entry.skill === skill);
  const levelMet = (entry: UnlockEntry) => entry.level === null || (level !== null && level >= entry.level);
  return {
    skill,
    level,
    unlocked: mine.filter((entry) => entry.result.status === 'met'),
    blocked: mine.filter((entry) => entry.result.status !== 'met' && levelMet(entry)),
    upcoming: mine.filter((entry) => entry.result.status !== 'met' && !levelMet(entry)),
  };
}

export function unlockSkills(entries: UnlockEntry[]): string[] {
  return [...new Set(entries.map((entry) => entry.skill))].sort();
}
