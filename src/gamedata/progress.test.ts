import { existsSync, readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeCompressedSave } from '../save/decoder';
import type { DecodedSave } from '../schemas/save';
import { buildAdvice } from './advisor';
import { parseGameData, type GameDataPackage } from './game-data';
import { analyzeJournal, applyDeltas, huntingCatalog, huntingDelta, huntingLifetime, huntingSnapshot, type HuntingDelta, type HuntingSnapshot } from './hunting';
import { itemIndex, rankedSources } from './item-sources';
import { listQuests } from './quests';
import { guildSkills } from './mastery-guild';
import { checkRequirement, ProgressContext } from './requirements';

const M = (id: string) => `MelvorBase:${id}`;
const questComplete = (id: string) => ({ Type: M('QuestComplete'), Data: { Quest: M(id), IsOr: false } });
const goal = (type: string, id: string, max: number, data: Record<string, unknown>) => ({ Type: M(type), Data: { Id: id, MaxProgress: max, ...data } });

const data: GameDataPackage = {
  Namespace: 'MelvorBase',
  EntityConfig: {
    'MelvorBase:Quests': { Quests: [{ Id: M('Q1') }, { Id: M('Q2') }, { Id: M('Q3') }] },
    'MelvorBase:Thieving': {
      MasteryGuildTasks: [{ Priority: 1, Id: M('T1') }, { Priority: 2, Id: M('T2') }, { Priority: 3, Id: M('T3') }, { Priority: 4, Id: M('T4') }],
      MasteryGuildRanks: [{ Priority: 0, Id: M('R0') }, { Priority: 1, Id: M('R1') }, { Priority: 2, Id: M('R2') }],
      MasteryGuildCategories: [{ Priority: 0, Id: M('Easy') }, { Priority: 1, Id: M('Hard') }],
    },
  },
  Objects: {
    Item: [
      { Id: 'Ore', DisplayName: 'Ore' }, { Id: 'Bar', DisplayName: 'Bar' }, { Id: 'Gem', DisplayName: 'Gem' },
      { Id: 'Feather', DisplayName: 'Feather' }, { Id: 'GoldenEgg', DisplayName: { Singular: 'Golden Egg', Plural: 'Golden Eggs' } },
      { Id: 'GriffinBow', DisplayName: 'Griffin Bow' }, { Id: 'WindRipperBow', DisplayName: 'Wind Ripper Bow' },
    ],
    ItemUpgrade: [{ Id: 'WindRipperBow', UpgradedItem: M('WindRipperBow'), RootItems: [M('GriffinBow')], QuantityPerUpgrade: 1, Requirements: [] }],
    Enemy: [{
      Id: 'Golbin', DisplayName: 'Golbin',
      Drops: { FixedItems: [{ Item: M('Ore'), MinQuantity: 1, MaxQuantity: 1 }], ItemTables: [{ Chance: 0.5, Table: [{ Item: M('Gem'), Weight: 1 }, { Item: M('Bar'), Weight: 3 }] }] },
    }],
    CombatArea: [
      { Id: 'Field', DisplayName: 'Field', Enemies: [M('Golbin')] },
      { Id: 'Cave', DisplayName: 'Cave', Enemies: [M('Golbin')], Requirements: [{ Type: M('QuestStepActive'), Data: { Quest: M('Q3'), Step: 0, Task: 0, GoalIdIncomplete: null } }] },
    ],
    ArtisanRecipe: [{ Id: 'BarRecipe', DisplayName: 'Bar', Product: { Item: M('Bar'), Quantity: 1 }, Costs: { Items: [{ Item: M('Ore'), Quantity: 2 }] }, Requirements: [questComplete('Q3')] }],
    QuestCategory: [{ Id: 'Act1', DisplayName: 'Act 1' }],
    Quest: [
      {
        Id: 'Q1', DisplayName: 'First', Category: M('Act1'),
        Steps: [{ Id: '0', Description: 'Begin', TasksInOrder: [{ Id: '0', Goals: [goal('CombatKillEnemy', '0', 3, { Enemy: M('Golbin') })] }] }],
        Rewards: { Items: [{ Item: M('Gem'), Quantity: 2 }], Currency: [{ Currency: M('GP'), Quantity: 100 }] },
      },
      {
        Id: 'Q2', DisplayName: 'Second', Category: M('Act1'), Requirements: [questComplete('Q1')],
        Steps: [
          { Id: '0', Description: 'Fight', TasksInOrder: [{ Id: '0', Goals: [goal('CombatKillEnemy', '0', 6, { Enemy: M('Golbin') })] }] },
          { Id: '1', Description: 'Hand in', TasksInOrder: [{ Id: '0', Goals: [], Costs: { Items: [{ Item: M('Bar'), Quantity: 10 }] } }] },
        ],
      },
      { Id: 'Q3', DisplayName: 'Third', Category: M('Act1'), Requirements: [questComplete('Q2')], Steps: [{ Id: '0', Description: 'Later', TasksInOrder: [] }] },
    ],
    MasteryGuildCategory: [{ Id: 'Easy', DisplayName: 'Easy', BasePoints: 2 }, { Id: 'Hard', DisplayName: 'Hard', BasePoints: 8 }],
    MasteryGuildRank: [
      { Id: 'R0', DisplayName: 'Initiate', PointPercentRequired: 0 },
      { Id: 'R1', DisplayName: 'Apprentice', PointPercentRequired: 0.2 },
      { Id: 'R2', DisplayName: 'Skilled', PointPercentRequired: 0.5 },
    ],
    MasteryGuildTask: [
      { Id: 'T1', Category: M('Easy'), Goal: goal('ActionGainItem', 'g', 5, { Item: M('Gem') }) },
      { Id: 'T2', Category: M('Easy'), ConditionGoal: { Type: M('Level'), Data: { Level: 10 } } },
      { Id: 'T3', Category: M('Hard'), Goal: goal('ActionGainItem', 'g', 50, { Item: M('Ore') }) },
      { Id: 'T4', Category: M('Hard'), Goal: goal('ActionGainItem', 'g', 10, { Item: M('Bar') }) },
    ],
    HuntingLocation: [{ Id: 'Bushlands', DisplayName: 'Bushlands' }],
    HuntingAnimal: [
      {
        Id: 'Chicken', DisplayName: 'Chicken', Location: M('Bushlands'), Products: [{ Item: M('Feather'), Quantity: 5 }],
        BaseRareSpeciesChance: 0.04, RareSpecies: [{ Species: M('GoldenChicken'), Weight: 1 }, { Species: M('RedChicken'), Weight: 3 }],
      },
      { Id: 'Cow', DisplayName: 'Cow', Location: M('Bushlands'), Products: [{ Item: M('Ore'), Quantity: 1 }], RareSpecies: [] },
      { Id: 'Hidden', DisplayName: 'Hidden', LogToJournal: false },
    ],
    HuntingAnimalSpecies: [
      { Id: 'GoldenChicken', DisplayName: 'Golden Chicken', ExtraProducts: [{ Item: M('GoldenEgg'), Chance: 0.2, IsCollectable: true }] },
      { Id: 'RedChicken', DisplayName: 'Red Chicken', ExtraProducts: [] },
    ],
  },
};

