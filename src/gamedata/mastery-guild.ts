// Mastery Guild progress for one skill, worked out from the game data and the save.
//
// Each skill's guild has tasks in categories worth a fixed number of points
// (Novice 1 … Expert 12). A rank needs a share of all the skill's points. The
// save records each task's goal progress and whether its trigger has fired;
// tasks without a goal are checked through their condition instead (a level,
// a statistic, a pet…).

import type { GameDataPackage, GameObject } from './game-data.ts';
import { describeGoal, type GameGoal } from './goals.ts';
import { checkRequirement, shortId, type CheckStatus, type ProgressContext, type RequirementCheck } from './requirements.ts';

export interface GuildRank {
  id: string;
  name: string;
  /** Share of all guild points the rank needs, 0–1. */
  share: number;
  /** Points the rank needs. */
  threshold: number;
}

export interface GuildTask {
  id: string;
  category: string;
  categoryName: string;
  points: number;
  label: string;
  status: CheckStatus;
  /** False until the task's trigger (for example equipping an item) has fired in the game. */
  revealed: boolean;
  progress: number | null;
  max: number | null;
  check?: RequirementCheck;
}

export interface GuildProgress {
  skill: string;
  entity: string;
  total: number;
  earned: number;
  /** Points in tasks whose state cannot be told from the save. */
  uncertain: number;
  ranks: GuildRank[];
  rankIndex: number;
  tasks: GuildTask[];
}

interface ConfigEntry {
  Id?: string;
  Priority?: number;
}

function ids(entries: unknown): string[] {
  if (!Array.isArray(entries)) return [];
  return [...(entries as ConfigEntry[])]
    .sort((a, b) => (a.Priority ?? 0) - (b.Priority ?? 0))
    .map((entry) => (typeof entry.Id === 'string' ? shortId(entry.Id) : ''))
    .filter(Boolean);
}

function displayName(object: GameObject | undefined, fallback: string): string {
  const name = object?.DisplayName;
  return typeof name === 'string' ? name : fallback;
}

/** Placeholder text the game ships on some tasks; the goal describes them better. */
const PLACEHOLDER_DESCRIPTION = /custom description for a custom task/i;

export function guildProgress(entity: string, context: ProgressContext): GuildProgress | null {
  const config = context.data.EntityConfig?.[entity] as Record<string, unknown> | undefined;
  const taskIds = ids(config?.MasteryGuildTasks);
  if (!config || taskIds.length === 0) return null;
  const saved = context.save.masteryGuilds?.[entity];
  if (!saved) return null;

  const skill = shortId(entity);
  const categories = new Map<string, GameObject>();
  for (const id of ids(config.MasteryGuildCategories)) {
    const category = context.object('MasteryGuildCategory', id);
    if (category) categories.set(id, category);
  }

  const tasks: GuildTask[] = [];
  let total = 0;
  let earned = 0;
  let uncertain = 0;
  for (const id of taskIds) {
    const task = context.object('MasteryGuildTask', id);
    if (!task) continue;
    const categoryId = shortId(String(task.Category ?? ''));
    const category = categories.get(categoryId) ?? context.object('MasteryGuildCategory', categoryId);
    const points = typeof category?.BasePoints === 'number' ? category.BasePoints : 0;
    total += points;

    const state = saved[`MelvorBase:${id}`] ?? saved[id];
    const goal = task.Goal as GameGoal | null | undefined;
    const condition = task.ConditionGoal as GameGoal | null | undefined;
    const revealed = state?.triggerMet ?? !task.TriggerGoal;
    let status: CheckStatus = 'unmet';
    let check: RequirementCheck | undefined;
    let label: string;
    let max: number | null = null;
    let progress: number | null = null;

    if (goal) {
      label = describeGoal(goal, context);
      max = typeof goal.Data?.MaxProgress === 'number' ? goal.Data.MaxProgress : null;
      progress = state?.progress ?? 0;
      if (!state) status = 'unknown';
      else if (state.goalComplete) status = 'met';
    } else if (condition) {
      // A bare level condition means the guild's own skill.
      const data = { ...(condition.Data ?? {}) };
      if (shortId(String(condition.Type ?? '')) === 'Level' && !data.Component) data.Component = { Entity: entity };
      check = checkRequirement({ Type: condition.Type, Data: data }, context);
      label = check.label;
      status = check.status;
    } else {
      label = typeof task.CustomDescription === 'string' && !PLACEHOLDER_DESCRIPTION.test(task.CustomDescription)
        ? task.CustomDescription : id;
      status = 'unknown';
    }
    if (!revealed && status === 'met') status = 'unknown';

    if (status === 'met') earned += points;
    else if (status === 'unknown') uncertain += points;
    tasks.push({
      id, category: categoryId, categoryName: displayName(category, categoryId), points, label, status, revealed, progress, max, check,
    });
  }

  const ranks: GuildRank[] = ids(config.MasteryGuildRanks)
    .map((id) => {
      const rank = context.object('MasteryGuildRank', id);
      const share = typeof rank?.PointPercentRequired === 'number' ? rank.PointPercentRequired : 0;
      return { id, name: displayName(rank, id), share, threshold: Math.max(0, Math.ceil(total * share - 1e-9)) };
    })
    .sort((a, b) => a.share - b.share);
  if (ranks.length === 0) return null;
  const rankIndex = ranks.reduce((best, rank, index) => (rank.threshold <= earned ? index : best), 0);
  return { skill, entity, total, earned, uncertain, ranks, rankIndex, tasks };
}

/** Skills that have a Mastery Guild, in the game's order. */
export function guildEntities(data: GameDataPackage): string[] {
  return Object.entries(data.EntityConfig ?? {})
    .filter(([, config]) => ids((config as Record<string, unknown>)?.MasteryGuildTasks).length > 0)
    .map(([entity]) => entity);
}

export function guildSkills(context: ProgressContext): string[] {
  return guildEntities(context.data);
}
