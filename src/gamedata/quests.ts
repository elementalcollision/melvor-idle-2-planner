// Quests from the game data, with each step, task and goal tracked from the save.

import type { GameDataPackage, GameObject } from './game-data.ts';
import { describeGoal, goalMax, goalTarget, type GameGoal, type GoalTarget } from './goals.ts';
import {
  checkRequirement, evaluateRequirements, QUEST_STATE, shortId,
  type ProgressContext, type RequirementCheck, type RequirementResult,
} from './requirements.ts';

export type QuestStatus = 'complete' | 'finished' | 'active' | 'available' | 'locked' | 'unknown';
export type StepStatus = 'done' | 'active' | 'pending';

export interface QuestGoal {
  id: string;
  label: string;
  progress: number;
  max: number;
  complete: boolean;
  target: GoalTarget | null;
  goal: GameGoal;
}

export interface QuestCost {
  item: string;
  name: string;
  quantity: number;
  banked: number;
}

export interface QuestTask {
  id: string;
  goals: QuestGoal[];
  costs: QuestCost[];
  conditions: RequirementCheck[];
}

export interface QuestStep {
  id: string;
  number: number;
  description: string;
  completedDescription: string;
  status: StepStatus;
  tasks: QuestTask[];
}

export interface QuestReward {
  id: string;
  name: string;
  quantity: number;
}

export interface QuestUnlock {
  type: string;
  id: string;
  name: string;
  /** Unlocked for good when the quest is complete, or only while a step is active. */
  when: 'complete' | 'during';
  step?: number;
}

