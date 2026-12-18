import { existsSync, readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeCompressedSave } from '../save/decoder';
import type { DecodedSave } from '../schemas/save';
import { actionTotals, bonusesFor, collectBonuses, emptyTotals, reachesAction, readBonusBlock } from './bonuses';
import { parseGameData, type GameDataPackage } from './game-data';
import { itemIndex } from './item-sources';
import { ProgressContext } from './requirements';
import { actionRate, recipeScope, skillRecipes } from './skill-rates';
import { calculatorBonuses, goalSkills, setupSkills, skillGoalTime, skillSetup, slotOptions } from './skill-setup';

const M = (id: string) => `MelvorBase:${id}`;
const FM = M('Firemaking');
const level = (value: number) => ({ Type: M('Level'), Data: { Level: value, Component: { Entity: FM } } });
const stat = (name: string, value: number, local: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  Stat: { StatsType: M('FiremakingAction'), Name: name }, Value: value, LocalContext: { Component: { Entity: FM, Component: 'Action' }, ...local }, ...extra,
});
const xp = (value: number) => ({ Stat: { StatsType: M('Experience'), Name: 'PercentXPGained' }, Value: value, LocalContext: { Component: { Entity: FM, Component: 'Action' } } });
const tool = (id: string, name: string, bonuses: unknown[]) => ({
  Id: id, DisplayName: name, Capabilities: { 'MelvorBase:Toolbelt': { FitsInSlot: M('FmToolType'), Bonuses: { Component: bonuses } } },
});

const data: GameDataPackage = {
  Namespace: 'MelvorBase',
  EntityConfig: {
    [FM]: {
      Recipes: [{ Id: M('BurnOak'), Priority: 0 }, { Id: M('BurnWillow'), Priority: 1 }, { Id: M('BurnYew'), Priority: 2 }],
      ToolbeltSlots: [{ Id: M('FmTool') }, { Id: M('FmUtility') }],
      MasteryGuildTasks: [{ Priority: 1, Id: M('FT1') }, { Priority: 2, Id: M('FT2') }, { Priority: 3, Id: M('FT3') }],
      MasteryGuildRanks: [{ Priority: 0, Id: M('R0') }, { Priority: 1, Id: M('R1') }],
      MasteryGuildCategories: [{ Priority: 0, Id: M('Easy') }],
    },
  },
  Objects: {
    Item: [
      { Id: 'Oak', DisplayName: 'Oak Logs' }, { Id: 'Willow', DisplayName: 'Willow Logs' }, { Id: 'Yew', DisplayName: 'Yew Logs' },
      tool('Tinderbox', 'Tinderbox', [stat('PercentInterval', -0.2)]),
      tool('GoldTinderbox', 'Gold Tinderbox', [stat('PercentInterval', -0.5), xp(0.1)]),
      tool('WillowCharm', 'Willow Charm', [stat('DoublingChance', 0.5, { Recipe: M('BurnWillow') })]),
      tool('LuckyCharm', 'Lucky Charm', [stat('DoublingChance', 0.9, {}, { Condition: { Type: M('Night') } })]),
    ],
    FiremakingRecipe: [
      { Id: 'BurnOak', DisplayName: 'Oak', BaseExperience: 10, BaseInterval: 2000, Ingredients: { Items: [{ Item: M('Oak'), Quantity: 1 }] }, Requirements: [level(1)] },
      { Id: 'BurnWillow', DisplayName: 'Willow', BaseExperience: 30, BaseInterval: 3000, Ingredients: { Items: [{ Item: M('Willow'), Quantity: 1 }] }, Requirements: [level(20)] },
      { Id: 'BurnYew', DisplayName: 'Yew', BaseExperience: 90, BaseInterval: 4000, Ingredients: { Items: [{ Item: M('Yew'), Quantity: 1 }] }, Requirements: [level(60)] },
    ],
    ToolbeltSlotType: [{ Id: 'FmToolType', DisplayName: 'Tool', Category: M('Tool') }],
    ToolbeltSlot: [
      { Id: 'FmTool', DisplayName: 'Firemaking Tool', FitsType: M('FmToolType'), GridPosition: { X: 0, Y: 0 } },
      {
        Id: 'FmUtility', DisplayName: 'Firemaking Utility', FitsType: M('FmToolType'), GridPosition: { X: 1, Y: 0 },
        UnlockRequirements: [{ Type: M('MasteryGuildRank'), Data: { Component: { Entity: FM }, Rank: M('R1') } }],
      },
    ],
    MasteryGuildCategory: [{ Id: 'Easy', DisplayName: 'Easy', BasePoints: 2 }],
    MasteryGuildRank: [{ Id: 'R0', DisplayName: 'Initiate', PointPercentRequired: 0 }, { Id: 'R1', DisplayName: 'Apprentice', PointPercentRequired: 0.5 }],
    MasteryGuildTask: [
      { Id: 'FT1', Category: M('Easy'), Goal: { Type: M('FiremakingBurnRecipe'), Data: { Id: 'g', MaxProgress: 100, Recipe: M('BurnOak') } } },
      { Id: 'FT2', Category: M('Easy'), Goal: { Type: M('FiremakingBurnRecipe'), Data: { Id: 'g', MaxProgress: 100, Recipe: M('BurnYew') } } },
      { Id: 'FT3', Category: M('Easy'), Goal: { Type: M('FiremakingBurnRecipe'), Data: { Id: 'g', MaxProgress: 10, Recipe: M('BurnWillow') } } },
    ],
    MasteryGuildBonus: [{
      Id: 'FmRank1', DisplayName: 'Firemaking Rank 1', Requirements: [{ Type: M('MasteryGuildRank'), Data: { Component: { Entity: FM }, Rank: M('R1') } }],
      Rewards: { Bonuses: { Component: [xp(0.05)] } },
    }],
  },
};

