import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseGameData } from '../gamedata/game-data.ts';
import { combatData, type CombatData, type EquipItem } from './data.ts';
import { familyLadder, familyOf, findFamilies, itemFamilies } from './families.ts';

const item = (id: string, name: string, slot: string, levels: Record<string, number>, weapon: string | null = null) =>
  ({ id, name, slot, requirements: { levels, other: [], raw: [] }, weapon: weapon ? { type: weapon, elements: [], requiredAmmo: null } : null }) as unknown as EquipItem;

const data = (items: EquipItem[]) => ({ equipment: new Map(items.map((entry) => [entry.id, entry])) }) as unknown as CombatData;

describe('item families', () => {
  const game = data([
    item('NormalBow', 'Normal Bow', 'Weapon', { Ranged: 1 }, 'Bow'),
    item('OakBow', 'Oak Bow', 'Weapon', { Ranged: 10 }, 'Bow'),
    item('HarpyBow', 'Harpy Bow', 'Weapon', { Ranged: 55, Slayer: 45 }, 'Bow'),
    item('MagicBow', 'Magic Bow', 'Weapon', { Ranged: 50 }, 'Bow'),
    item('IronCrossbow', 'Iron Crossbow', 'Weapon', { Ranged: 20 }, 'Crossbow'),
    item('SteelCrossbow', 'Steel Crossbow', 'Weapon', { Ranged: 30 }, 'Crossbow'),
    item('MithrilCrossbow', 'Mithril Crossbow', 'Weapon', { Ranged: 40 }, 'Crossbow'),
    item('IronXbow2H', 'Iron 2H Crossbow', 'Weapon', { Ranged: 20, Strength: 10 }, 'Crossbow2H'),
    item('SteelXbow2H', 'Steel 2H Crossbow', 'Weapon', { Ranged: 30, Strength: 20 }, 'Crossbow2H'),
    item('MithrilXbow2H', 'Mithril 2H Crossbow', 'Weapon', { Ranged: 40, Strength: 30 }, 'Crossbow2H'),
    item('IronBody', 'Iron Platebody', 'Torso', { Defence: 20 }),
    item('MithrilBody', 'Mithril Platebody', 'Torso', { Defence: 40 }),
    item('MithrilBodyU', 'Mithril Platebody (u)', 'Torso', { Defence: 40 }),
    item('StoneArrows', 'Stone Arrows', 'Ammo', { Ranged: 1 }),
    item('IronArrows', 'Iron Arrows', 'Ammo', { Ranged: 20 }),
    item('BoneArrow', 'Bone Arrow', 'Ammo', { Ranged: 45, Slayer: 35 }),
    item('Lone', 'Lone Hat', 'Helmet', { Magic: 1 }),
  ]);
  const families = itemFamilies(game);

  it('groups weapons by type and other gear by slot and kind, with variants beside their base', () => {
    const bows = families.find((family) => family.label === 'Bows')!;
    expect(bows.skill).toBe('Ranged');
    expect(bows.members.map((member) => member.item)).toEqual(['NormalBow', 'OakBow', 'MagicBow', 'HarpyBow']);
    expect(bows.members.at(-1)!.needs).toEqual([{ skill: 'Ranged', level: 55 }, { skill: 'Slayer', level: 45 }]);
    expect(families.map((family) => family.label)).toEqual(expect.arrayContaining(['2H crossbows', 'Crossbows', 'Platebodies', 'Arrows']));
    const bodies = familyOf(families, 'MithrilBodyU')!;
    expect(bodies.label).toBe('Platebodies');
    expect(bodies.members.find((member) => member.item === 'MithrilBodyU')!.variant).toBe('(u)');
    expect(familyOf(families, 'BoneArrow')!.label).toBe('Arrows');
    // A family of one is no ladder.
    expect(familyOf(families, 'Lone')).toBeUndefined();
  });

  it('finds families by the start of their words', () => {
    expect(findFamilies(families, 'bow').map((family) => family.label)).toEqual(['Bows']);
    expect(findFamilies(families, '2h cross').map((family) => family.label)).toEqual(['2H crossbows']);
    expect(findFamilies(families, 'plate').map((family) => family.label)).toEqual(['Platebodies']);
    expect(findFamilies(families, ' ')).toEqual([]);
  });

  it('lays a family out by level, with the next step above yours', () => {
    const bows = families.find((family) => family.label === 'Bows')!;
    const ladder = familyLadder(bows, { Ranged: 47 });
    expect(ladder.current).toBe(47);
    expect(ladder.next).toBe(50);
    expect(ladder.tiers.map((tier) => tier.level)).toEqual([1, 10, 50, 55]);
    expect(familyLadder(bows, { Ranged: 99 }).next).toBeNull();
    expect(familyLadder(bows, {}).current).toBe(1);
  });
});

const dataPath = process.env.MELVOR_PLANNER_TEST_GAME_DATA;
describe.runIf(dataPath && existsSync(dataPath))('item families in the real game data', () => {
  it('lays out every family by level, with bows from the Normal Bow up', () => {
    const families = itemFamilies(combatData(parseGameData(new Uint8Array(readFileSync(dataPath!)))));
    const bows = findFamilies(families, 'bow');
    expect(bows.map((family) => family.label)).toEqual(['Bows']);
    expect(bows[0].skill).toBe('Ranged');
    expect(bows[0].members[0]).toMatchObject({ name: 'Normal Bow', level: 1 });
    expect(bows[0].members.length).toBeGreaterThan(10);
    for (const family of families) {
      expect(family.members.length).toBeGreaterThanOrEqual(3);
      const levels = family.members.map((member) => member.level);
      expect(levels).toEqual([...levels].sort((a, b) => a - b));
      // Each item is in one family only.
      for (const member of family.members) expect(familyOf(families, member.item)).toBe(family);
    }
    const ladder = familyLadder(bows[0], { Ranged: 47 });
    expect(ladder.next).toBe(50);
  });
});
