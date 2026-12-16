import { describe, expect, it } from 'vitest';
import type { DecodedSave } from '../schemas/save';
import { actionTotals, affectsAction, collectBonuses, journalLevel, journalXpAtLevel } from './bonuses';
import type { GameDataPackage } from './game-data';
import { ProgressContext } from './requirements';
import { actionRate, recipeScope, skillRecipes } from './skill-rates';
import { skillSetup } from './skill-setup';

// Small made-up game data for the skills whose actions are not a plain recipe:
// Hunting animals, Astrology constellations, Agility paths, Farming crops,
// Ranching animals and Thieving targets with distractions and heist bonuses.

const M = (id: string) => `MelvorBase:${id}`;
const level = (skill: string, value: number) => ({ Type: M('Level'), Data: { Level: value, Component: { Entity: M(skill) } } });
const bonus = (type: string, skill: string, name: string, value: number, local: Record<string, unknown> = {}) => ({
  Stat: { StatsType: M(type), Name: name }, Value: value, LocalContext: { Component: { Entity: M(skill), Component: 'Action' }, ...local },
});
const hunting = (name: string, value: number, local: Record<string, unknown> = {}) => bonus('HuntingAction', 'Hunting', name, value, local);

const data: GameDataPackage = {
  Namespace: 'MelvorBase',
  EntityConfig: {
    [M('Hunting')]: { Animals: [{ Id: M('Toad'), Priority: 0 }, { Id: M('Boar'), Priority: 1 }] },
    [M('Astrology')]: { Constellations: [{ Id: M('Deedree'), Priority: 0 }] },
    [M('Agility')]: { Courses: [{ Id: M('Climb1'), Priority: 0 }] },
    [M('Farming')]: { Recipes: [{ Id: M('Apple'), Priority: 0 }] },
    [M('Ranching')]: { Animals: [{ Id: M('Cow'), Priority: 0 }] },
    [M('Thieving')]: {
      Recipes: [{ Id: M('Citizen'), Priority: 0 }, { Id: M('BigHeist'), Priority: 1 }],
      MasteryGuildTasks: [{ Priority: 1, Id: M('TT1') }, { Priority: 2, Id: M('TT2') }],
      MasteryGuildRanks: [{ Priority: 0, Id: M('R0') }, { Priority: 1, Id: M('R1') }],
      MasteryGuildCategories: [{ Priority: 0, Id: M('Easy') }],
    },
  },
  Objects: {
    Item: [
      { Id: 'Frog', DisplayName: 'Frog' },
      { Id: 'Snare', DisplayName: 'Snare', Capabilities: { 'MelvorBase:HuntingTrap': {
        TrapType: M('Pitfall'),
        TrapBonuses: [hunting('FlatTrappingSuccessChance', 0.1)],
        FailBonuses: [hunting('FlatTrappingSuccessChance', 0.2)],
      } } },
      { Id: 'Cage', DisplayName: 'Cage', Capabilities: { 'MelvorBase:HuntingTrap': { TrapType: M('Cage'), TrapBonuses: [hunting('FlatTrappingSuccessChance', 0.4)] } } },
    ],
    HuntingLocation: [{ Id: 'Swamp', DisplayName: 'Swamp', BaseSurveyInterval: 10_000 }],
    HuntingAnimal: [
      {
        Id: 'Toad', DisplayName: 'Toad', Location: M('Swamp'), Tool: M('Stick'), TrapType: M('Pitfall'), BaseExperience: 100,
        BaseMinTrackingSteps: 2, BaseMaxTrackingSteps: 4, BaseMinTrackInterval: 4000, BaseMaxTrackInterval: 6000,
        BaseMinTrapInterval: 8000, BaseMaxTrapInterval: 12_000, BaseTrapSuccessChance: 0.4,
        Products: [{ Item: M('Frog'), Quantity: 2, Chance: 1 }], Requirements: [level('Hunting', 1)],
      },
      {
        Id: 'Boar', DisplayName: 'Boar', Location: M('Swamp'), Tool: M('Stick'), TrapType: M('Cage'), BaseExperience: 300,
        BaseMinTrackingSteps: 1, BaseMaxTrackingSteps: 1, BaseMinTrackInterval: 5000, BaseMaxTrackInterval: 5000,
        BaseMinTrapInterval: 10_000, BaseMaxTrapInterval: 10_000, BaseTrapSuccessChance: 0.5, Requirements: [level('Hunting', 40)],
      },
    ],
    HuntingJournalBonus: [
      { Id: 'Level2', UnlockLevel: 2, JournalModifierTemplate: [hunting('FlatTrappingSuccessChance', 0.01, { Animal: null })] },
      { Id: 'Level3', UnlockLevel: 3, JournalModifierTemplate: [hunting('DoublingChance', 0.2, { Animal: null })] },
    ],
    AstrologyConstellation: [{
      Id: 'Deedree', DisplayName: 'Deedree', BaseExperience: 20, BaseInterval: 3000, BaseKnowledge: 5, Requirements: [level('Astrology', 1)],
    }],
    AgilityCourse: [{ Id: 'Climb1', DisplayName: 'Climb 1', Location: M('Cliffs'), Paths: [M('Climb1Simple')], Requirements: [level('Agility', 10)] }],
    AgilityCoursePath: [{
      Id: 'Climb1Simple', DisplayName: 'Simple Path', Obstacles: [M('Wall'), M('Ledge')], BaseExperience: 50,
      RandomObstacleProducts: [{ Item: M('AgilityMark'), Quantity: 4, Chance: 0.5 }],
    }],
    AgilityObstacle: [
      { Id: 'Wall', Technique: M('Climbing'), Difficulty: 10, BaseInterval: 5000, Damage: 0, IsTrap: false },
      { Id: 'Ledge', Technique: M('Climbing'), Difficulty: 30, BaseInterval: 3000, Damage: 0, IsTrap: false },
    ],
    FarmingRecipe: [{
      Id: 'Apple', DisplayName: 'Apple Tree', Category: M('Trees'), BaseExperience: 200, BaseInterval: 7_200_000,
      Regrows: 2, RegrowInterval: 3_600_000, Product: { Item: M('Apple'), Quantity: 6 }, Requirements: [level('Farming', 1)],
    }],
    RanchingAnimal: [{ Id: 'Cow', DisplayName: { Singular: 'Cow', Plural: 'Cows' }, BaseExperience: 40, ProductInterval: 3_600_000, Requirements: [level('Ranching', 1)] }],
    ThievingLocation: [{ Id: 'Lowtown', DisplayName: 'Lowtown', AvailableDistractions: [M('Smoke'), M('Locked')] }],
    ThievingDistraction: [
      {
        Id: 'Smoke', DisplayName: 'Smoke Bomb', Requirements: [{ Type: M('ShopPurchase'), Data: { ShopPurchase: M('SmokeBomb'), Amount: 1 } }],
        Bonuses: [bonus('ThievingAction', 'Thieving', 'PercentInterval', -0.5, { Category: 'Placeholder:Placeholder' })],
      },
      {
        Id: 'Locked', DisplayName: 'Not Bought', Requirements: [{ Type: M('ShopPurchase'), Data: { ShopPurchase: M('NotBought'), Amount: 1 } }],
        Bonuses: [bonus('ThievingAction', 'Thieving', 'PercentInterval', -0.25, { Category: 'Placeholder:Placeholder' })],
      },
    ],
    ThievingHeistBonus: [{
      Id: 'Crew', DisplayName: 'Crew', Requirements: [level('Thieving', 1)],
      Bonuses: [bonus('ThievingAction', 'Thieving', 'FlatStages', -2, { Recipe: 'Placeholder:Placeholder' })],
    }],
    ThievingRecipe: [
      {
        Id: 'Citizen', DisplayName: 'Citizen', Category: M('Lowtown'), RecipeType: M('NPC'), BaseExperience: 10, BaseInterval: 3000,
        Stages: 1, Perception: 100, Requirements: [level('Thieving', 1)],
      },
      {
        Id: 'BigHeist', DisplayName: 'Big Heist', Category: M('Lowtown'), RecipeType: M('Heist'), BaseExperience: 500, BaseInterval: 4000,
        Stages: 5, Perception: 0, HeistBonuses: [M('Crew')], Requirements: [level('Thieving', 1)],
      },
    ],
    MasteryGuildCategory: [{ Id: 'Easy', DisplayName: 'Easy', BasePoints: 2 }],
    MasteryGuildRank: [{ Id: 'R0', DisplayName: 'Initiate', PointPercentRequired: 0 }, { Id: 'R1', DisplayName: 'Apprentice', PointPercentRequired: 0.5 }],
    MasteryGuildTask: [
      { Id: 'TT1', Category: M('Easy'), Goal: { Type: M('ThievingPickpocketTargetType'), Data: { MaxProgress: 20, Location: M('Lowtown'), TargetType: M('Heist') } } },
      { Id: 'TT2', Category: M('Easy'), ConditionGoal: { Type: M('Level'), Data: { Level: 3, Component: { Entity: M('Thieving'), Component: 'Experience' } } } },
    ],
  },
};

