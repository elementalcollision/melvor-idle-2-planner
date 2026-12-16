import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ArtisanAction } from '../data/artisan';
import type { FiremakingAction } from '../data/firemaking';
import { buildGameDatabase } from '../data/game-database';
import { resourceRecipesForCharacter } from '../data/resource-recipes';
import { skillCalculators } from '../data/skill-calculators';
import { overlayCalculators, summarizeOverlay } from './calculator-overlay';
import { parseGameData, type GameDataPackage } from './game-data';

const level = (skill: string, value: number) => ({
  Type: 'MelvorBase:Level',
  Data: { Component: { Entity: `MelvorBase:${skill}`, Component: 'Experience' }, Level: value, IsOr: false },
});

const smithing = skillCalculators.Smithing.actions;
const copperBar = smithing.find((action) => action.id === 'CopperBar')!;
const stoneSword = smithing.find((action) => action.id === 'StoneSword')!;

const data: GameDataPackage = {
  Namespace: 'MelvorBase',
  Objects: {
    Item: [{ Id: 'CopperOre', DisplayName: { Singular: 'Copper Ore' } }, { Id: 'CopperBar', DisplayName: { Singular: 'Copper Bar' } },
      { Id: 'Stone', DisplayName: { Singular: 'Stone' } }, { Id: 'StoneSword', DisplayName: { Singular: 'Stone Sword' } },
      { Id: 'StoneAnvil', DisplayName: { Singular: 'Stone Anvil' } }, { Id: 'Ash', DisplayName: { Singular: 'Ash' } }],
    RecipeCategory: [{ Id: 'StoneGear', DisplayName: 'Stone Gear' }],
    ArtisanRecipe: [
      // Unchanged.
      { Id: 'StoneSword', DisplayName: 'Stone Sword', BaseExperience: stoneSword.baseXp, BaseInterval: 2000, Steps: 2,
        Ingredients: { Items: [{ Item: 'MelvorBase:Stone', Quantity: 2 }] }, Products: [{ Item: 'MelvorBase:StoneSword', Quantity: 1, Chance: 1 }],
        Requirements: [level('Smithing', 1)] },
      // A game update raised the XP and changed the ore cost.
      { Id: 'CopperBar', DisplayName: 'Copper Bar', BaseExperience: 99, BaseInterval: 2000, Steps: 1,
        Ingredients: { Items: [{ Item: 'MelvorBase:CopperOre', Quantity: 2 }] }, Products: [{ Item: 'MelvorBase:CopperBar', Quantity: 1, Chance: 2 }],
        Requirements: [level('Smithing', 5)] },
      // New recipe with a non-level requirement.
      { Id: 'StoneAnvil', DisplayName: 'Stone Anvil', Category: 'MelvorBase:StoneGear', BaseExperience: 40, BaseInterval: 3000, Steps: 3,
        Ingredients: { Items: [{ Item: 'MelvorBase:Stone', Quantity: 20 }] }, Products: [{ Item: 'MelvorBase:StoneAnvil', Quantity: 1, Chance: 1 }],
        Requirements: [level('Smithing', 7), { Type: 'MelvorBase:QuestComplete', Data: { Quest: 'MelvorBase:MQ1', IsOr: false } }] },
    ],
    FiremakingRecipe: [
      { Id: 'NormalLog', BaseExperience: 6, BaseInterval: 4000, Requirements: [level('Firemaking', 1)] },
      { Id: 'StrangeLog', DisplayName: 'Strange Log', BaseExperience: 50, BaseInterval: 5000, Requirements: [level('Firemaking', 40)],
        Ingredients: { Items: [{ Item: 'MelvorBase:StrangeLog', Quantity: 1 }] }, Products: [{ Item: 'MelvorBase:Ash', Quantity: 3, Chance: 0.5 }],
        CurrencyReward: { Currency: 'MelvorBase:PrayerPoints', Quantity: 12 } },
    ],
  },
};