const baseSave = {
  version: 34, uuid: '12345678-1234-4678-9102-030405060708', name: 'T', mode: 'Normal', savedAt: '2026-01-01T00:00:00Z',
  demo: false, totalLevel: 10, gp: '0', slayerCoins: '0', activity: { kind: null, target: null },
  skills: [{ name: 'Thieving', level: 12, xp: 1_500 }],
  bank: { stacks: 0, tabs: 0, items: { Bar: 4 }, unknownTrailingBytes: 0 }, wallet: {}, shopPurchases: {}, unknownComponents: [],
  quests: {
    [M('Q1')]: { state: 3, steps: {} },
    [M('Q2')]: { state: 1, steps: {
      '0': { state: 1, tasks: { '0': { state: 1, goals: { '0': { progress: 2, complete: false } } } } },
      '1': { state: 0, tasks: {} },
    } },
  },
  statistics: {
    [M('TotalPlaytime')]: 50,
    [M('EnemyKilled')]: { [M('Golbin')]: 7 },
    [M('BankItemFound')]: { [M('Ore')]: 10, [M('Bar')]: 4 },
  },
  masteryGuilds: {
    [M('Thieving')]: {
      [M('T1')]: { goalComplete: true, progress: 5, triggerMet: true },
      [M('T4')]: { goalComplete: false, progress: 4, triggerMet: true },
    },
  },
  pets: { [M('Woody')]: true },
  equipment: { Weapon: { item: M('Bar'), quantity: 1 } },
  huntingJournal: null,
} as unknown as DecodedSave;