export interface QuestInfo {
  id: string;
  ref: string;
  name: string;
  description: string;
  category: string;
  categoryName: string;
  order: number;
  status: QuestStatus;
  requirements: RequirementResult;
  recommended: RequirementResult;
  steps: QuestStep[];
  currentStep: QuestStep | null;
  rewards: { items: QuestReward[]; currencies: QuestReward[]; custom: string[] };
  unlocks: QuestUnlock[];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function nameOf(object: GameObject): string {
  const name = object.DisplayName;
  if (typeof name === 'string') return name;
  if (name && typeof name === 'object' && typeof (name as { Singular?: unknown }).Singular === 'string') return (name as { Singular: string }).Singular;
  return object.Id;
}

/** Quests the current game offers: the quest list in the game's config, or every quest not marked to ignore. */
export function releasedQuests(data: GameDataPackage): GameObject[] {
  const quests = data.Objects.Quest ?? [];
  const config = data.EntityConfig?.['MelvorBase:Quests'] as { Quests?: { Id?: string }[] } | undefined;
  const listed = config?.Quests?.map((entry) => shortId(entry.Id ?? '')).filter(Boolean);
  if (listed?.length) {
    const byId = new Map(quests.map((quest) => [quest.Id, quest]));
    return listed.map((id) => byId.get(id)).filter((quest): quest is GameObject => Boolean(quest));
  }
  return quests.filter((quest) => quest.IgnoreCompletion !== true);
}

/** Everything in the game data that a quest unlocks, by quest id. */
function questUnlockIndex(data: GameDataPackage): Map<string, QuestUnlock[]> {
  const index = new Map<string, QuestUnlock[]>();
  for (const [type, objects] of Object.entries(data.Objects)) {
    for (const object of objects) {
      for (const key of ['Requirements', 'UnlockRequirements', 'AccessRequirements']) {
        const requirements = object[key];
        if (!Array.isArray(requirements)) continue;
        for (const requirement of requirements as { Type?: string; Data?: { Quest?: string; Step?: number } }[]) {
          const kind = shortId(requirement?.Type ?? '');
          if (kind !== 'QuestComplete' && kind !== 'QuestStepActive' && kind !== 'QuestTaskGoalActive') continue;
          const quest = shortId(requirement.Data?.Quest ?? '');
          if (!quest) continue;
          const list = index.get(quest) ?? [];
          const when = kind === 'QuestComplete' ? 'complete' : 'during';
          if (!list.some((entry) => entry.type === type && entry.id === object.Id && entry.when === when)) {
            list.push({ type, id: object.Id, name: nameOf(object), when, step: when === 'during' ? (requirement.Data?.Step ?? 0) + 1 : undefined });
          }
          index.set(quest, list);
        }
      }
    }
  }
  return index;
}

const unlockIndexes = new WeakMap<GameDataPackage, Map<string, QuestUnlock[]>>();

export function listQuests(data: GameDataPackage, context: ProgressContext): QuestInfo[] {
  let unlocks = unlockIndexes.get(data);
  if (!unlocks) {
    unlocks = questUnlockIndex(data);
    unlockIndexes.set(data, unlocks);
  }
  const savedQuests = context.save.quests;
  return releasedQuests(data).map((quest, order) => {
    const ref = `MelvorBase:${quest.Id}`;
    const saved = savedQuests?.[ref] ?? savedQuests?.[quest.Id];
    const state = savedQuests ? (saved?.state ?? QUEST_STATE.notStarted) : null;
    const requirements = evaluateRequirements(quest.Requirements, context);
    const recommendedRaw = (quest.VisualOnlyRecommendedRequirements as { Conditions?: unknown } | null | undefined)?.Conditions;
    const recommended = evaluateRequirements(recommendedRaw, context);

    const steps: QuestStep[] = (Array.isArray(quest.Steps) ? quest.Steps as Record<string, unknown>[] : []).map((step, index) => {
      const stepId = text(step.Id) || String(index);
      const savedStep = saved?.steps[stepId];
      const status: StepStatus = state === null ? 'pending'
        : state >= QUEST_STATE.finished || savedStep?.state === 2 ? 'done'
          : savedStep?.state === 1 ? 'active' : 'pending';
      const tasks = (Array.isArray(step.TasksInOrder) ? step.TasksInOrder as Record<string, unknown>[] : []).map((task, taskIndex) => {
        const taskId = text(task.Id) || String(taskIndex);
        const savedTask = savedStep?.tasks[taskId];
        const goals = (Array.isArray(task.Goals) ? task.Goals as GameGoal[] : []).map((goal, goalIndex): QuestGoal => {
          const goalId = text(goal.Data?.Id) || String(goalIndex);
          const savedGoal = savedTask?.goals[goalId];
          const max = goalMax(goal);
          const complete = status === 'done' || savedGoal?.complete === true;
          return {
            id: goalId, label: describeGoal(goal, context), max, complete, goal, target: goalTarget(goal),
            progress: complete ? max : Math.min(max, savedGoal?.progress ?? 0),
          };
        });
        const costItems = ((task.Costs as { Items?: { Item?: string; Quantity?: number }[] } | null | undefined)?.Items ?? []);
        const costs = costItems.map((cost): QuestCost => ({
          item: text(cost.Item), name: context.name('Item', cost.Item), quantity: cost.Quantity ?? 1, banked: context.banked(text(cost.Item)),
        }));
        const conditions = (Array.isArray(task.ConditionGoals) ? task.ConditionGoals as { Type?: unknown; Data?: Record<string, unknown> }[] : [])
          .map((condition) => checkRequirement(condition, context));
        return { id: taskId, goals, costs, conditions };
      });
      return {
        id: stepId, number: index + 1, description: text(step.Description), completedDescription: text(step.CompletedDescription), status, tasks,
      };
    });

    const status: QuestStatus = state === null ? 'unknown'
      : state >= QUEST_STATE.complete ? 'complete'
        : state === QUEST_STATE.finished ? 'finished'
          : state === QUEST_STATE.active ? 'active'
            : requirements.status === 'met' ? 'available' : requirements.status === 'unmet' ? 'locked' : 'unknown';

    const rewards = (quest.Rewards ?? {}) as {
      Items?: { Item?: string; Quantity?: number }[];
      Currency?: { Currency?: string; Quantity?: number }[];
      CustomRewards?: unknown;
    };
    const category = shortId(text(quest.Category));
    return {
      id: quest.Id,
      ref,
      name: nameOf(quest),
      description: text(quest.Description),
      category,
      categoryName: context.name('QuestCategory', category),
      order,
      status,
      requirements,
      recommended,
      steps,
      currentStep: status === 'active' ? steps.find((step) => step.status === 'active') ?? null : null,
      rewards: {
        items: (rewards.Items ?? []).map((reward) => ({ id: text(reward.Item), name: context.name('Item', reward.Item), quantity: reward.Quantity ?? 1 })),
        currencies: (rewards.Currency ?? []).map((reward) => ({ id: text(reward.Currency), name: context.name('Currency', reward.Currency), quantity: reward.Quantity ?? 0 })),
        custom: typeof rewards.CustomRewards === 'string' ? rewards.CustomRewards.split('\n').filter(Boolean) : [],
      },
      unlocks: (unlocks.get(quest.Id) ?? []).filter((unlock) => unlock.type !== 'Quest' || unlock.id !== quest.Id),
    };
  });
}

/** Words for an object type: `WoodcuttingRecipe` → "Woodcutting", `CombatArea` → "Combat area". */
export function typeLabel(type: string): string {
  const base = type.replace(/(Recipe|NavigationOption)$/, '');
  const words = base.replace(/([a-z])([A-Z])/g, '$1 $2');
  return words.charAt(0) + words.slice(1).toLowerCase();
}
