// The growth advisor: what to do next, worked out from the save and the game's
// own requirements. Each suggestion says why, and how to get what is missing.

import { xpAtLevel } from '../data/xp-table';
import type { GameDataPackage, GameObject } from './game-data.ts';
import { goalType } from './goals.ts';
import { itemIndex, objectAccess, rankedSources, timesFound, type ItemIndex, type RankedSource, type SourceKind } from './item-sources.ts';
import { guildSkills, type GuildProgress, type GuildRank, type GuildTask } from './mastery-guild.ts';
import { describeBonuses } from './modifiers.ts';
import { listUnlocks, type UnlockEntry } from './progression.ts';
import { listQuests, type QuestCost, type QuestGoal, type QuestInfo, type QuestStep } from './quests.ts';
import { evaluateRequirements, shortId, type ProgressContext, type RequirementCheck, type RequirementResult } from './requirements.ts';

export interface GoalAdvice {
  goal: QuestGoal;
  /** Where to do it: the target's own requirements (an enemy's area, a recipe's level…). */
  access: RequirementResult | null;
  /** For goals that ask for an item: where to get it. */
  sources: RankedSource[];
  /** For fights: the combat areas or dungeons open to you where the enemy appears. */
  places: string[];
}

export interface CostAdvice {
  cost: QuestCost;
  short: number;
  sources: RankedSource[];
}

export interface QuestFocus {
  quest: QuestInfo;
  step: QuestStep;
  goals: GoalAdvice[];
  costs: CostAdvice[];
  conditions: RequirementCheck[];
}

export interface Blocker {
  check: RequirementCheck;
  /** Rough effort to clear, used only for ordering. */
  effort: number;
  /** What to do about it, in words. */
  action: string;
}

export interface NearUnlock {
  entry: UnlockEntry;
  blockers: Blocker[];
  effort: number;
}

export interface GuildAdvice {
  guild: GuildProgress;
  next: GuildRank;
  pointsToGo: number;
  /** Unfinished tasks closest to done. */
  nearest: GuildTask[];
  /** What the next rank gives: its bonuses and anything it unlocks. */
  bonuses: string[];
  unlocks: { type: string; id: string; name: string }[];
}

export interface ShopAdvice {
  id: string;
  name: string;
  /** Identical purchases (the same upgrade for several bank tabs, say) are listed once. */
  copies: number;
  gp: number;
  itemCosts: { id: string; name: string; quantity: number; banked: number }[];
  affordable: boolean;
  /** How many other things need this purchase. */
  unlocks: number;
  bonuses: string[];
}

export interface NewItemAdvice {
  id: string;
  name: string;
  source: RankedSource;
}

export interface Advice {
  quests: QuestInfo[];
  focus: QuestFocus[];
  nextQuests: QuestInfo[];
  nearUnlocks: NearUnlock[];
  guilds: GuildAdvice[];
  shop: ShopAdvice[];
  newItems: NewItemAdvice[];
  /** Items never found, or null when the save has no statistics to tell. */
  itemsNeverFound: number | null;
}

/** Object types to look a goal's target up in, to check where it can be done. */
const TARGET_LOOKUP: Record<string, string> = {
  Enemy: 'Enemy',
  Dungeon: 'Dungeon',
  Course: 'AgilityCourse',
  Animal: 'HuntingAnimal',
  Target: 'ThievingRecipe',
  Event: 'AstrologyObservationEvent',
};

const RECIPE_TYPES: Record<string, string> = {
  WoodcuttingCutTree: 'WoodcuttingRecipe',
  MiningMineRock: 'MiningRecipe',
  FishingFishRecipe: 'FishingRecipe',
  ArtisanCreateRecipe: 'ArtisanRecipe',
  CookRecipe: 'CookingRecipe',
  FiremakingBurnRecipe: 'FiremakingRecipe',
  FarmingPlantRecipe: 'FarmingRecipe',
  FarmingHarvestRecipe: 'FarmingRecipe',
};

