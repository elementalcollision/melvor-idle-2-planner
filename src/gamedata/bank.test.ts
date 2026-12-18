import { existsSync, readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeCompressedSave } from '../save/decoder';
import type { DecodedSave } from '../schemas/save';
import { BASE_BANK_SLOTS, bankReport, bankSlotsFrom } from './bank';
import { parseGameData, type GameDataPackage } from './game-data';
import { ProgressContext } from './requirements';

const M = (id: string) => `MelvorBase:${id}`;
const level = (skill: string, value: number) => ({ Type: M('Level'), Data: { Component: { Entity: M(skill), Component: 'Experience' }, Level: value, IsOr: false } });
const slots = (value: number) => ({ Bonuses: { Global: [], Component: [
  { Stat: { StatsType: M('BankInventory'), Name: 'FlatMaxStacks' }, Value: value, LocalContext: { Component: { Entity: M('Bank'), Component: 'Inventory' } } },
] } });
const gp = (value: number) => ({ Items: [], Currencies: [{ Currency: M('GoldPieces'), Quantity: value }] });
const sells = (value: number) => ({ Currency: M('GoldPieces'), Quantity: value });

const data: GameDataPackage = {
  Namespace: 'MelvorBase',
  EntityConfig: { 'MelvorBase:Quests': { Quests: [{ Id: M('Done') }, { Id: M('Open') }] } },
  Objects: {
    Item: [
      { Id: 'Log', DisplayName: 'Log', SellsFor: sells(5), Capabilities: {}, BankTags: [
        { BankTag: M('Woodcutting'), IsProduct: true, IsIngredient: false }, { BankTag: M('Firemaking'), IsProduct: false, IsIngredient: true },
      ] },
      { Id: 'Ash', DisplayName: 'Ash', SellsFor: sells(2), Capabilities: {}, BankTags: [{ BankTag: M('Firemaking'), IsProduct: true, IsIngredient: false }] },
      { Id: 'Seed', DisplayName: 'Seed', SellsFor: sells(9), Capabilities: {} },
      { Id: 'Sword', DisplayName: 'Sword', SellsFor: sells(100), Capabilities: { [M('Equipment')]: { Requirements: [level('Attack', 10)] } } },
      { Id: 'GasMask', DisplayName: 'Gas Mask', SellsFor: sells(1), Capabilities: { [M('Equipment')]: { Requirements: [] } } },
      { Id: 'Axe', DisplayName: 'Axe', SellsFor: sells(50), Capabilities: { [M('Toolbelt')]: {} } },
      { Id: 'Chest', DisplayName: 'Chest', SellsFor: sells(10), Capabilities: { [M('Openable')]: {} } },
      { Id: 'Shrimp', DisplayName: 'Shrimp', SellsFor: sells(3), Capabilities: { [M('Food')]: {} } },
      { Id: 'BankBox', DisplayName: 'Bank Box', SellsFor: sells(1000), Capabilities: {} },
      { Id: 'Junk', DisplayName: 'Junk', SellsFor: sells(1), Capabilities: {} },
      { Id: 'Hook', DisplayName: 'Hook', SellsFor: sells(1), Capabilities: {} },
      { Id: 'Rope', DisplayName: 'Rope', SellsFor: sells(1), Capabilities: {} },
      { Id: 'Worm', DisplayName: 'Worm', SellsFor: sells(1), Capabilities: {} },
      { Id: 'Map', DisplayName: 'Map', SellsFor: sells(1), Capabilities: {} },
      { Id: 'WandCollectable', DisplayName: 'Wand (c)', SellsFor: sells(500), Capabilities: {} },
    ],
    Quest: [
      { Id: 'Done', DisplayName: 'Old Climb', Steps: [{ Id: '0', TasksInOrder: [{ Id: '0', Goals: [], Costs: { Items: [{ Item: M('Hook'), Quantity: 1 }] } }] }] },
      { Id: 'Open', DisplayName: 'New Climb', Steps: [{ Id: '0', TasksInOrder: [{ Id: '0', Goals: [], Costs: { Items: [{ Item: M('Rope'), Quantity: 1 }] } }] }] },
    ],
    HuntingAnimal: [{ Id: 'Fox', DisplayName: 'Fox', PreferredBait: M('Worm') }, { Id: 'Owl', DisplayName: 'Owl', PreferredBait: M('Worm') }],
    AgilityCourse: [{ Id: 'Trail', DisplayName: 'Trail', Requirements: [{ Type: M('ItemStatistic'), Data: { Value: 1, Statistic: M('BankItemFound'), Item: M('Map'), IsOr: false } }] }],
    ThievingRecipe: [{ Id: 'Scholar', DisplayName: 'Scholar', RareDropTable: [{ Item: M('WandCollectable'), Chance: 0.001, Quantity: 1 }], Requirements: [] }],
    FiremakingRecipe: [{ Id: 'BurnLog', DisplayName: 'Log', Ingredients: { Items: [{ Item: M('Log'), Quantity: 1 }] }, Requirements: [level('Firemaking', 1)] }],
    FarmingRecipe: [{ Id: 'Plant', DisplayName: 'Plant', Ingredients: { Items: [{ Item: M('Seed'), Quantity: 3 }] }, Requirements: [level('Farming', 50)] }],
    CombatArea: [{ Id: 'GasCave', DisplayName: 'Gas Cave', Enemies: [], UnlockRequirements: [
      { Type: M('EquipmentItemEquipped'), Data: { Component: { Entity: M('Combat'), Component: 'Equipment' }, Item: M('GasMask'), IsOr: false } },
    ] }],
    ShopPurchase: [
      { Id: 'SlotsCheap', DisplayName: 'Cheap slots', Provides: slots(50), Costs: gp(25_000), Requirements: [], DefaultBuyLimit: 1 },
      { Id: 'SlotsBox', DisplayName: 'Box slots', Provides: slots(50), Costs: { Items: [{ Item: M('BankBox'), Quantity: 1 }], Currencies: [] }, Requirements: [], DefaultBuyLimit: 1 },
      { Id: 'SlotsLocked', DisplayName: 'Locked slots', Provides: slots(30), Costs: gp(250_000), Requirements: [level('Woodcutting', 85)], DefaultBuyLimit: 1 },
      { Id: 'SlotsOwned', DisplayName: 'Owned slots', Provides: slots(20), Costs: gp(5_000), Requirements: [], DefaultBuyLimit: 1 },
      { Id: 'BankSpaceAlpha', DisplayName: 'Alpha slots', Description: '(ALPHA TEST ONLY, WILL BE REMOVED)', Provides: slots(1650), Costs: gp(1), Requirements: [], DefaultBuyLimit: 1 },
      { Id: 'Pickaxe', DisplayName: 'Pickaxe', Provides: { Bonuses: { Global: [], Component: [] } }, Costs: gp(10), Requirements: [] },
    ],
  },
};