describe('requirements read from the save', () => {
  const context = new ProgressContext(baseSave, data);
  const check = (type: string, values: Record<string, unknown>) => checkRequirement({ Type: M(type), Data: values }, context);

  it('reads quest completion and quest-only steps', () => {
    expect(check('QuestComplete', { Quest: M('Q1') }).status).toBe('met');
    expect(check('QuestComplete', { Quest: M('Q2') }).status).toBe('unmet');
    expect(check('QuestStepActive', { Quest: M('Q2'), Step: 0, Task: 0, GoalIdIncomplete: 0 }).status).toBe('met');
    expect(check('QuestStepActive', { Quest: M('Q2'), Step: 1, Task: 0, GoalIdIncomplete: null })).toMatchObject({ status: 'unmet', note: 'step not reached yet' });
    expect(check('QuestStepActive', { Quest: M('Q1'), Step: 0, Task: 0, GoalIdIncomplete: null }).note).toMatch(/quest-only/);
  });

  it('compares lifetime statistics, pets and equipment', () => {
    expect(check('ValueStatistic', { Statistic: M('TotalPlaytime'), Value: 100 })).toMatchObject({ status: 'unmet', have: 50, need: 100 });
    expect(check('EnemyStatistic', { Statistic: M('EnemyKilled'), Value: 5, Enemy: M('Golbin') }).status).toBe('met');
    expect(check('PetUnlocked', { Pet: M('Woody') }).status).toBe('met');
    expect(check('EquipmentItemEquipped', { Item: M('Bar') }).status).toBe('met');
    expect(check('EquipmentItemEquipped', { Item: M('Gem') }).status).toBe('unmet');
  });

  it('says unknown, never met, when the save lacks the section', () => {
    const bare = new ProgressContext({ ...baseSave, quests: null, statistics: null, pets: null } as DecodedSave, data);
    expect(checkRequirement(questComplete('Q1'), bare).status).toBe('unknown');
    expect(checkRequirement({ Type: M('PetUnlocked'), Data: { Pet: M('Woody') } }, bare).status).toBe('unknown');
    // A found-item statistic falls back to the bank when there are no statistics.
    expect(checkRequirement({ Type: M('ItemStatistic'), Data: { Statistic: M('BankItemFound'), Value: 1, Item: M('Bar') } }, bare).status).toBe('met');
  });
});

describe('Mastery Guild', () => {
  const context = new ProgressContext(baseSave, data);

  it('adds up points from goals and conditions, and ranks by share of the total', () => {
    const guild = context.guild('Thieving')!;
    expect(guild.total).toBe(20);
    expect(guild.earned).toBe(4); // T1 done, T2 met by level 12 ≥ 10
    expect(guild.uncertain).toBe(8); // T3 has no saved record
    expect(guild.ranks.map((rank) => rank.threshold)).toEqual([0, 4, 10]);
    expect(guild.ranks[guild.rankIndex].name).toBe('Apprentice');
    expect(guild.tasks.find((task) => task.id === 'T4')).toMatchObject({ status: 'unmet', progress: 4, max: 10 });
  });

  it('keeps a rank that unsettled tasks could reach as unknown', () => {
    const result = checkRequirement({ Type: M('MasteryGuildRank'), Data: { Component: { Entity: M('Thieving') }, Rank: M('R2') } }, context);
    expect(result).toMatchObject({ status: 'unknown', have: 4, need: 10 });
    expect(checkRequirement({ Type: M('MasteryGuildRank'), Data: { Component: { Entity: M('Thieving') }, Rank: M('R1') } }, context).status).toBe('met');
  });
});

describe('quests', () => {
  const context = new ProgressContext(baseSave, data);
  const quests = listQuests(data, context);

  it('follows the save: done, in progress with goal progress, and locked', () => {
    expect(quests.map((quest) => [quest.id, quest.status])).toEqual([['Q1', 'complete'], ['Q2', 'active'], ['Q3', 'locked']]);
    const active = quests[1];
    expect(active.currentStep?.number).toBe(1);
    expect(active.steps[0].tasks[0].goals[0]).toMatchObject({ label: 'Defeat Golbin ×6', progress: 2, max: 6, complete: false });
    expect(active.steps[1].tasks[0].costs[0]).toMatchObject({ name: 'Bar', quantity: 10, banked: 4 });
    expect(quests[0].rewards.items[0]).toMatchObject({ name: 'Gem', quantity: 2 });
  });

  it('lists what a quest unlocks, and what is open only during a step', () => {
    expect(quests[2].unlocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'ArtisanRecipe', id: 'BarRecipe', when: 'complete' }),
      expect.objectContaining({ type: 'CombatArea', id: 'Cave', when: 'during', step: 1 }),
    ]));
  });
});

