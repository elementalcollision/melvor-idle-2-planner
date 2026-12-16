// Evaluates the game's own unlock requirements against a decoded save.
//
// Every requirement gets one of three answers: met, unmet, or unknown. A
// requirement the save does not expose (or a save too old to hold it) is
// reported as unknown with the reason, rather than guessed. Requirements
// marked `IsOr` are alternatives to the one before them.

import { agilityTechniqueLevel } from '../data/agility';
import { levelForXp } from '../data/xp-table';
import type { DecodedSave } from '../schemas/save';
import type { GameDataPackage, GameObject } from './game-data.ts';
import { guildProgress, type GuildProgress } from './mastery-guild.ts';

export type CheckStatus = 'met' | 'unmet' | 'unknown';

export interface RequirementCheck {
  status: CheckStatus;
  label: string;
  /** Why the answer is unknown, or how far off an unmet requirement is. */
  note?: string;
  /** Requirement type without namespace, such as `Level` or `QuestComplete`. */
  type?: string;
  /** The requirement's own data, for callers that want to act on it. */
  data?: Record<string, unknown>;
  /** How far along a countable requirement is. */
  have?: number;
  need?: number;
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

/** Quest states as the save stores them. */
export const QUEST_STATE = { notStarted: 0, active: 1, finished: 2, complete: 3 } as const;

export class ProgressContext {
  readonly save: DecodedSave;
  readonly data: GameDataPackage;
  private readonly indexes = new Map<string, Map<string, GameObject>>();
  private readonly levels = new Map<string, number>();
  private readonly guilds = new Map<string, GuildProgress | null>();
  private names: Map<string, string> | null = null;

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

  /** Display name for any game reference, whatever its type; prefer `name(type, ref)` when the type is known. */
  anyName(ref: unknown): string {
    if (typeof ref !== 'string') return 'unknown';
    if (!this.names) {
      this.names = new Map();
      for (const objects of Object.values(this.data.Objects)) {
        for (const object of objects) {
          const name = displayName(object);
          if (name && !this.names.has(object.Id)) this.names.set(object.Id, name);
        }
      }
    }
    return this.names.get(shortId(ref)) ?? shortId(ref).replace(/([a-z])([A-Z0-9])/g, '$1 $2');
  }

  level(skillRef: string): number | null {
    return this.levels.get(shortId(skillRef)) ?? null;
  }

  /** The skill's Mastery Guild progress, or null when the save or game data has no guild for it. */
  guild(entity: string): GuildProgress | null {
    const key = entity.includes(':') ? entity : `MelvorBase:${entity}`;
    if (!this.guilds.has(key)) {
      this.guilds.set(key, null); // Guards against a rank requirement inside the guild's own tasks.
      this.guilds.set(key, guildProgress(key, this));
    }
    return this.guilds.get(key) ?? null;
  }

  /** Quest state from the save: 0 when the quest has not been started, null when quests could not be read. */
  questState(ref: string): number | null {
    if (!this.save.quests) return null;
    const quest = this.save.quests[ref] ?? this.save.quests[`MelvorBase:${shortId(ref)}`];
    return quest?.state ?? QUEST_STATE.notStarted;
  }

  /** A lifetime statistic: a number, a count for one key, or undefined when the save does not have it. */
  statistic(name: string, key?: string): number | undefined {
    const statistics = this.save.statistics;
    if (!statistics) return undefined;
    const value = statistics[name] ?? statistics[`MelvorBase:${shortId(name)}`];
    if (value === undefined) return undefined;
    if (key === undefined) return typeof value === 'number' ? value : undefined;
    if (typeof value === 'number') return undefined;
    return value[key] ?? value[`MelvorBase:${shortId(key)}`] ?? 0;
  }