function goalAccess(goal: QuestGoal, index: ItemIndex, context: ProgressContext): RequirementResult | null {
  const target = goal.target;
  if (!target) return null;
  const type = target.field === 'Recipe' ? RECIPE_TYPES[goalType(goal.goal)] : TARGET_LOOKUP[target.field];
  if (!type) return null;
  const object = context.object(type, target.ref);
  return object ? objectAccess(type, object, index, context) : null;
}

function questFocus(quests: QuestInfo[], index: ItemIndex, context: ProgressContext): QuestFocus[] {
  return quests
    .filter((quest) => quest.status === 'active' && quest.currentStep)
    .map((quest) => {
      const step = quest.currentStep!;
      const goals = step.tasks.flatMap((task) => task.goals)
        .filter((goal) => !goal.complete)
        .map((goal) => ({
          goal,
          access: goalAccess(goal, index, context),
          sources: goal.target?.field === 'Item' ? rankedSources(index, goal.target.ref, context).slice(0, 4) : [],
          places: goal.target?.field === 'Enemy' ? (index.enemyAreas.get(shortId(goal.target.ref)) ?? [])
            .filter((area) => evaluateRequirements([area.UnlockRequirements, area.Requirements].flatMap((list) => (Array.isArray(list) ? list : [])), context).status === 'met')
            .map((area) => (typeof area.DisplayName === 'string' ? area.DisplayName : area.Id)) : [],
        }));
      const costs = step.tasks.flatMap((task) => task.costs).map((cost) => ({
        cost,
        short: Math.max(0, cost.quantity - cost.banked),
        sources: cost.banked >= cost.quantity ? [] : rankedSources(index, cost.item, context).slice(0, 4),
      }));
      const conditions = step.tasks.flatMap((task) => task.conditions);
      return { quest, step, goals, costs, conditions };
    });
}

function blockerFor(check: RequirementCheck, context: ProgressContext): Blocker | null {
  const data = check.data ?? {};
  switch (check.type) {
    case 'Level': {
      const skill = shortId(String((data.Component as { Entity?: string } | undefined)?.Entity ?? ''));
      const need = check.need ?? 0;
      const have = check.have ?? 0;
      const xp = context.save.skills.find((entry) => entry.name === skill)?.xp ?? 0;
      const toGo = Math.max(0, xpAtLevel(need) - xp);
      return { check, effort: (need - have) * 2, action: `Train ${skill} ${need - have} level${need - have === 1 ? '' : 's'} (${Math.round(toGo).toLocaleString()} XP)` };
    }
    case 'ShopPurchase':
      return { check, effort: 3, action: check.label };
    case 'QuestComplete': {
      const state = context.questState(String(data.Quest ?? ''));
      return { check, effort: state === 1 ? 3 : 8, action: state === 1 ? 'Finish the quest you are on' : 'Complete the quest' };
    }
    case 'QuestStepActive':
    case 'QuestTaskGoalActive':
      // Quest-only content: either it is coming up in a quest, or it is gone for good.
      return check.note?.includes('already') ? null : { check, effort: 6, action: 'Reach that step of the quest' };
    case 'MasteryGuildRank': {
      const toGo = Math.max(0, (check.need ?? 0) - (check.have ?? 0));
      return { check, effort: 2 + toGo / 4, action: `Earn ${toGo} more Mastery Guild point${toGo === 1 ? '' : 's'}` };
    }
    default: {
      if (check.have !== undefined && check.need) {
        const remaining = 1 - Math.min(1, check.have / check.need);
        return { check, effort: 2 + remaining * 10, action: check.label };
      }
      return check.status === 'unknown' ? null : { check, effort: 10, action: check.label };
    }
  }
}

