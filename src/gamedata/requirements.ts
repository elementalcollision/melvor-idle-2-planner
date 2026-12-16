// Evaluates the game's own unlock requirements against a decoded save.
//
// Every requirement gets one of three answers: met, unmet, or unknown. A
// requirement the save does not expose yet (quest progress, mastery ranks,
// lifetime statistics) is reported as unknown with the reason, rather than
// guessed. Requirements marked `IsOr` are alternatives to the one before them.

import { agilityTechniqueLevel } from '../data/agility';
import { levelForXp } from '../data/xp-table';
import type { DecodedSave } from '../schemas/save';
import type { GameDataPackage, GameObject } from './game-data.ts';

export type CheckStatus = 'met' | 'unmet' | 'unknown';

export interface RequirementCheck {
  status: CheckStatus;
  label: string;
  /** Why the answer is unknown, or how far off an unmet requirement is. */
  note?: string;
}

export interface RequirementGroup {
  status: CheckStatus;
  /** One entry, or several alternatives of which any one is enough. */
  options: RequirementCheck[];
}

export interface RequirementResult {
  status: CheckStatus;
  groups: RequirementGroup[];
}

interface RawRequirement {
  Type?: unknown;
  Data?: Record<string, unknown> & { IsOr?: unknown };
}

const TOOLBELT_SAVES = {
  Woodcutting: 'woodcuttingToolbelt',
  Mining: 'miningToolbelt',
  Fishing: 'fishingToolbelt',
  Thieving: 'thievingToolbelt',
} as const;

export const shortId = (value: string) => value.slice(value.lastIndexOf(':') + 1);

function displayName(object: GameObject | undefined): string | null {
  const name = object?.DisplayName;
  if (typeof name === 'string') return name;
  if (name && typeof name === 'object' && typeof (name as { Singular?: unknown }).Singular === 'string') {
    return (name as { Singular: string }).Singular;
  }
  return null;
}

export class ProgressContext {
  readonly save: DecodedSave;
  private readonly data: GameDataPackage;
  private readonly indexes = new Map<string, Map<string, GameObject>>();
  private readonly levels = new Map<string, number>();

  constructor(save: DecodedSave, data: GameDataPackage) {
    this.save = save;
    this.data = data;
    for (const skill of save.skills) this.levels.set(skill.name, skill.level ?? levelForXp(skill.xp));
  }

  object(type: string, ref: string): GameObject | undefined {
    let index = this.indexes.get(type);
    if (!index) {
      index = new Map((this.data.Objects[type] ?? []).map((object) => [object.Id, object]));
      this.indexes.set(type, index);
    }
    return index.get(shortId(ref));
  }

  /** Human name for a reference such as `MelvorBase:OakLogs`, looked up in the given object type. */
  name(type: string, ref: unknown): string {
    if (typeof ref !== 'string') return 'unknown';
    return displayName(this.object(type, ref)) ?? shortId(ref).replace(/([a-z])([A-Z0-9])/g, '$1 $2');
  }