const save = {
  version: 34, uuid: '12345678-1234-4678-9102-030405060708', name: 'T', mode: 'Normal', savedAt: '2026-01-01T00:00:00Z',
  demo: false, totalLevel: 30, gp: '0', slayerCoins: '0', activity: { kind: null, target: null },
  skills: [{ name: 'Firemaking', level: 30, xp: 14_000 }],
  bank: { stacks: 0, tabs: 0, items: { Oak: 50, Willow: 5, GoldTinderbox: 1 }, unknownTrailingBytes: 0 }, wallet: {}, shopPurchases: {}, unknownComponents: [],
  quests: {}, statistics: {}, pets: {}, huntingJournal: null,
  masteryGuilds: { [FM]: {
    [M('FT1')]: { goalComplete: false, progress: 40, triggerMet: true },
    [M('FT2')]: { goalComplete: false, progress: 0, triggerMet: true },
    [M('FT3')]: { goalComplete: false, progress: 0, triggerMet: true },
  } },
  toolbelts: { [FM]: { [M('FmTool')]: { item: M('Tinderbox'), quantity: 1 } } },
} as unknown as DecodedSave;

describe('skill bonuses and rates', () => {
  const context = new ProgressContext(save, data);
  const oak = () => skillRecipes(context, FM)[0];

  it('reads bonus blocks with their scope, and leaves out conditional bonuses', () => {
    const source = { kind: 'gear' as const, id: 'LuckyCharm', name: 'Lucky Charm' };
    const [charm] = readBonusBlock({ Component: [stat('DoublingChance', 0.5, { Recipe: M('BurnWillow') })] }, source, context);
    expect(charm).toMatchObject({ stat: 'FiremakingAction.DoublingChance', value: 0.5, entity: FM, scope: { Recipe: 'BurnWillow' }, conditional: false });
    const [lucky] = readBonusBlock({ Component: [stat('DoublingChance', 0.9, {}, { Condition: { Type: M('Night') } })] }, source, context);
    expect(lucky.conditional).toBe(true);

    const recipes = skillRecipes(context, FM);
    expect(recipes.map((recipe) => recipe.id)).toEqual(['BurnOak', 'BurnWillow', 'BurnYew']);
    expect(reachesAction(charm, recipeScope(recipes[1]))).toBe(true);
    expect(reachesAction(charm, recipeScope(recipes[0]))).toBe(false);
    expect(reachesAction(lucky, recipeScope(recipes[0]))).toBe(false);
  });

  it('collects equipped gear and met guild ranks, and adds up what reaches an action', () => {
    const bonuses = collectBonuses(context);
    expect(bonuses.map((bonus) => `${bonus.source.kind}:${bonus.source.id}`)).toEqual(['gear:Tinderbox']);
    const totals = actionTotals(bonuses, recipeScope(oak()));
    expect(totals).toMatchObject({ intervalPercent: -0.2, xpPercent: 0 });
  });

  it('turns bonuses into time and XP per action', () => {
    const base = actionRate(oak(), emptyTotals())!;
    expect(base).toMatchObject({ seconds: 2, xp: 10, products: 1 });
    const boosted = actionRate(oak(), { ...emptyTotals(), intervalPercent: -0.5, xpPercent: 0.1, doubling: 0.5 })!;
    expect(boosted.seconds).toBeCloseTo(1);
    expect(boosted.xp).toBeCloseTo(11);
    expect(boosted.products).toBeCloseTo(1.5);
  });

  it('builds the toolbelt, ranks gear for each slot and plans the next guild rank', () => {
    expect(setupSkills(context)).toEqual([FM]);
    const setup = skillSetup(context, FM);
    // Willow pays the most XP of the recipes that are open and stocked; Yew is locked.
    expect(setup.reference?.recipe.id).toBe('BurnWillow');
    expect(setup.slots.map((slot) => [slot.id, slot.current?.name ?? null, slot.locked?.status ?? null]))
      .toEqual([['FmTool', 'Tinderbox', null], ['FmUtility', null, 'unmet']]);

    const options = slotOptions(context, setup, setup.slots[0], itemIndex(data));
    expect(options[0]).toMatchObject({ item: 'Tinderbox', equipped: true, xpGain: 0 });
    const gold = options.find((option) => option.item === 'GoldTinderbox')!;
    // Twice the speed of the 20% tinderbox, from 0.8 to 0.5 of the base interval, and 10% more XP.
    expect(gold.xpGain).toBeCloseTo((1.1 / 0.5) / (1 / 0.8) - 1, 4);
    expect(gold.owned).toBe(1);
    const willowCharm = options.find((option) => option.item === 'WillowCharm')!;
    // Half again as many logs' worth, at the untouched 3 s instead of 2.4 s.
    expect(willowCharm.outputGain).toBeCloseTo(1.5 * 2.4 / 3 - 1, 4);
    const lucky = options.find((option) => option.item === 'LuckyCharm')!;
    expect(lucky.xpGain).toBeLessThan(0);
    expect(lucky.uncounted).toHaveLength(1);

    const guild = setup.guild!;
    expect(guild.next?.name).toBe('Apprentice');
    expect(guild.pointsNeeded).toBe(3);
    expect(guild.rewards).toContain('Opens the Firemaking Utility slot');
    expect(guild.tasks.map((task) => [task.id, task.blocked !== null])).toEqual([['FT3', false], ['FT1', false], ['FT2', true]]);
    // Ten willow burns at 2.4 s, then sixty oak burns at 1.6 s.
    expect(guild.quickest).toMatchObject({ points: 4, tasks: 2 });
    expect(guild.quickest!.hours * 3600).toBeCloseTo(10 * 2.4 + 60 * 1.6, 4);
  });

  it('times a skill goal outside the guild, such as a quest step', () => {
    expect(goalSkills('FiremakingBurnRecipe')).toEqual([FM]);
    expect(goalSkills('ArtisanCreateRecipe')).toContain(M('Fletching'));
    expect(goalSkills('CombatKillEnemy')).toEqual([]);
    const recipes = skillRecipes(context, FM);
    const bonuses = bonusesFor(collectBonuses(context), FM);
    // Ten willow burns at 2.4 s with the tinderbox.
    const willow = skillGoalTime(context, recipes, bonuses, 'FiremakingBurnRecipe', { Recipe: M('BurnWillow') }, 10)!;
    expect(willow).toMatchObject({ blocked: null, recipe: 'Willow', method: null });
    expect(willow.seconds).toBeCloseTo(24, 4);
    // Yew needs Firemaking 60, so its time comes with what blocks it.
    expect(skillGoalTime(context, recipes, bonuses, 'FiremakingBurnRecipe', { Recipe: M('BurnYew') }, 1)?.blocked).toBe('Yew needs level 60');
    expect(skillGoalTime(context, recipes, bonuses, 'MiningMineRock', { Recipe: M('Copper') }, 1)).toBeNull();
  });

  it('hands the calculator its bonuses for one action', () => {
    const bonuses = calculatorBonuses(context, collectBonuses(context), 'Firemaking', 'burn_oak');
    expect(bonuses).toMatchObject({ xpPercent: 0, doublingPercent: 0 });
    expect(bonuses!.intervalFactor).toBeCloseTo(0.8);
    expect(calculatorBonuses(context, [], 'Firemaking', 'NoSuchRecipe')).toBeNull();
    expect(calculatorBonuses(context, [], 'Agility', 'BurnOak')).toBeNull();
  });
});