describe('item sources and advice', () => {
  const context = new ProgressContext(baseSave, data);

  it('finds drops with their odds, and says which sources are open', () => {
    const sources = rankedSources(itemIndex(data), 'Bar', context);
    const drop = sources.find((source) => source.kind === 'combat')!;
    expect(drop.name).toBe('Golbin');
    expect(drop.chance).toBeCloseTo(0.375); // table chance 0.5 × weight 3 of 4
    expect(drop.access.status).toBe('met'); // the open Field area, not the quest-only Cave
    expect(sources.find((source) => source.kind === 'make')!.access.status).toBe('unmet');
    expect(sources[0].kind).toBe('combat'); // open sources first
  });

  it('names an upgrade by the item it upgrades', () => {
    const [upgrade] = rankedSources(itemIndex(data), 'WindRipperBow', context);
    expect(upgrade).toMatchObject({ kind: 'upgrade', name: 'Griffin Bow' });
  });

  it('points the current quest at where to fight and what is still short', () => {
    const advice = buildAdvice(data, context);
    expect(advice.focus).toHaveLength(1);
    expect(advice.focus[0].goals[0].places).toEqual(['Field']);
  });
});

describe('Hunting', () => {
  const catalog = huntingCatalog(data);
  const snapshot = (savedAt: string, minutes: number, trapped: Record<string, number>, species: Record<string, number>, items: Record<string, number>): HuntingSnapshot => ({
    savedAt, huntingMs: minutes * 60_000, trapped, escaped: {}, species, items,
  });

  it('works out base odds for rare species and skips animals left out of the journal', () => {
    expect(catalog.animals.map((animal) => animal.id)).toEqual(['Chicken', 'Cow']);
    expect(catalog.species.get('GoldenChicken')?.baseChance).toBeCloseTo(0.01);
    expect(catalog.collectable.get('GoldenEgg')?.id).toBe('GoldenChicken');
  });

  it('reads lifetime totals per animal from the statistics', () => {
    const save = { ...baseSave, statistics: {
      [M('HuntingAnimalTrapped')]: { [M('Chicken')]: 300 },
      [M('HuntingAnimalSpeciesTrapped')]: { [M('GoldenChicken')]: 2 },
      [M('HuntingItemGained')]: { [M('GoldenEgg')]: 1 },
    } } as unknown as DecodedSave;
    const chicken = huntingLifetime(save, catalog)[0];
    expect(chicken).toMatchObject({ trapped: 300, discovered: true });
    expect(chicken.speciesFound[0]).toMatchObject({ caught: 2, trapsPerCatch: 150 });
    expect(chicken.speciesFound[0].collectablesFound[0]).toMatchObject({ name: 'Golden Egg', found: 1 });
    expect(huntingSnapshot({ ...baseSave, statistics: null } as DecodedSave)).toBeNull();
  });

  it('keeps only increases between saves, and spots a save that cannot follow', () => {
    const a = snapshot('2026-01-01T00:00:00Z', 10, { Chicken: 5 }, {}, { Feather: 25 });
    const b = snapshot('2026-01-01T00:00:15Z', 10.25, { Chicken: 6 }, {}, { Feather: 30 });
    expect(huntingDelta(a, b)).toMatchObject({ huntingMs: 15_000, trapped: { Chicken: 1 }, items: { Feather: 5 } });
    expect(huntingDelta(a, { ...a, savedAt: '2026-01-01T00:00:30Z' })).toBeNull();
    expect(huntingDelta(b, { ...a, savedAt: '2026-01-01T00:00:30Z' })).toBe('unrelated');
  });

  it('logs rare finds with the traps and time they took, and only credits items when one animal was hunted', () => {
    const start = snapshot('2026-01-01T00:00:00Z', 0, { Chicken: 0 }, {}, { Feather: 1 });
    const deltas: HuntingDelta[] = [
      { at: '2026-01-01T00:01:00Z', previousAt: '2026-01-01T00:00:00Z', huntingMs: 60_000, trapped: { Chicken: 40 }, species: {}, items: { Feather: 200 } },
      { at: '2026-01-01T00:01:15Z', previousAt: '2026-01-01T00:01:00Z', huntingMs: 15_000, trapped: { Chicken: 10 }, species: { GoldenChicken: 1 }, items: { Feather: 50, GoldenEgg: 1 } },
      { at: '2026-01-01T02:00:00Z', previousAt: '2026-01-01T00:01:15Z', huntingMs: 60_000, trapped: { Chicken: 30, Cow: 10 }, species: { GoldenChicken: 1 }, items: { Ore: 10 } },
    ];
    const journal = analyzeJournal(start, deltas, catalog);
    const rares = journal.finds.filter((find) => find.kind === 'rare').reverse();
    expect(rares[0]).toMatchObject({ name: 'Golden Chicken', animalName: 'Chicken', trapsSince: 50, since: 'journal start', approximate: false });
    expect(rares[0].huntingMsSince).toBeCloseTo(75_000);
    expect(rares[1]).toMatchObject({ trapsSince: 30, since: 'previous', approximate: true });
    expect(rares[1].huntingMsSince).toBeCloseTo(45_000); // 30 of the interval's 40 traps were chickens
    expect(journal.finds.find((find) => find.kind === 'collectable')).toMatchObject({ name: 'Golden Egg', animal: 'Chicken' });
    // Ore first turned up while two animals were hunted: logged, but not pinned on either.
    expect(journal.finds.find((find) => find.kind === 'first-item')).toMatchObject({ name: 'Ore', animal: null, animalName: 'several animals' });
    const chicken = journal.animals.find((animal) => animal.id === 'Chicken')!;
    expect(chicken.items).toEqual({ Feather: 250, GoldenEgg: 1 });
    expect(chicken).toMatchObject({ traps: 80, rares: 2, collectables: 1 });
    expect(journal.huntingMs).toBe(135_000);
  });

  it('folds old changes into the starting snapshot', () => {
    const start = snapshot('2026-01-01T00:00:00Z', 1, { Chicken: 1 }, {}, {});
    const folded = applyDeltas(start, [{ at: '2026-01-01T00:00:15Z', previousAt: start.savedAt, huntingMs: 15_000, trapped: { Chicken: 2, Cow: 1 }, species: {}, items: { Feather: 10 } }]);
    expect(folded).toMatchObject({ savedAt: '2026-01-01T00:00:15Z', huntingMs: 75_000, trapped: { Chicken: 3, Cow: 1 }, items: { Feather: 10 } });
  });
});

