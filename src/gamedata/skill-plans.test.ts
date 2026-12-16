import { describe, expect, it } from 'vitest';
import type { DecodedSave } from '../schemas/save';
import { collectBonuses } from './bonuses';
import type { GameDataPackage } from './game-data';
import type { RankedSource } from './item-sources';
import { ProgressContext } from './requirements';
import { guildOutlook, levelRoute, openAtLevel, upgradeCost } from './skill-plans';
import { recipeAccess, skillRecipes } from './skill-rates';

// Three Firemaking recipes: A from level 1, B (the best XP) from level 3 and
// C from level 5, each burning its own logs, plus a Smithing recipe and a shop
// purchase that make the same tool.

const M = (id: string) => `MelvorBase:${id}`;
const level = (skill: string, value: number) => ({ Type: M('Level'), Data: { Level: value, Component: { Entity: M(skill) } } });
const burn = (id: string, at: number, xp: number, ms: number, log: string, quantity = 1) => ({
  Id: id, DisplayName: id, BaseExperience: xp, BaseInterval: ms, Ingredients: { Items: [{ Item: M(log), Quantity: quantity }] }, Requirements: [level('Firemaking', at)],
});

const data: GameDataPackage = {
  Namespace: 'MelvorBase',
  EntityConfig: {
    [M('Firemaking')]: {
      Recipes: [{ Id: M('BurnA'), Priority: 0 }, { Id: M('BurnB'), Priority: 1 }, { Id: M('BurnC'), Priority: 2 }],
      MasteryGuildTasks: [{ Priority: 1, Id: M('FT1') }],
      MasteryGuildRanks: [{ Priority: 0, Id: M('FR0') }, { Priority: 1, Id: M('FR1') }],
      MasteryGuildCategories: [{ Priority: 0, Id: M('Easy') }],
    },
    [M('Smithing')]: {
      Recipes: [{ Id: M('MakeTinderbox'), Priority: 0 }],
      MasteryGuildTasks: [{ Priority: 1, Id: M('ST1') }],
      MasteryGuildRanks: [{ Priority: 0, Id: M('SR0') }, { Priority: 1, Id: M('SR1') }],
      MasteryGuildCategories: [{ Priority: 0, Id: M('Easy') }],
    },
  },
  Objects: {
    Item: [{ Id: 'LogA', DisplayName: 'Log A' }, { Id: 'LogB', DisplayName: 'Log B' }, { Id: 'LogC', DisplayName: 'Log C' }, { Id: 'Bar', DisplayName: 'Bar' }, { Id: 'Tinderbox', DisplayName: 'Tinderbox' }],
    FiremakingRecipe: [burn('BurnA', 1, 10, 1000, 'LogA'), burn('BurnB', 3, 30, 1000, 'LogB'), burn('BurnC', 5, 40, 2000, 'LogC', 2)],
    ArtisanRecipe: [{
      Id: 'MakeTinderbox', DisplayName: 'Tinderbox', BaseExperience: 5, BaseInterval: 2000, Steps: 1,
      Products: [{ Item: M('Tinderbox'), Quantity: 1, Chance: 1 }], Ingredients: { Items: [{ Item: M('Bar'), Quantity: 2 }] }, Requirements: [level('Smithing', 1)],
    }],
    ShopPurchase: [{
      Id: 'BuyTinderbox', DisplayName: 'Tinderbox', Provides: { Items: [{ Item: M('Tinderbox'), Quantity: 1 }] },
      Costs: { Currencies: [{ Currency: M('GoldPieces'), Quantity: 500 }], Items: [{ Item: M('Bar'), Quantity: 1 }] },
    }],
    MasteryGuildCategory: [{ Id: 'Easy', DisplayName: 'Easy', BasePoints: 2 }],
    MasteryGuildRank: [
      { Id: 'FR0', DisplayName: 'Initiate', PointPercentRequired: 0 }, { Id: 'FR1', DisplayName: 'Apprentice', PointPercentRequired: 0.5 },
      { Id: 'SR0', DisplayName: 'Smith Initiate', PointPercentRequired: 0 }, { Id: 'SR1', DisplayName: 'Smith Apprentice', PointPercentRequired: 0.5 },
    ],
    MasteryGuildTask: [
      { Id: 'FT1', Category: M('Easy'), Goal: { Type: M('FiremakingBurnRecipe'), Data: { MaxProgress: 100, Recipe: M('BurnA') } } },
      { Id: 'ST1', Category: M('Easy'), Goal: { Type: M('SomethingNotModelled'), Data: { MaxProgress: 5 } } },
    ],
  },
};