const stack = (item: string, quantity: number, placeholder = true) => ({ item, quantity, placeholder, locked: false });
const save = {
  version: 34, uuid: '12345678-1234-4678-9102-030405060708', name: 'T', mode: 'Normal', savedAt: '2026-01-01T00:00:00Z',
  demo: false, totalLevel: 10, gp: '30000', slayerCoins: '0', activity: { kind: null, target: null },
  skills: [{ name: 'Woodcutting', level: 30, xp: 0 }, { name: 'Firemaking', level: 10, xp: 0 }, { name: 'Attack', level: 1, xp: 0 }],
  bank: {
    stacks: 16, tabs: 2, unknownTrailingBytes: 0,
    items: { Log: 50, Ash: 3, Seed: 5, Sword: 1, GasMask: 1, Chest: 2, Shrimp: 10, BankBox: 1, Junk: 4, Hook: 1, Rope: 2, WandCollectable: 1, Worm: 9, Map: 1 },
    layout: {
      newItemTab: 0,
      tabs: [
        { label: 'Wood', icon: 'Log', affinities: [{ tag: 'Woodcutting', products: true, ingredients: false }], stacks: [
          stack('Log', 50), stack('Ash', 3), stack('Seed', 5), stack('Junk', 4), stack('Axe', 0), stack('Junk2', 0),
        ] },
        { label: 'Other', icon: null, affinities: [], stacks: [
          stack('Sword', 1), stack('GasMask', 1), stack('Chest', 2), stack('Shrimp', 10), stack('BankBox', 1, false), stack('Hook', 1), stack('Rope', 2), stack('WandCollectable', 1), stack('Worm', 9), stack('Map', 1),
        ] },
      ],
      settings: null,
    },
  },
  wallet: {}, shopPurchases: { [M('SlotsOwned')]: 1 }, unknownComponents: [],
  quests: { [M('Done')]: { state: 3, steps: {} }, [M('Open')]: { state: 1, steps: {} } },
  toolbelts: { [M('Woodcutting')]: { Axe: { item: M('Axe'), quantity: 1 } } },
} as unknown as DecodedSave;