// Real saves and game data are personal or the developer's, and are never committed. See decoder.test.ts.
const savePaths = (process.env.MELVOR_PLANNER_TEST_SAVES ?? '').split(':').filter((path) => path && existsSync(path));
const dataPath = process.env.MELVOR_PLANNER_TEST_GAME_DATA;
describe.runIf(savePaths.length > 0 && dataPath && existsSync(dataPath))('real saves against installed game data', () => {
  it.each(savePaths)('builds quests, guilds, advice and Hunting totals for %s', async (path) => {
    const save = await decodeCompressedSave(new Uint8Array(readFileSync(path)), async (bytes) =>
      new Uint8Array(zlib.brotliDecompressSync(bytes, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })));
    const realData = parseGameData(new Uint8Array(readFileSync(dataPath!)));
    const context = new ProgressContext(save, realData);

    const quests = listQuests(realData, context);
    expect(quests.length).toBeGreaterThan(0);
    if (save.quests) {
      expect(quests.every((quest) => quest.status !== 'unknown')).toBe(true);
      expect(quests.filter((quest) => quest.status === 'active').length).toBeLessThanOrEqual(1);
      // A quest is never done before the quests it needs.
      for (const quest of quests.filter((entry) => entry.status === 'complete')) expect(quest.requirements.status).not.toBe('unmet');
    }
    for (const entity of guildSkills(context)) {
      const guild = context.guild(entity);
      if (!guild) continue;
      expect(guild.earned + guild.uncertain).toBeLessThanOrEqual(guild.total);
      expect(guild.ranks[0].threshold).toBe(0);
    }
    const advice = buildAdvice(realData, context);
    expect(advice.nearUnlocks.every((entry) => entry.blockers.length > 0)).toBe(true);

    const lifetime = huntingLifetime(save, huntingCatalog(realData));
    if (save.huntingJournal?.uniqueRareSpecies != null && save.statistics) {
      const caught = lifetime.reduce((sum, animal) => sum + animal.speciesFound.filter((species) => species.caught > 0).length, 0);
      expect(caught).toBe(save.huntingJournal.uniqueRareSpecies);
    }
    console.info(`${quests.filter((quest) => quest.status === 'complete').length}/${quests.length} quests done; ${advice.nearUnlocks.length} near unlocks; ${advice.guilds.length} guild ranks within reach`);
  });
});
