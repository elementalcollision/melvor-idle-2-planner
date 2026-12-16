import { existsSync, readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { DecodedSave } from '../schemas/save';
import { decodeCompressedSave } from '../save/decoder';
import { parseGameData, type GameDataPackage } from './game-data';
import { listUnlocks, skillUnlocks, unlockSkills } from './progression';
import { evaluateRequirements, ProgressContext } from './requirements';

const level = (skill: string, value: number, isOr = false) => ({
  Type: 'MelvorBase:Level',
  Data: { Component: { Entity: `MelvorBase:${skill}`, Component: 'Experience' }, Level: value, IsOr: isOr },
});
const shop = (id: string, isOr = false) => ({ Type: 'MelvorBase:ShopPurchase', Data: { ShopPurchase: `MelvorBase:${id}`, Amount: 1, IsOr: isOr } });
const quest = (id: string) => ({ Type: 'MelvorBase:QuestComplete', Data: { Quest: `MelvorBase:${id}`, IsOr: false } });

const save = {
  version: 34, uuid: '12345678-1234-4678-9102-030405060708', name: 'T', mode: 'Normal', savedAt: '2025-01-01T00:00:00Z',
  demo: false, totalLevel: 10, gp: '0', slayerCoins: '0', activity: { kind: null, target: null },
  skills: [{ name: 'Woodcutting', level: null, xp: 0 }, { name: 'Smithing', level: 30, xp: 13_400 }],
  bank: { stacks: 0, tabs: 0, items: {}, unknownTrailingBytes: 0 }, wallet: {},
  shopPurchases: { 'MelvorBase:IronAxe': 1 }, unknownComponents: [],
} as unknown as DecodedSave;

const data: GameDataPackage = {
  Namespace: 'MelvorBase',
  Objects: {
    ShopPurchase: [{ Id: 'IronAxe', DisplayName: 'Iron Axe' }, { Id: 'SteelAxe', DisplayName: 'Steel Axe' }],
    Quest: [{ Id: 'MQ1', DisplayName: 'The First Step' }],
    WoodcuttingRecipe: [
      { Id: 'Oak', DisplayName: 'Oak', Requirements: [level('Woodcutting', 1)] },
      { Id: 'Willow', DisplayName: 'Willow', Requirements: [level('Woodcutting', 1), shop('SteelAxe')] },
      { Id: 'Maple', DisplayName: 'Maple', Requirements: [level('Woodcutting', 10)] },
    ],
    ArtisanRecipe: [{ Id: 'IronSword', DisplayName: 'Iron Sword', Requirements: [level('Smithing', 25), quest('MQ1')] }],
  },
};

describe('requirement evaluation', () => {
  const context = new ProgressContext(save, data);

  it('treats IsOr entries as alternatives to the previous requirement', () => {
    expect(evaluateRequirements([shop('SteelAxe'), shop('IronAxe', true)], context).status).toBe('met');
    expect(evaluateRequirements([shop('SteelAxe'), level('Smithing', 31, true)], context).status).toBe('unmet');
    expect(evaluateRequirements([level('Smithing', 30), shop('SteelAxe')], context).status).toBe('unmet');
  });

  it('reports requirements the save cannot answer as unknown, never as met', () => {
    const result = evaluateRequirements([level('Smithing', 25), quest('MQ1')], context);
    expect(result.status).toBe('unknown');
    expect(result.groups[1].options[0]).toMatchObject({ label: 'Complete the quest “The First Step”', status: 'unknown' });
    // An unmet requirement still decides the answer even when another is unknown.
    expect(evaluateRequirements([level('Smithing', 50), quest('MQ1')], context).status).toBe('unmet');
  });

  it('splits a skill into unlocked, blocked by something other than level, and upcoming', () => {
    const entries = listUnlocks(data, context);
    expect(unlockSkills(entries)).toEqual(['Smithing', 'Woodcutting']);
    const woodcutting = skillUnlocks(entries, 'Woodcutting', context);
    expect(woodcutting.unlocked.map((entry) => entry.id)).toEqual(['Oak']);
    expect(woodcutting.blocked.map((entry) => [entry.id, entry.otherGroups[0].options[0].label])).toEqual([['Willow', 'Buy “Steel Axe” from the shop']]);
    expect(woodcutting.upcoming.map((entry) => [entry.id, entry.level])).toEqual([['Maple', 10]]);
    expect(skillUnlocks(entries, 'Smithing', context).blocked.map((entry) => entry.result.status)).toEqual(['unknown']);
  });
});

const savePath = process.env.MELVOR_PLANNER_TEST_SAVES?.split(':').find((path) => existsSync(path));
const dataPath = process.env.MELVOR_PLANNER_TEST_GAME_DATA;
describe.runIf(savePath && dataPath && existsSync(dataPath))('real save against installed game data', () => {
  it('evaluates every skill action', async () => {
    const realSave = await decodeCompressedSave(new Uint8Array(readFileSync(savePath!)), async (bytes) =>
      new Uint8Array(zlib.brotliDecompressSync(bytes, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })));
    const realData = parseGameData(new Uint8Array(readFileSync(dataPath!)));
    const context = new ProgressContext(realSave, realData);
    const entries = listUnlocks(realData, context);
    expect(entries.length).toBeGreaterThan(500);
    const rows = unlockSkills(entries).map((skill) => {
      const summary = skillUnlocks(entries, skill, context);
      return `${skill.padEnd(14)} lv ${String(summary.level).padStart(3)}  unlocked ${String(summary.unlocked.length).padStart(3)}  blocked ${String(summary.blocked.length).padStart(3)}  upcoming ${String(summary.upcoming.length).padStart(3)}  ${summary.blocked.slice(0, 2).map((entry) => `${entry.name}: ${entry.otherGroups.filter((group) => group.status !== 'met').map((group) => group.options.map((option) => option.label).join(' or ')).join('; ')}`).join(' | ')}`;
    });
    console.info(rows.join('\n'));
  });
});