  /** Items in the bank now, by short or full id. */
  banked(item: string): number {
    return this.save.bank.items[shortId(item)] ?? this.save.bank.items[item] ?? 0;
  }
}

/** Requirement types that compare a keyed lifetime statistic with a value, and the field holding the key. */
const KEYED_STATISTICS: Record<string, { field: string; type: string; verb: string }> = {
  ItemStatistic: { field: 'Item', type: 'Item', verb: 'Find' },
  EnemyStatistic: { field: 'Enemy', type: 'Enemy', verb: 'Defeat' },
  DungeonStatistic: { field: 'Dungeon', type: 'Dungeon', verb: 'Complete' },
  SlayerMasterStatistic: { field: 'Master', type: 'SlayerMaster', verb: 'Complete Slayer tasks for' },
  AgilityCourseStatistic: { field: 'Course', type: 'AgilityCourse', verb: 'Complete the course' },
  HuntingAnimalStatistic: { field: 'Animal', type: 'HuntingAnimal', verb: 'Trap' },
  HuntingAnimalSpecies: { field: 'Species', type: 'HuntingAnimalSpecies', verb: 'Trap' },
  AstrologyEventStatistic: { field: 'Event', type: 'AstrologyObservationEvent', verb: 'Observe' },
  CurrencyStatistic: { field: 'Currency', type: 'Currency', verb: 'Earn' },
  FarmingRecipe: { field: 'Recipe', type: 'FarmingRecipe', verb: 'Harvest' },
  RanchingAnimalStatistic: { field: 'Animal', type: 'RanchingAnimal', verb: 'Raise' },
};

/** Verbs for statistics whose name says more than the requirement type does. */
const STATISTIC_VERBS: [RegExp, string][] = [
  [/^BankItemFound$/, 'Find'],
  [/^(\w+?)ItemGained$/, 'Get'],
  [/^(\w+?)ItemSpent$/, 'Use'],
  [/^BankItemOpened$/, 'Open'],
  [/^ShopItemBought$/, 'Buy'],
  [/^BankCurrencyFromSale$/, 'Earn from sales'],
  [/TimeSpentAlive/, 'Keep alive'],
];

function statisticLabel(statistic: string, verb: string, name: string, value: number): string {
  const stat = shortId(statistic);
  for (const [pattern, label] of STATISTIC_VERBS) {
    const match = stat.match(pattern);
    if (!match) continue;
    const skill = match[1] && match[1] !== 'Bank' ? ` from ${match[1]}` : '';
    if (label === 'Earn from sales') return `Earn ${value.toLocaleString()} ${name} from sales`;
    if (label === 'Keep alive') return `Keep ${name} alive for ${formatSeconds(value)}`;
    return `${label} ${name}${value > 1 ? ` ×${value.toLocaleString()}` : ''}${skill}`;
  }
  if (verb === 'Earn') return `Earn ${value.toLocaleString()} ${name}`;
  return `${verb} ${name}${value > 1 ? ` ×${value.toLocaleString()}` : ''}`;
}

function formatSeconds(seconds: number): string {
  if (seconds >= 3600) return `${Math.round(seconds / 360) / 10} h`;
  if (seconds >= 60) return `${Math.round(seconds / 6) / 10} min`;
  return `${seconds} s`;
}

function progressNote(have: number, needed: number): string {
  return `${Math.floor(have).toLocaleString()} / ${needed.toLocaleString()}`;
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const str = (value: unknown) => (typeof value === 'string' ? value : '');
const unknown = (label: string, note: string): RequirementCheck => ({ status: 'unknown', label, note });

function entityOf(data: Record<string, unknown>): string {
  const component = data.Component as { Entity?: unknown } | undefined;
  return str(component?.Entity);
}

export function checkRequirement(requirement: RawRequirement, context: ProgressContext): RequirementCheck {
  const check = evaluate(requirement, context);
  return { ...check, type: shortId(str(requirement.Type)), data: requirement.Data };
}

function evaluate(requirement: RawRequirement, context: ProgressContext): RequirementCheck {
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
      return level >= needed ? { status: 'met', label, have: level, need: needed } : { status: 'unmet', label, note: `you are level ${level}`, have: level, need: needed };
    }
    case 'ShopPurchase': {
      const ref = str(data.ShopPurchase);
      const amount = Math.max(1, num(data.Amount));
      const label = `Buy “${context.name('ShopPurchase', ref)}”${amount > 1 ? ` ×${amount}` : ''} from the shop`;
      if (!save.shopPurchases) return unknown(label, 'Shop purchases could not be read from this save.');
      const owned = save.shopPurchases[ref] ?? save.shopPurchases[shortId(ref)] ?? 0;
      return owned >= amount ? { status: 'met', label, have: owned, need: amount }
        : { status: 'unmet', label, note: amount > 1 ? `bought ${owned}` : undefined, have: owned, need: amount };
    }
    case 'AgilityTechniqueLevel': {
      const technique = shortId(str(data.Technique));
      const needed = num(data.Level);
      const label = `${technique} technique level ${needed}`;
      const xp = (save.agilityTechniqueXp as Record<string, number | undefined> | null | undefined)?.[technique];
      if (xp === undefined) return unknown(label, 'Agility techniques could not be read from this save.');
      const level = agilityTechniqueLevel(xp);
      return level >= needed ? { status: 'met', label, have: level, need: needed } : { status: 'unmet', label, note: `you are level ${level}`, have: level, need: needed };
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
    case 'QuestComplete': {
      const quest = str(data.Quest);
      const label = `Complete the quest “${context.name('Quest', quest)}”`;
      const state = context.questState(quest);
      if (state === null) return unknown(label, 'Quest progress could not be read from this save.');
      if (state >= QUEST_STATE.finished) return { status: 'met', label };
      return { status: 'unmet', label, note: state === QUEST_STATE.active ? 'in progress' : 'not started' };
    }
    case 'QuestStepActive':
    case 'QuestTaskGoalActive': {
      const quest = str(data.Quest);
      const stepIndex = num(data.Step);
      const label = `During step ${stepIndex + 1} of “${context.name('Quest', quest)}”`;
      const state = context.questState(quest);
      if (state === null) return unknown(label, 'Quest progress could not be read from this save.');
      const step = (context.save.quests?.[quest] ?? context.save.quests?.[`MelvorBase:${shortId(quest)}`])?.steps[String(stepIndex)];
      if (state >= QUEST_STATE.finished) return { status: 'unmet', label, note: 'quest already complete; this was quest-only' };
      if (!step || step.state === 0) return { status: 'unmet', label, note: state === QUEST_STATE.active ? 'step not reached yet' : 'quest not started' };
      if (step.state !== 1) return { status: 'unmet', label, note: 'step already done' };
      const goalId = type === 'QuestTaskGoalActive' ? data.GoalId : data.GoalIdIncomplete;
      if (goalId !== null && goalId !== undefined) {
        const task = step.tasks[String(data.Task ?? 0)];
        const goal = task?.goals[String(goalId)];
        if (goal?.complete) return { status: 'unmet', label, note: 'that goal is already done' };
      }
      return { status: 'met', label };
    }
    case 'MasteryGuildRank': {
      const skill = entityOf(data);
      const rankRef = str(data.Rank);
      const label = `Reach the ${context.name('MasteryGuildRank', rankRef)} rank`;
      const guild = context.guild(skill);
      if (!guild) return unknown(label, 'Mastery Guild progress could not be read from this save.');
      const needed = guild.ranks.findIndex((rank) => rank.id === shortId(rankRef));
      if (needed === -1) return unknown(label, 'This rank is not in the game data.');
      const have = guild.rankIndex;
      if (have >= needed) return { status: 'met', label };
      const points = guild.ranks[needed].threshold - guild.earned;
      return { status: guild.uncertain > 0 && guild.earned + guild.uncertain >= guild.ranks[needed].threshold ? 'unknown' : 'unmet',
        label, note: `${points.toLocaleString()} more guild point${points === 1 ? '' : 's'} (you are ${guild.ranks[have].name})`,
        have: guild.earned, need: guild.ranks[needed].threshold };
    }
    case 'EquipmentItemEquipped': {
      const item = str(data.Item);
      const label = `Equip ${context.name('Item', item)}`;
      if (!save.equipment) return unknown(label, 'Combat equipment could not be read from this save.');
      const equipped = Object.values(save.equipment).some((slot) => slot.item === item || shortId(slot.item) === shortId(item));
      return { status: equipped ? 'met' : 'unmet', label };
    }
    case 'PetUnlocked': {
      const pet = str(data.Pet);
      const label = `Find the pet ${context.name('Pet', pet)}`;
      if (!save.pets) return unknown(label, 'Pets could not be read from this save.');
      return { status: save.pets[pet] ?? save.pets[`MelvorBase:${shortId(pet)}`] ? 'met' : 'unmet', label };
    }
    case 'ValueStatistic': {
      const statistic = str(data.Statistic);
      const needed = num(data.Value);
      const label = `${shortId(statistic).replace(/([a-z])([A-Z0-9])/g, '$1 $2')}: ${needed.toLocaleString()}`;
      const have = context.statistic(statistic);
      if (have === undefined) return unknown(label, 'This statistic is not in your save.');
      return have >= needed ? { status: 'met', label, have, need: needed } : { status: 'unmet', label, note: progressNote(have, needed), have, need: needed };
    }
    case 'AgilityNumTechniquesLevel': {
      const count = num(data.NumTechniques);
      const needed = num(data.Level);
      const label = `${count} agility techniques at level ${needed}`;
      const techniques = save.agilityTechniqueXp as Record<string, number | undefined> | null | undefined;
      if (!techniques) return unknown(label, 'Agility techniques could not be read from this save.');
      const have = Object.values(techniques).filter((xp) => xp !== undefined && agilityTechniqueLevel(xp) >= needed).length;
      return have >= count ? { status: 'met', label, have, need: count } : { status: 'unmet', label, note: `${have} of ${count}`, have, need: count };
    }
    case 'AstrologyMajorNodeUnlockCount':
    case 'AstrologyMinorNodeUnlockCount': {
      const constellation = shortId(str(data.Constellation));
      const count = num(data.Count);
      const major = type === 'AstrologyMajorNodeUnlockCount';
      const label = `Unlock ${count} ${major ? 'major' : 'minor'} node${count === 1 ? '' : 's'} in ${context.name('AstrologyConstellation', data.Constellation)}`;
      const progress = save.astrologyConstellations?.[constellation];
      if (!save.astrologyConstellations) return unknown(label, 'Astrology progress could not be read from this save.');
      const have = progress ? (major ? progress.majorNodes : progress.minorNodes).length : 0;
      return have >= count ? { status: 'met', label, have, need: count } : { status: 'unmet', label, note: `${have} of ${count}`, have, need: count };
    }
    case 'HuntingUniqueRareSpeciesFound':
    case 'HuntingUniqueCollectablesFound': {
      const count = num(data.Count);
      const rare = type === 'HuntingUniqueRareSpeciesFound';
      const label = `Find ${count} different ${rare ? 'rare species' : 'collectables'} in Hunting`;
      const journal = save.huntingJournal;
      const have = rare ? journal?.uniqueRareSpecies : journal?.uniqueCollectables;
      if (have === null || have === undefined) return unknown(label, 'The Hunting journal could not be read from this save.');
      return have >= count ? { status: 'met', label, have, need: count } : { status: 'unmet', label, note: `${have} of ${count}`, have, need: count };
    }
    case 'HuntingMaxLevelAnimals':
      return unknown(`Raise ${num(data.Count)} journal entr${num(data.Count) === 1 ? 'y' : 'ies'} to level ${num(data.Level)}`, 'Journal levels are not worked out yet.');
    case 'AgilityShortcutsCreated': {
      const count = num(data.Count);
      const label = `Create ${count} agility shortcut${count === 1 ? '' : 's'}`;
      return unknown(label, 'Agility shortcuts are not read from saves yet.');
    }
    case 'CharacterUsingCombatStyle':
      return unknown(`Use the ${shortId(str(data.Style))} combat style`, 'Your combat style is not read from saves yet.');
    default: {
      const keyed = KEYED_STATISTICS[type];
      if (keyed) {
        const key = str(data[keyed.field]);
        const statistic = str(data.Statistic);
        const needed = Math.max(1, num(data.Value));
        const label = statisticLabel(statistic, keyed.verb, context.name(keyed.type, key), needed);
        const have = context.statistic(statistic, key);
        if (have === undefined) {
          // Older saves have no statistics; holding the item still proves it was found.
          if (type === 'ItemStatistic' && context.banked(key) >= needed) return { status: 'met', label };
          return unknown(label, 'This statistic is not in your save.');
        }
        return have >= needed ? { status: 'met', label, have, need: needed }
          : { status: 'unmet', label, note: needed > 1 ? progressNote(have, needed) : undefined, have, need: needed };
      }
      return unknown(type.replace(/([a-z])([A-Z])/g, '$1 $2') || 'Unknown requirement', 'This requirement type is not evaluated yet.');
    }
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