const saveAt = (xp: number, bank: Record<string, number>) => ({
  version: 34, uuid: '12345678-1234-4678-9102-030405060708', name: 'T', mode: 'Normal', savedAt: '2026-01-01T00:00:00Z',
  demo: false, totalLevel: 2, gp: '300', slayerCoins: '0', activity: { kind: null, target: null },
  skills: [{ name: 'Firemaking', xp }, { name: 'Smithing', level: 1, xp: 0 }],
  bank: { stacks: 0, tabs: 0, items: bank, unknownTrailingBytes: 0 }, wallet: {}, shopPurchases: {}, unknownComponents: [],
  quests: {}, statistics: {}, pets: {}, huntingJournal: null,
  masteryGuilds: {
    [M('Firemaking')]: { [M('FT1')]: { goalComplete: false, progress: 0, triggerMet: true } },
    [M('Smithing')]: { [M('ST1')]: { goalComplete: false, progress: 0, triggerMet: true } },
  },
} as unknown as DecodedSave);

describe('skill plans', () => {
  it('opens a recipe once its own skill level is reached', () => {
    const context = new ProgressContext(saveAt(0, {}), data);
    const burnC = skillRecipes(context, M('Firemaking')).find((recipe) => recipe.id === 'BurnC')!;
    const access = recipeAccess(context, burnC);
    expect(openAtLevel(access, M('Firemaking'), 4)).toBe(false);
    expect(openAtLevel(access, M('Firemaking'), 5)).toBe(true);
    expect(openAtLevel(access, M('Smithing'), 99)).toBe(false);
  });

  it('switches to a better recipe at the level it opens', () => {
    const context = new ProgressContext(saveAt(0, {}), data);
    const route = levelRoute(context, M('Firemaking'), 6, collectBonuses(context))!;
    // A (36,000 XP/h) to level 3, then B (108,000 XP/h); C opens at 5 but is slower than B.
    expect(route.steps.map((step) => [step.recipe.id, step.from, step.to])).toEqual([['BurnA', 1, 3], ['BurnB', 3, 6]]);
    expect(route.steps[0].actions).toBeCloseTo(17.4, 6);
    expect(route.steps[1].actions).toBeCloseTo((512 - 174) / 30, 6);
    expect(route.seconds).toBeCloseTo(17.4 + (512 - 174) / 30, 6);
    expect(route.xp).toBe(512);
    expect(route.materials.find((need) => need.item === 'LogA')).toMatchObject({ need: 17.4, have: 0 });
    expect(route.stuck).toBeNull();
  });

  it('uses up the bank and moves to the next recipe, or stops when nothing is left', () => {
    // From level 3 with 5 Log B and 10 Log A: B covers level 3 and part of 4, A finishes level 4.
    const context = new ProgressContext(saveAt(174, { LogA: 10, LogB: 5 }), data);
    const route = levelRoute(context, M('Firemaking'), 5, collectBonuses(context), { fromBank: true })!;
    expect(route.steps.map((step) => [step.recipe.id, step.from, step.to])).toEqual([['BurnB', 3, 4], ['BurnA', 4, 5]]);
    expect(route.steps[0].xp).toBeCloseTo(150, 6);
    expect(route.steps[1].xp).toBeCloseTo(64, 6);
    expect(route.stuck).toBeNull();

    // Ten Log A last 100 XP from level 1: the route stops at level 2.
    const short = new ProgressContext(saveAt(0, { LogA: 10 }), data);
    const stopped = levelRoute(short, M('Firemaking'), 5, collectBonuses(short), { fromBank: true })!;
    expect(stopped.stuck).toBe(2);
    expect(stopped.xp).toBeCloseTo(100, 6);
  });

  it('prices an upgrade from its recipe or the shop', () => {
    const context = new ProgressContext(saveAt(0, { Bar: 1 }), data);
    const all = collectBonuses(context);
    const source = (kind: 'make' | 'shop', type: string, id: string, skill: string | null): RankedSource => ({
      kind, type, id, name: 'Tinderbox', skill, quantity: '1', chance: null, requirements: [], access: { status: 'met', groups: [] },
    });
    expect(upgradeCost(context, source('make', 'ArtisanRecipe', 'MakeTinderbox', 'Smithing'), all)).toEqual({
      kind: 'make', skill: 'Smithing', seconds: 2, yield: 1, costs: [{ item: 'Bar', name: 'Bar', need: 2, have: 1 }],
    });
    expect(upgradeCost(context, source('shop', 'ShopPurchase', 'BuyTinderbox', null), all)).toEqual({
      kind: 'shop', costs: [{ item: 'GoldPieces', name: 'Gold Pieces', need: 500, have: 300 }, { item: 'Bar', name: 'Bar', need: 1, have: 1 }],
    });
    expect(upgradeCost(context, null, all)).toBeNull();
  });

  it('ranks guilds by how soon their next rank comes', () => {
    const context = new ProgressContext(saveAt(0, {}), data);
    const outlook = guildOutlook(context, collectBonuses(context));
    expect(outlook.map((entry) => entry.skill)).toEqual(['Firemaking', 'Smithing']);
    // One 2-point task; the next rank needs half the points. Burning 100 Log A takes 100 seconds.
    expect(outlook[0]).toMatchObject({ next: 'Apprentice', pointsNeeded: 1, covers: true, tasks: 1 });
    expect(outlook[0].hours).toBeCloseTo(100 / 3600, 9);
    expect(outlook[1]).toMatchObject({ next: 'Smith Apprentice', hours: null, covers: false });
  });
});