describe('bank report', () => {
  const report = bankReport(data, new ProgressContext(save, data));

  it('adds bought upgrades to the base space and counts empty placeholders as used', () => {
    expect(bankSlotsFrom(data.Objects.ShopPurchase![0])).toBe(50);
    expect(bankSlotsFrom(data.Objects.ShopPurchase![5])).toBe(0);
    expect(report.space).toMatchObject({ capacity: BASE_BANK_SLOTS + 20, used: 16, holding: 14, emptyPlaceholders: 2, free: 104, boughtSlots: 20 });
  });

  it('ranks upgrades you can buy now by cost per slot, alpha-only and locked ones after', () => {
    expect(report.space.upgrades.map((upgrade) => [upgrade.id, upgrade.status])).toEqual([
      ['SlotsBox', 'open'], ['SlotsCheap', 'open'], ['BankSpaceAlpha', 'open'], ['SlotsLocked', 'locked'],
    ]);
    const [box, cheap, alpha] = report.space.upgrades;
    expect(cheap).toMatchObject({ costPerSlot: 500, affordable: true, alphaOnly: false });
    // An item cost counts at its sell value: one Bank Box sells for 1,000 GP.
    expect(box).toMatchObject({ costPerSlot: 20, affordable: true, items: [{ id: 'BankBox', quantity: 1, banked: 1 }] });
    expect(alpha.alphaOnly).toBe(true);
  });

  it('says what each banked item is still for', () => {
    const role = (item: string) => report.entries.find((entry) => entry.item === item);
    expect(role('Log')).toMatchObject({ role: 'now', reason: 'Firemaking: Log', tab: 0, skills: ['Woodcutting', 'Firemaking'], value: 5 });
    expect(role('Seed')).toMatchObject({ role: 'later', reason: 'Farming: Plant' });
    expect(role('BankBox')).toMatchObject({ role: 'now', reason: 'Box slots' });
    expect(role('GasMask')).toMatchObject({ role: 'key', reason: 'Wear it for Gas Cave' });
    expect(role('Sword')).toMatchObject({ role: 'gear', reason: 'Needs Attack level 10' });
    expect(role('Chest')?.role).toBe('open');
    expect(role('Shrimp')).toMatchObject({ role: 'consumable', reason: 'Food' });
    expect(role('Ash')).toMatchObject({ role: 'sell', reason: 'Nothing uses it' });
    expect(role('Rope')).toMatchObject({ role: 'quest', reason: 'For New Climb' });
    expect(role('Hook')).toMatchObject({ role: 'sell', reason: 'Only for Old Climb, which you finished' });
    expect(role('WandCollectable')).toMatchObject({ role: 'keepsake', reason: 'Collectable from Thieving: Scholar' });
    expect(role('Worm')).toMatchObject({ role: 'consumable', reason: 'Hunting bait for Fox and 1 more' });
    expect(role('Map')).toMatchObject({ role: 'sell', reason: 'Finding one was enough for Trail' });
    expect(report.entries).toHaveLength(14);
  });

  it('explains each empty placeholder and sums up the tabs', () => {
    expect(report.empty).toEqual([
      { item: 'Axe', name: 'Axe', tab: 0, verdict: 'worn', reason: 'In your Woodcutting toolbelt' },
      { item: 'Junk2', name: 'Junk 2', tab: 0, verdict: 'no use', reason: 'Nothing uses it' },
    ]);
    expect(report.tabs[0]).toMatchObject({ label: 'Wood', stacks: 6, holding: 4, empty: 2, matching: 1, collects: [{ skill: 'Woodcutting', products: true, ingredients: false }] });
    expect(report.tabs[1]).toMatchObject({ label: 'Other', matching: 0 });
  });

  it('works from a profile saved before the layout was kept', () => {
    const old = { ...save, bank: { ...save.bank, layout: undefined } } as DecodedSave;
    const fallback = bankReport(data, new ProgressContext(old, data));
    expect(fallback.tabs).toEqual([]);
    expect(fallback.empty).toEqual([]);
    expect(fallback.entries.map((entry) => entry.tab)).toEqual(Array(14).fill(null));
    expect(fallback.space.holding).toBe(14);
  });
});

const savePaths = (process.env.MELVOR_PLANNER_TEST_SAVES ?? '').split(':').filter((path) => path && existsSync(path));
const dataPath = process.env.MELVOR_PLANNER_TEST_GAME_DATA;
describe.runIf(savePaths.length > 0 && dataPath && existsSync(dataPath))('bank report on real saves', () => {
  const gameData = dataPath && existsSync(dataPath) ? parseGameData(new Uint8Array(readFileSync(dataPath))) : null;
  it.each(savePaths)('accounts for every stack in %s', async (path) => {
    const real = await decodeCompressedSave(new Uint8Array(readFileSync(path)), async (bytes) =>
      new Uint8Array(zlib.brotliDecompressSync(bytes, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })));
    const started = performance.now();
    const report = bankReport(gameData!, new ProgressContext(real, gameData!));
    expect(performance.now() - started).toBeLessThan(5_000);
    const { space } = report;
    expect(space.used).toBe(real.bank.stacks);
    expect(space.holding + space.emptyPlaceholders).toBe(space.used);
    expect(report.entries).toHaveLength(Object.keys(real.bank.items).length);
    expect(report.empty).toHaveLength(space.emptyPlaceholders);
    if (space.capacity !== null) expect(space.capacity).toBeGreaterThanOrEqual(BASE_BANK_SLOTS);
    for (const entry of report.entries) {
      expect(entry.name, entry.item).toBeTruthy();
      expect(entry.reason, entry.item).toBeTruthy();
    }
    for (const upgrade of space.upgrades) expect(upgrade.slots).toBeGreaterThan(0);
    const roles: Record<string, number> = {};
    for (const entry of report.entries) roles[entry.role] = (roles[entry.role] ?? 0) + 1;
    console.info(JSON.stringify({ version: real.version, space: { ...space, upgrades: space.upgrades.length }, roles, tabs: report.tabs.length }));
  });
});