  level(skillRef: string): number | null {
    return this.levels.get(shortId(skillRef)) ?? null;
  }
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const str = (value: unknown) => (typeof value === 'string' ? value : '');
const unknown = (label: string, note: string): RequirementCheck => ({ status: 'unknown', label, note });

function entityOf(data: Record<string, unknown>): string {
  const component = data.Component as { Entity?: unknown } | undefined;
  return str(component?.Entity);
}

export function checkRequirement(requirement: RawRequirement, context: ProgressContext): RequirementCheck {
  const type = shortId(str(requirement.Type));
  const data = requirement.Data ?? {};
  const { save } = context;

  switch (type) {
    case 'Level': {
      const skill = entityOf(data);
      const needed = num(data.Level);
      const label = `${shortId(skill)} level ${needed}`;
      const level = context.level(skill);
      if (level === null) return unknown(label, 'This skill is not in the save.');
      return level >= needed ? { status: 'met', label } : { status: 'unmet', label, note: `you are level ${level}` };
    }
    case 'ShopPurchase': {
      const ref = str(data.ShopPurchase);
      const amount = Math.max(1, num(data.Amount));
      const label = `Buy “${context.name('ShopPurchase', ref)}”${amount > 1 ? ` ×${amount}` : ''} from the shop`;
      if (!save.shopPurchases) return unknown(label, 'Shop purchases could not be read from this save.');
      const owned = save.shopPurchases[ref] ?? save.shopPurchases[shortId(ref)] ?? 0;
      return owned >= amount ? { status: 'met', label } : { status: 'unmet', label, note: amount > 1 ? `bought ${owned}` : undefined };
    }
    case 'AgilityTechniqueLevel': {
      const technique = shortId(str(data.Technique));
      const needed = num(data.Level);
      const label = `${technique} technique level ${needed}`;
      const xp = (save.agilityTechniqueXp as Record<string, number | undefined> | null | undefined)?.[technique];
      if (xp === undefined) return unknown(label, 'Agility techniques could not be read from this save.');
      const level = agilityTechniqueLevel(xp);
      return level >= needed ? { status: 'met', label } : { status: 'unmet', label, note: `you are level ${level}` };
    }
    case 'AstrologyMajorNodeUnlocked': {
      const node = str(data.MajorNode);
      const label = `Unlock the astrology node “${context.name('AstrologyNode', node)}”`;
      if (!save.astrologyConstellations) return unknown(label, 'Astrology progress could not be read from this save.');
      const unlocked = Object.values(save.astrologyConstellations).some(({ majorNodes }) =>
        majorNodes.some((id) => id === node || shortId(id) === shortId(node)));
      return { status: unlocked ? 'met' : 'unmet', label };
    }
    case 'ToolbeltItemEquipped': {
      const skill = shortId(entityOf(data));
      const item = str(data.Item);
      const label = `${context.name('Item', item)} in the ${skill} toolbelt`;
      const key = TOOLBELT_SAVES[skill as keyof typeof TOOLBELT_SAVES];
      const slots = key ? save[key] : null;
      if (!slots) return unknown(label, `The ${skill} toolbelt is not read from saves yet.`);
      const equipped = Object.values(slots).some((id) => id === item || shortId(id) === shortId(item));
      return { status: equipped ? 'met' : 'unmet', label };
    }
    case 'ItemStatistic': {
      const item = str(data.Item);
      const label = `Find ${context.name('Item', item)}`;
      // Lifetime statistics are not decoded; holding the item proves it was found.
      if ((save.bank.items[shortId(item)] ?? 0) > 0) return { status: 'met', label };
      return unknown(label, 'Not in your bank now; lifetime item statistics are not read from saves yet.');
    }
    case 'QuestComplete':
      return unknown(`Complete the quest “${context.name('Quest', data.Quest)}”`, 'Quest progress is not read from saves yet.');
    case 'QuestStepActive':
    case 'QuestTaskGoalActive':
      return unknown(`Reach step ${num(data.Step) + 1} of “${context.name('Quest', data.Quest)}”`, 'Quest progress is not read from saves yet.');
    case 'MasteryGuildRank':
      return unknown(`Reach the ${context.name('MasteryGuildRank', data.Rank)} rank`, 'Mastery Guild ranks are not read from saves yet.');
    case 'DemoLocked':
      return { status: save.demo ? 'unmet' : 'met', label: 'Full game (not the demo)' };
    case 'EquipmentItemEquipped':
      return unknown(`Equip ${context.name('Item', data.Item)}`, 'Combat equipment is not read from saves yet.');
    case 'SlayerMasterStatistic':
      return unknown(`Complete ${num(data.Value)} tasks for ${context.name('SlayerMaster', data.Master)}`, 'Slayer statistics are not read from saves yet.');
    case 'EnemyStatistic':
      return unknown(`Defeat ${context.name('Enemy', data.Enemy)}`, 'Combat statistics are not read from saves yet.');
    case 'DungeonStatistic':
      return unknown(`Complete ${context.name('Dungeon', data.Dungeon)} ${num(data.Value)}×`, 'Dungeon statistics are not read from saves yet.');
    case 'AstrologyEventStatistic':
      return unknown(`Observe “${context.name('AstrologyObservationEvent', data.Event)}” in Astrology`, 'Astrology statistics are not read from saves yet.');
    case 'HuntingAnimalSpecies':
      return unknown(`Trap a ${context.name('HuntingAnimalSpecies', data.Species)} in Hunting`, 'Hunting statistics are not read from saves yet.');
    case 'HuntingAnimalStatistic':
      return unknown(`Trap ${context.name('HuntingAnimal', data.Animal)} ${num(data.Value)}×`, 'Hunting statistics are not read from saves yet.');
    case 'AgilityCourseStatistic':
      return unknown(`Complete the ${context.name('AgilityCourse', data.Course)} course ${num(data.Value)}×`, 'Agility statistics are not read from saves yet.');
    case 'FarmingRecipe':
      return unknown(`Harvest ${context.name('FarmingRecipe', data.Recipe)}`, 'Farming statistics are not read from saves yet.');
    case 'CurrencyStatistic':
      return unknown(`Earn ${num(data.Value).toLocaleString()} ${context.name('Currency', data.Currency)} from sales`, 'Lifetime statistics are not read from saves yet.');
    case 'CharacterUsingCombatStyle':
      return unknown(`Use the ${shortId(str(data.Style))} combat style`, 'Combat state is not read from saves yet.');
    default:
      return unknown(type.replace(/([a-z])([A-Z])/g, '$1 $2') || 'Unknown requirement', 'This requirement type is not evaluated yet.');
  }
}

function combine(statuses: CheckStatus[], mode: 'all' | 'any'): CheckStatus {
  if (mode === 'all') {
    if (statuses.includes('unmet')) return 'unmet';
    return statuses.includes('unknown') ? 'unknown' : 'met';
  }
  if (statuses.includes('met')) return 'met';
  return statuses.includes('unknown') ? 'unknown' : 'unmet';
}

export function evaluateRequirements(requirements: unknown, context: ProgressContext): RequirementResult {
  const list = Array.isArray(requirements) ? (requirements as RawRequirement[]) : [];
  const groups: RequirementCheck[][] = [];
  for (const requirement of list) {
    const check = checkRequirement(requirement, context);
    if (requirement.Data?.IsOr === true && groups.length > 0) groups[groups.length - 1].push(check);
    else groups.push([check]);
  }
  const evaluated = groups.map((options) => ({ options, status: combine(options.map((option) => option.status), 'any') }));
  return { groups: evaluated, status: combine(evaluated.map((group) => group.status), 'all') };
}