// Real saves and game data are personal or the developer's, and are never committed. See decoder.test.ts.
const savePaths = (process.env.MELVOR_PLANNER_TEST_SAVES ?? '').split(':').filter((path) => path && existsSync(path));
const dataPath = process.env.MELVOR_PLANNER_TEST_GAME_DATA;
describe.runIf(savePaths.length > 0 && dataPath && existsSync(dataPath))('skill setup on real saves', () => {
  it.each(savePaths)('reads every toolbelt and plans each skill for %s', async (path) => {
    const real = await decodeCompressedSave(new Uint8Array(readFileSync(path)), async (bytes) =>
      new Uint8Array(zlib.brotliDecompressSync(bytes, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })));
    const realData = parseGameData(new Uint8Array(readFileSync(dataPath!)));
    const context = new ProgressContext(real, realData);
    const bonuses = collectBonuses(context);
    const index = itemIndex(realData);
    const skills = setupSkills(context);
    expect(skills).toContain(M('Woodcutting'));
    if (!real.toolbelts) return;

    for (const entity of skills) {
      const setup = skillSetup(context, entity, null, bonuses);
      for (const [slot, { item }] of Object.entries(real.toolbelts[entity] ?? {})) {
        const shown = setup.slots.find((entry) => `MelvorBase:${entry.id}` === slot || entry.id === slot);
        expect(shown?.current?.item, `${entity} ${slot}`).toBe(item.replace('MelvorBase:', ''));
        const options = slotOptions(context, setup, shown!, index);
        expect(options.find((option) => option.equipped)?.item).toBe(item.replace('MelvorBase:', ''));
      }
      if (setup.reference) {
        expect(setup.reference.xpPerHour).toBeGreaterThan(0);
        expect(Number.isFinite(setup.reference.rate!.seconds)).toBe(true);
      }
      for (const task of setup.guild?.tasks ?? []) {
        if (task.seconds !== null) expect(task.seconds).toBeGreaterThanOrEqual(0);
      }
    }
    console.info(`${bonuses.length} bonuses across ${skills.length} skills with a toolbelt`);
  });
});
