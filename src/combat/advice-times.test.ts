import { describe, expect, it } from 'vitest';
import type { Advice, NearUnlock } from '../gamedata/advisor';
import type { QuestInfo } from '../gamedata/quests';
import type { GuildOutlook } from '../gamedata/skill-plans';
import { quickestWins, unlockKey, type AdviceTimes, type UnlockTiming } from './advice-times';
import type { QuestTiming } from './quest-times';

const quest = (id: string, status: QuestInfo['status']) => ({
  id, ref: `MelvorBase:${id}`, name: id, status, steps: [], unlocks: [],
  rewards: { items: [{ id: 'Pie', name: 'Pie', quantity: 2 }], currencies: [{ id: 'GoldPieces', name: 'Gold Pieces', quantity: 1000 }], custom: [] },
}) as unknown as QuestInfo;

const near = (id: string, actions: string[]): NearUnlock => ({
  entry: { type: 'CookingRecipe', id, name: id, skill: 'Cooking', level: null, result: { status: 'unmet', groups: [] }, otherGroups: [] },
  blockers: actions.map((action) => ({ check: { status: 'unmet', label: action }, effort: 2, action })),
  effort: 2,
});

const timing = (hours: number | null, materials = false): UnlockTiming => ({ hours, materials, blockers: [] });
const questTiming = (id: string, hours: number, untimed = 0): QuestTiming => ({ quest: id, hours, timed: 2, locked: 0, untimed, parts: {} });
const guild = (skill: string, hours: number | null, covers = true): GuildOutlook => ({
  entity: `MelvorBase:${skill}`, skill, rank: 'Initiate', earned: 0, total: 100, next: 'Apprentice', pointsNeeded: 5,
  hours, covers, tasks: 2, rewards: [`+10% ${skill} XP`], note: null,
});

describe('quickest wins', () => {
  const unlocks = [
    near('Pie', ['Train Cooking 1 level']), near('Cake', ['Train Cooking 1 level']),
    near('Stew', ['Train Cooking 2 levels']), near('Roast', ['Train Cooking 3 levels']),
    near('Feast', ['Train Cooking 4 levels']), near('Bars', ['Train Smithing 1 level']),
  ];
  const advice = {
    quests: [quest('Active', 'active'), quest('Ready', 'available'), quest('Half', 'available'), quest('Shut', 'locked')],
    nearUnlocks: unlocks,
  } as unknown as Advice;
  const times: AdviceTimes = {
    combat: true,
    quests: { Active: questTiming('Active', 2), Ready: questTiming('Ready', 0.5), Half: questTiming('Half', 0.1, 1), Shut: questTiming('Shut', 0.01) },
    items: {},
    unlocks: {
      [unlockKey(unlocks[0].entry)]: timing(0.2), [unlockKey(unlocks[1].entry)]: timing(0.2), [unlockKey(unlocks[2].entry)]: timing(0.3),
      [unlockKey(unlocks[3].entry)]: timing(0.4), [unlockKey(unlocks[4].entry)]: timing(0.6), [unlockKey(unlocks[5].entry)]: timing(0.05, true),
    },
    guilds: [guild('Mining', 1), guild('Fishing', 1.5), guild('Cooking', 3), guild('Smithing', 0.01, false), guild('Magic', null)],
  };

  it('takes the soonest of each kind, a few of each, soonest first', () => {
    const wins = quickestWins(advice, times, 10);
    expect(wins.map((win) => [win.kind, win.title, win.hours])).toEqual([
      ['unlock', 'Train Cooking 1 level', 0.2],
      ['unlock', 'Train Cooking 2 levels', 0.3],
      ['unlock', 'Train Cooking 3 levels', 0.4],
      ['quest', 'Do “Ready”', 0.5],
      ['guild', 'Reach Apprentice in the Mining guild', 1],
      ['guild', 'Reach Apprentice in the Fishing guild', 1.5],
      ['quest', 'Finish “Active”', 2],
    ]);
  });

  it('groups unlocks behind the same steps, and leaves out times that miss materials or parts', () => {
    const wins = quickestWins(advice, times, 10);
    expect(wins[0].gives).toEqual(['Pie', 'Cake']);
    // Smithing's level needs more materials than the bank holds; "Half" has a part that cannot be timed; "Shut" is
    // locked; the Smithing guild's timed tasks do not reach the rank.
    expect(wins.some((win) => win.title.includes('Smithing') || win.title.includes('Half') || win.title.includes('Shut'))).toBe(false);
    expect(wins.find((win) => win.kind === 'quest')?.gives).toEqual(['1,000 Gold Pieces', 'Pie ×2']);
    expect(quickestWins(advice, times)).toHaveLength(6);
  });
});