describe('calculator overlay', () => {
  const { calculators, reports } = overlayCalculators(data);
  const smith = calculators.Smithing.actions as ArtisanAction[];

  it('keeps unchanged actions identical and updates changed ones', () => {
    expect(smith.find((action) => action.id === 'StoneSword')).toBe(stoneSword);
    const bar = smith.find((action) => action.id === 'CopperBar')!;
    expect(bar.baseXp).toBe(99);
    expect(bar.inputs).toEqual([{ itemId: 'CopperOre', itemName: 'Copper Ore', quantity: 2 }]);
    expect(bar.outputs).toEqual(copperBar.outputs);
    expect(bar.gameDataStatus).toBe('updated');
    expect(bar.gameDataNotes).toContain(`XP ${copperBar.baseXp} → 99`);
    expect(bar.recipeGroup).toBe((copperBar as ArtisanAction).recipeGroup);
  });

  it('adds new recipes from the game data and flags the ones it no longer lists', () => {
    const anvil = smith.find((action) => action.id === 'StoneAnvil')!;
    expect(anvil).toMatchObject({ gameDataStatus: 'added', recipeGroup: 'Stone Gear', requiredLevel: 7, steps: 3, intervalSeconds: 9 });
    expect(anvil.prerequisiteNote).toMatch(/Unlocks/);
    expect(smith.filter((action) => action.gameDataStatus === 'missing').length).toBe(smithing.length - 2);

    const strange = (calculators.Firemaking.actions as FiremakingAction[]).find((action) => action.id === 'StrangeLog')!;
    expect(strange).toMatchObject({ intervalSeconds: 5, prayerPoints: 12, drops: [{ itemId: 'Ash', quantity: 3, chance: 0.5 }] });
    expect(summarizeOverlay(reports).added).toBe(2);
  });

  it('feeds the resource planner and game database', () => {
    expect(resourceRecipesForCharacter(null, false, calculators).find(({ id }) => id === 'smithing-copper-bar')).toMatchObject({
      baseXp: 99, inputs: [{ itemId: 'CopperOre', quantity: 2 }],
    });
    expect(resourceRecipesForCharacter(null, false).find(({ id }) => id === 'smithing-copper-bar')?.baseXp).toBe(copperBar.baseXp);
    const database = buildGameDatabase(calculators);
    expect(database.actions.find(({ key }) => key === 'Smithing:StoneAnvil')).toMatchObject({ gameDataStatus: 'added', group: 'Stone Gear' });
    expect(database.items.find(({ id }) => id === 'StoneAnvil')?.sources.map(({ key }) => key)).toEqual(['Smithing:StoneAnvil']);
  });

  it('leaves skills untouched when the game data lacks their type', () => {
    expect(calculators.Woodcutting).toBe(skillCalculators.Woodcutting);
    expect(skillCalculators.Smithing.actions.find((action) => action.id === 'CopperBar')!.baseXp).toBe(copperBar.baseXp);
  });
});

const dataPath = process.env.MELVOR_PLANNER_TEST_GAME_DATA;
describe.runIf(dataPath && existsSync(dataPath))('installed game data', () => {
  it('reports how the current game differs from the bundled data', () => {
    const { reports } = overlayCalculators(parseGameData(new Uint8Array(readFileSync(dataPath!))));
    for (const { skill, updated, added, notAdded, missing } of reports) {
      console.info(`${skill.padEnd(13)} updated ${updated.length} added ${added.length} notAdded ${notAdded.length} missing ${missing.length}`
        + ` ${updated.slice(0, 3).map(({ name, notes }) => `${name}: ${notes.join('; ')}`).join(' | ')} ${added.join(', ')} ${notAdded.join(', ')} ${missing.join(', ')}`);
    }
    expect(summarizeOverlay(reports).updated).toBeLessThan(50);
  });
});
