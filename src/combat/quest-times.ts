// How long the quests still to do would take you: every unfinished goal and hand-in of the steps left, timed with
// your own kill rates, tools, bonuses and bank. Runs in the combat worker, beside the loadouts it fights with.

import { goalType } from '../gamedata/goals.ts';
import { listQuests, type QuestGoal } from '../gamedata/quests.ts';
import { shortId } from '../gamedata/requirements.ts';
import { goalSkills, skillGoalTime } from '../gamedata/skill-setup.ts';
import type { CombatSession } from './engine.ts';

export interface PartTime {
  /** Hours left, or null when it cannot be timed. */
  hours: number | null;
  /** The source, fight or recipe the time uses, or why there is none. */
  how: string;
  /** The way timed is not open to you yet: a recipe above your level, a locked source. */
  locked: boolean;
  /** The time leaves out getting materials beyond what the bank holds, so the real time is longer. */
  materials?: boolean;
}

export interface QuestTiming {
  quest: string;
  /** Hours for the parts that can be timed and are open to you. */
  hours: number;
  timed: number;
  /** Parts timed only by a way that is not open to you yet. */
  locked: number;
  /** Parts with no time at all. */
  untimed: number;
  /** Each unfinished goal and hand-in of the steps left, by `goalKey` or `costKey`. */
  parts: Record<string, PartTime>;
}

export const goalKey = (step: string, task: string, goal: string) => `${step}/${task}/goal/${goal}`;
export const costKey = (step: string, task: string, item: string) => `${step}/${task}/cost/${item}`;

const whole = (value: number) => Math.round(value).toLocaleString('en-US');

/** `count` more of an item by its quickest open source. */
export function itemTime(session: CombatSession, item: string, count: number): PartTime {
  const sources = session.acquirer.sources(item, count);
  let best: (typeof sources)[number] | null = null;
  for (const source of sources) {
    if (source.hours === null || source.status === 'locked') continue;
    if (!best || source.hours < best.hours!) best = source;
  }
  if (best) return { hours: best.hours, how: best.how, locked: false };
  const locked = sources.find((source) => source.status === 'locked');
  if (locked) return { hours: null, how: locked.how, locked: true };
  return { hours: null, how: sources[0]?.how ?? 'No known source', locked: false };
}

/** `count` more kills of an enemy, or runs of a dungeon, with your best saved loadout. */
export function fightTime(session: CombatSession, kind: 'enemy' | 'dungeon', id: string, count: number): PartTime {
  const dungeon = kind === 'dungeon';
  const perHour = session.rate(kind, shortId(id));
  if (perHour <= 0) return { hours: null, how: dungeon ? 'Your loadouts cannot clear it' : 'Your loadouts cannot beat it', locked: false };
  return { hours: count / perHour, how: `${whole(perHour)} ${dungeon ? 'runs' : 'kills'} an hour with your best loadout`, locked: false };
}

/** `count` more completions of an Agility course, by its quickest path. */
export function courseTime(session: CombatSession, id: string, count: number): PartTime {
  const rate = session.actionRate('AgilityCourse', shortId(id), 'Agility');
  if (!rate || !(rate.actions > 0)) return { hours: null, how: 'No rate for this course', locked: false };
  return { hours: count / rate.actions, how: `Its quickest path, ${whole(rate.actions)} runs an hour`, locked: false };
}

function goalTime(session: CombatSession, goal: QuestGoal, remaining: number): PartTime {
  const type = goalType(goal.goal);
  const data = goal.goal.Data ?? {};
  const target = goal.target ? shortId(goal.target.ref) : null;
  if (type === 'ActionGainItem' && goal.target?.field === 'Item' && target) return itemTime(session, target, remaining);
  if (type === 'CombatKillEnemy' && goal.target?.field === 'Enemy' && target) return fightTime(session, 'enemy', target, remaining);
  if (type === 'CompleteDungeon' && target) return fightTime(session, 'dungeon', target, remaining);
  if (type === 'AgilityCompleteCourse' && target) return courseTime(session, target, remaining);
  // Skill goals: the skill (of those the goal type could be) whose open recipe gets there soonest.
  let best: { seconds: number; blocked: string | null; how: string } | null = null;
  for (const entity of goalSkills(type)) {
    const time = skillGoalTime(session.context, session.recipesFor(entity), session.bonusesFor(entity), type, data, remaining);
    if (!time) continue;
    const better = !best || (!time.blocked && !!best.blocked) || (!time.blocked === !best.blocked && time.seconds < best.seconds);
    if (better) best = { seconds: time.seconds, blocked: time.blocked, how: `${shortId(entity)}: ${time.blocked ?? `${time.recipe}${time.method ? `, ${time.method}` : ''}`}` };
  }
  if (best) return { hours: best.seconds / 3600, how: best.how, locked: best.blocked !== null };
  return { hours: null, how: 'This kind of goal is not timed yet', locked: false };
}

/** Times for every quest not yet done, by quest id. */
export function questTimes(session: CombatSession): Record<string, QuestTiming> {
  const out: Record<string, QuestTiming> = {};
  for (const quest of listQuests(session.gameData, session.context)) {
    if (quest.status === 'complete' || quest.status === 'finished') continue;
    const timing: QuestTiming = { quest: quest.id, hours: 0, timed: 0, locked: 0, untimed: 0, parts: {} };
    const add = (key: string, part: PartTime) => {
      timing.parts[key] = part;
      if (part.locked) timing.locked += 1;
      else if (part.hours === null) timing.untimed += 1;
      else { timing.timed += 1; timing.hours += part.hours; }
    };
    for (const step of quest.steps) {
      if (step.status === 'done') continue;
      for (const task of step.tasks) {
        const gaining = new Map<string, number>();
        for (const goal of task.goals) {
          const remaining = Math.max(0, goal.max - goal.progress);
          if (goal.complete || remaining <= 0) continue;
          add(goalKey(step.id, task.id, goal.id), goalTime(session, goal, remaining));
          if (goalType(goal.goal) === 'ActionGainItem' && goal.target?.field === 'Item') {
            const item = shortId(goal.target.ref);
            gaining.set(item, (gaining.get(item) ?? 0) + remaining);
          }
        }
        for (const cost of task.costs) {
          // Items the task's own goals already get count towards its hand-in.
          const short = cost.quantity - cost.banked - (gaining.get(shortId(cost.item)) ?? 0);
          if (short > 0) add(costKey(step.id, task.id, cost.item), itemTime(session, shortId(cost.item), short));
        }
      }
    }
    out[quest.id] = timing;
  }
  return out;
}