function nearUnlocks(entries: UnlockEntry[], context: ProgressContext): NearUnlock[] {
  const near: NearUnlock[] = [];
  for (const entry of entries) {
    if (entry.result.status === 'met') continue;
    const blockers: Blocker[] = [];
    let possible = true;
    for (const group of entry.result.groups) {
      if (group.status === 'met') continue;
      // For alternatives, take the easiest one.
      const options = group.options.map((option) => blockerFor(option, context)).filter((option): option is Blocker => option !== null);
      if (options.length === 0) {
        possible = false;
        break;
      }
      blockers.push(options.sort((a, b) => a.effort - b.effort)[0]);
    }
    if (!possible || blockers.length === 0) continue;
    const effort = blockers.reduce((sum, blocker) => sum + blocker.effort, 0);
    if (effort <= 12) near.push({ entry, blockers, effort });
  }
  return near.sort((a, b) => a.effort - b.effort || a.entry.name.localeCompare(b.entry.name));
}

/** Things each guild rank unlocks, by rank id. */
function rankUnlockIndex(data: GameDataPackage): Map<string, { type: string; id: string; name: string; object: GameObject }[]> {
  const index = new Map<string, { type: string; id: string; name: string; object: GameObject }[]>();
  for (const [type, objects] of Object.entries(data.Objects)) {
    for (const object of objects) {
      if (!Array.isArray(object.Requirements)) continue;
      for (const requirement of object.Requirements as { Type?: string; Data?: { Rank?: string } }[]) {
        if (requirement?.Type !== 'MelvorBase:MasteryGuildRank' || !requirement.Data?.Rank) continue;
        const rank = shortId(requirement.Data.Rank);
        const name = typeof object.DisplayName === 'string' ? object.DisplayName
          : (object.DisplayName as { Singular?: string } | undefined)?.Singular ?? object.Id;
        index.set(rank, [...(index.get(rank) ?? []), { type, id: object.Id, name, object }]);
      }
    }
  }
  return index;
}

const rankIndexes = new WeakMap<GameDataPackage, ReturnType<typeof rankUnlockIndex>>();

function taskCloseness(task: GuildTask): number {
  if (task.max && task.progress !== null) return task.progress / task.max;
  if (task.check?.have !== undefined && task.check.need) return task.check.have / task.check.need;
  return 0;
}

function guildAdvice(data: GameDataPackage, context: ProgressContext): GuildAdvice[] {
  let ranks = rankIndexes.get(data);
  if (!ranks) {
    ranks = rankUnlockIndex(data);
    rankIndexes.set(data, ranks);
  }
  const advice: GuildAdvice[] = [];
  for (const entity of guildSkills(context)) {
    const guild = context.guild(entity);
    const next = guild?.ranks[guild.rankIndex + 1];
    if (!guild || !next) continue;
    const unlocked = ranks.get(next.id) ?? [];
    advice.push({
      guild,
      next,
      pointsToGo: Math.max(0, next.threshold - guild.earned),
      nearest: guild.tasks
        .filter((task) => task.status === 'unmet' && task.revealed && taskCloseness(task) > 0)
        .sort((a, b) => taskCloseness(b) - taskCloseness(a) || b.points - a.points)
        .slice(0, 5),
      bonuses: unlocked.filter((entry) => entry.type === 'MasteryGuildBonus')
        .flatMap((entry) => describeBonuses((entry.object.Rewards as { Bonuses?: unknown } | undefined)?.Bonuses, context)),
      unlocks: unlocked.filter((entry) => entry.type !== 'MasteryGuildBonus').map(({ type, id, name }) => ({ type, id, name })),
    });
  }
  return advice.sort((a, b) => a.pointsToGo - b.pointsToGo);
}