const save = {
  version: 34, uuid: '12345678-1234-4678-9102-030405060708', name: 'T', mode: 'Normal', savedAt: '2026-01-01T00:00:00Z',
  demo: false, totalLevel: 10, gp: '0', slayerCoins: '0', activity: { kind: null, target: null },
  skills: [
    { name: 'Hunting', level: 10, xp: 1200 }, { name: 'Astrology', level: 1, xp: 0 }, { name: 'Agility', level: 20, xp: 5000 },
    { name: 'Farming', level: 1, xp: 0 }, { name: 'Ranching', level: 1, xp: 0 }, { name: 'Thieving', level: 1, xp: 0 },
  ],
  bank: { stacks: 0, tabs: 0, items: { Snare: 1 }, unknownTrailingBytes: 0 }, wallet: {}, shopPurchases: { SmokeBomb: 1 }, unknownComponents: [],
  quests: {}, statistics: {}, pets: {},
  huntingJournal: { animals: { [M('Toad')]: { discovered: true, xp: journalXpAtLevel(3) } } },
  agilityTechniqueXp: { Climbing: 0 },
  masteryGuilds: { [M('Thieving')]: { [M('TT1')]: { goalComplete: false, progress: 0, triggerMet: true }, [M('TT2')]: { goalComplete: false, progress: 0, triggerMet: true } } },
} as unknown as DecodedSave;

describe('rate models beyond plain recipes', () => {
  const context = new ProgressContext(save, data);
  const all = collectBonuses(context);
  const rate = (skill: string, id: string) => {
    const recipe = skillRecipes(context, M(skill)).find((entry) => entry.id === id)!;
    return { recipe, rate: actionRate(recipe, actionTotals(all, recipeScope(recipe)))! };
  };

  it('follows the Hunting journal XP curve', () => {
    expect(journalXpAtLevel(1)).toBe(0);
    expect(journalXpAtLevel(2)).toBeGreaterThan(0);
    for (let at = 2; at < 25; at++) expect(journalXpAtLevel(at + 1)).toBeGreaterThan(journalXpAtLevel(at));
    expect(journalLevel(0)).toBe(1);
    expect(journalLevel(journalXpAtLevel(5))).toBe(5);
    expect(journalLevel(journalXpAtLevel(5) - 1)).toBe(4);
    expect(journalLevel(Number.MAX_SAFE_INTEGER)).toBe(25);
  });

  it('times a hunt with the best trap in the bank and counts the animal\'s own journal bonuses', () => {
    const { recipe, rate: toad } = rate('Hunting', 'Toad');
    expect(recipe.extra).toMatchObject({ surveyMs: 10_000, trap: { name: 'Snare', success: 0.1, perFailure: 0.2 }, journalLevel: 3 });
    // Journal levels 2 and 3 reach the Toad only.
    const journal = all.filter((entry) => entry.source.kind === 'journal');
    expect(journal.map((entry) => entry.scope.Animal)).toEqual(['Toad', 'Toad']);
    const boar = skillRecipes(context, M('Hunting')).find((entry) => entry.id === 'Boar')!;
    expect(journal.some((entry) => affectsAction(entry, recipeScope(boar)))).toBe(false);

    // First attempt 0.4 + 0.1 trap + 0.01 journal, then +0.2 per failure until it is certain.
    const first = 0.51;
    const attempts = 1 + (1 - first) + (1 - first) * (1 - (first + 0.2)) + (1 - first) * (1 - (first + 0.2)) * (1 - (first + 0.4));
    const survey = 1.75 * 10_000;
    const tracking = (3 + (attempts - 1) * 2) * 5000;
    expect(toad.seconds).toBeCloseTo((survey + tracking + attempts * 10_000) / 1000, 6);
    // Journal level 3: 0.9 + 3/100 of base XP and products, and the level 3 doubling.
    expect(toad.xp).toBeCloseTo(100 * 0.93, 6);
    expect(toad.products).toBeCloseTo(2 * 0.93 * 1.2, 6);
  });

  it('gives Astrology knowledge, Farming per plot and Ranching per animal', () => {
    const astrology = rate('Astrology', 'Deedree').rate;
    expect(astrology).toMatchObject({ seconds: 3, xp: 20, products: 5, output: 'knowledge' });

    const farming = rate('Farming', 'Apple').rate;
    expect(farming.per).toBe('plot');
    expect(farming.seconds).toBeCloseTo((7200 + 2 * 3600) / 3, 6);
    expect(farming.products).toBe(6);

    const ranching = rate('Ranching', 'Cow');
    expect(ranching.recipe.name).toBe('Cow');
    expect(ranching.rate).toMatchObject({ seconds: 3600, xp: 40, per: 'animal' });
  });

  it('runs an Agility path against technique levels, with technique bonuses kept apart', () => {
    const { recipe, rate: path } = rate('Agility', 'Climb1Simple');
    expect(recipe).toMatchObject({ name: 'Climb 1', level: 10 });
    expect(recipe.extra?.obstacles).toEqual([['Climbing', 10, 5000, 0], ['Climbing', 30, 3000, 0]]);
    // Climbing level 1: success is 0.95^((difficulty + 1 - 1) / 2) per obstacle; a failure restarts the path.
    const wall = 0.95 ** 5, ledge = 0.95 ** 15;
    const perStart = 5 + wall * 3;
    expect(path.seconds).toBeCloseTo(perStart / (wall * ledge), 6);
    expect(path.products).toBe(2);

    const scope = recipeScope(recipe);
    const totals = actionTotals([{
      stat: 'Agility.FlatObstacleDifficulty', value: -10, entity: M('Agility'), scope: { Technique: 'Climbing' }, conditional: false, text: '', source: { kind: 'gear', id: 'Gloves', name: 'Gloves' },
    }], scope);
    expect(totals.other).toEqual({ 'FlatObstacleDifficulty@Climbing': -10 });
    const easier = actionRate(recipe, totals)!;
    expect(easier.seconds).toBeCloseTo((5 + 3) / (0.95 ** 10), 6);
  });

  it('places distractions on their area and heist bonuses on their heist, and counts heist stages', () => {
    const thieving = all.filter((entry) => entry.source.kind === 'thieving');
    expect(thieving.map((entry) => [entry.source.id, entry.scope])).toEqual([
      ['Smoke', { Category: 'Lowtown' }],
      ['Crew', { Recipe: 'BigHeist' }],
    ]);
    // Citizen: stealth 1 against perception 100 → 101/200; the bought distraction halves the interval.
    const citizen = rate('Thieving', 'Citizen').rate;
    const chance = 101 / 200;
    expect(citizen.seconds).toBeCloseTo((1.5 + (1 - chance) * 2) / chance, 6);
    // The heist's 5 stages less the crew's 2, at half the interval, always succeeding.
    expect(rate('Thieving', 'BigHeist').rate.seconds).toBeCloseTo(3 * 2, 6);
  });

  it('estimates pickpocket and level tasks in the Mastery Guild', () => {
    const setup = skillSetup(context, M('Thieving'), null, all);
    const task = (id: string) => setup.guild!.tasks.find((entry) => entry.id === id)!;
    const heists = task('TT1'), levelTask = task('TT2');
    expect(heists).toMatchObject({ id: 'TT1', max: 20, note: null });
    expect(heists.seconds).toBeCloseTo(20 * 6, 6);
    // Level 3 needs 174 XP; the best open XP rate is the heist, 500 XP per 6 seconds.
    expect(levelTask).toMatchObject({ id: 'TT2', progress: 0, max: 174 });
    expect(levelTask.seconds).toBeCloseTo(174 / 500 * 6, 6);
    expect(levelTask.note).toContain('Big Heist');
  });
});