function shopAdvice(data: GameDataPackage, context: ProgressContext): ShopAdvice[] {
  const neededBy = new Map<string, number>();
  for (const objects of Object.values(data.Objects)) {
    for (const object of objects) {
      if (!Array.isArray(object.Requirements)) continue;
      for (const requirement of object.Requirements as { Type?: string; Data?: { ShopPurchase?: string } }[]) {
        if (requirement?.Type === 'MelvorBase:ShopPurchase' && requirement.Data?.ShopPurchase) {
          const id = shortId(requirement.Data.ShopPurchase);
          neededBy.set(id, (neededBy.get(id) ?? 0) + 1);
        }
      }
    }
  }
  const gp = Number(context.save.wallet['GoldPieces'] ?? context.save.wallet['MelvorBase:GoldPieces'] ?? context.save.gp ?? 0);
  const advice: ShopAdvice[] = [];
  for (const purchase of data.Objects.ShopPurchase ?? []) {
    const limit = typeof purchase.DefaultBuyLimit === 'number' ? purchase.DefaultBuyLimit : 0;
    if (limit <= 0) continue; // Unlimited purchases are consumables, not upgrades.
    const owned = context.save.shopPurchases?.[`MelvorBase:${purchase.Id}`] ?? context.save.shopPurchases?.[purchase.Id] ?? 0;
    if (owned >= limit) continue;
    if (evaluateRequirements(purchase.Requirements, context).status !== 'met') continue;
    const costs = (purchase.Costs ?? {}) as { Items?: { Item?: string; Quantity?: number }[]; Currencies?: { Currency?: string; Quantity?: number }[] };
    const price = (costs.Currencies ?? []).find((cost) => shortId(cost.Currency ?? '') === 'GoldPieces')?.Quantity ?? 0;
    if ((costs.Currencies ?? []).some((cost) => shortId(cost.Currency ?? '') !== 'GoldPieces')) continue; // Other currencies are not tracked.
    const itemCosts = (costs.Items ?? []).map((cost) => ({
      id: String(cost.Item ?? ''), name: context.name('Item', cost.Item), quantity: cost.Quantity ?? 1, banked: context.banked(String(cost.Item ?? '')),
    }));
    const bonuses = describeBonuses((purchase.Provides as { Bonuses?: unknown } | undefined)?.Bonuses, context);
    const unlocks = neededBy.get(purchase.Id) ?? 0;
    if (bonuses.length === 0 && unlocks === 0) continue;
    const name = typeof purchase.DisplayName === 'string' ? purchase.DisplayName : purchase.Id;
    const twin = advice.find((entry) => entry.name === name && entry.gp === price && entry.bonuses.join() === bonuses.join() && entry.unlocks === unlocks);
    if (twin) {
      twin.copies++;
      continue;
    }
    advice.push({
      id: purchase.Id,
      name,
      copies: 1,
      gp: price,
      itemCosts,
      affordable: gp >= price && itemCosts.every((cost) => cost.banked >= cost.quantity),
      unlocks,
      bonuses,
    });
  }
  return advice.sort((a, b) => Number(b.affordable) - Number(a.affordable) || b.unlocks - a.unlocks || a.gp - b.gp);
}

const EASY_KINDS: SourceKind[] = ['gather', 'make', 'shop', 'thieving', 'combat', 'chest'];

function newItems(index: ItemIndex, context: ProgressContext): { list: NewItemAdvice[]; neverFound: number | null } {
  if (!context.save.statistics) return { list: [], neverFound: null };
  const list: NewItemAdvice[] = [];
  let neverFound = 0;
  for (const item of index.items) {
    if (item.IgnoreCompletion === true) continue;
    if ((timesFound(context, item.Id) ?? 0) > 0 || context.banked(item.Id) > 0) continue;
    const sources = index.sources(item.Id);
    if (sources.length === 0) continue;
    neverFound++;
    const usable = rankedSources(index, item.Id, context)
      .find((source) => source.access.status === 'met' && EASY_KINDS.includes(source.kind));
    if (usable) list.push({ id: item.Id, name: index.itemName(item.Id), source: usable });
  }
  const order = (advice: NewItemAdvice) => EASY_KINDS.indexOf(advice.source.kind) * 10 - (advice.source.chance ?? 0);
  return { list: list.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)), neverFound };
}

export function buildAdvice(data: GameDataPackage, context: ProgressContext): Advice {
  const index = itemIndex(data);
  const quests = listQuests(data, context);
  const items = newItems(index, context);
  return {
    quests,
    focus: questFocus(quests, index, context),
    nextQuests: quests.filter((quest) => quest.status === 'available'),
    nearUnlocks: nearUnlocks(listUnlocks(data, context), context),
    guilds: guildAdvice(data, context),
    shop: shopAdvice(data, context),
    newItems: items.list,
    itemsNeverFound: items.neverFound,
  };
}
