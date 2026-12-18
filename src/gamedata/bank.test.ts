import { existsSync, readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeCompressedSave } from '../save/decoder';
import type { DecodedSave } from '../schemas/save';
import { BASE_BANK_SLOTS, bankClassifier, bankReport, bankSlotsFrom, wornItems } from './bank';
import {
  BankStringError, configEffect, configFromSave, readBankString, routeItem, writeBankString, type BankConfig,
} from './bank-config';
import { CUSTOM_SORT, lockNeeded, rebuildTabs, sortIntoTabs, tidyPlaceholders } from './bank-layout';
import { roomPlan } from './bank-room';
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
  EntityConfig: {
    'MelvorBase:Quests': { Quests: [{ Id: M('Done') }, { Id: M('Open') }] },
    'MelvorBase:Bank': { BankTags: ['Woodcutting', 'Firemaking', 'Combat'].map((skill) => ({ Priority: 0, Id: M(skill) })) },
  },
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

const inflate = (text: string) => JSON.parse(zlib.inflateSync(Buffer.from(text, 'base64')).toString('utf8'));
const deflate = (value: unknown) => zlib.deflateSync(Buffer.from(JSON.stringify(value))).toString('base64');

describe('bank layout string', () => {
  const config: BankConfig = {
    version: 1, name: 'Mine', autoSort: true, automaticPlaceholders: true, sorting: 0,
    tabs: [
      { label: 'Wood', icon: 'Log', affinities: [{ tag: 'Woodcutting', products: true, ingredients: false }] },
      { label: 'Rest', icon: null, affinities: [] },
    ],
    items: [{ item: 'Log', tab: 0, placeholder: true, locked: false }, { item: 'Sword', tab: 1, placeholder: false, locked: true }],
  };

  it('writes what the game reads: zlib JSON with full ids, in its property order', async () => {
    const text = await writeBankString(config);
    const json = inflate(text);
    expect(Object.keys(json)).toEqual(['Version', 'DisplayName', 'AutoSort', 'AutomaticItemPlaceholder', 'ItemSortingType', 'BankTabsInOrder', 'ItemsInOrder']);
    expect(json.BankTabsInOrder[0]).toEqual({ Label: 'Wood', Affinities: [{ TagId: M('Woodcutting'), Products: true, Ingredients: false }], IconItemId: M('Log') });
    expect(json.BankTabsInOrder[1].IconItemId).toBeNull();
    expect(json.ItemsInOrder[1]).toEqual({ Id: M('Sword'), BankTabIndex: 1, IsPlaceholder: false, IsLocked: true });
    expect(await readBankString(text)).toEqual(config);
  });

  it('reads a string the way the game does, with defaults for what is missing', async () => {
    const text = deflate({ DisplayName: 'Old', BankTabsInOrder: [{ Label: 'A', Affinities: null, IconItemId: null }], ItemsInOrder: [{ Id: M('Ash') }], Extra: 1 });
    expect(await readBankString(`  ${text.slice(0, 10)}\n${text.slice(10)} `)).toEqual({
      version: 1, name: 'Old', autoSort: false, automaticPlaceholders: false, sorting: 0,
      tabs: [{ label: 'A', icon: null, affinities: [] }],
      items: [{ item: 'Ash', tab: 0, placeholder: false, locked: false }],
    });
  });

  it('says why a paste is not a layout', async () => {
    const reason = (text: string) => readBankString(text).then(() => 'read', (error: Error) => (error instanceof BankStringError ? error.message : `other: ${error.message}`));
    expect(await reason('')).toMatch(/Paste/);
    expect(await reason('AbC123')).toMatch(/cloud share code/);
    expect(await reason('not base64!')).toMatch(/characters/);
    expect(await reason(Buffer.from('hello there').toString('base64'))).toMatch(/did not unpack/);
    expect(await reason(zlib.deflateSync(Buffer.from('not json')).toString('base64'))).toMatch(/not a bank layout/);
    expect(await reason(deflate([1, 2]))).toMatch(/shape/);
    expect(await reason(deflate({ ItemsInOrder: 'x' }))).toMatch(/shape/);
  });
});

describe('bank layouts', () => {
  const context = new ProgressContext(save, data);
  const classifier = bankClassifier(data, context);
  const current = configFromSave(save, 'Now')!;
  const sameItems = (config: BankConfig) => config.items.map((entry) => entry.item).sort();

  it('copies the bank as the game would export it', () => {
    expect(current.tabs.map((tab) => tab.label)).toEqual(['Wood', 'Other']);
    expect(current.items).toHaveLength(16);
    expect(current.items[0]).toEqual({ item: 'Log', tab: 0, placeholder: true, locked: false });
    expect(current.items.find((entry) => entry.item === 'BankBox')).toMatchObject({ tab: 1, placeholder: false });
    const effect = configEffect(current, data, save);
    expect(effect).toMatchObject({ sameAsBank: true, freed: [], notListed: [], usedAfter: 16, badTabs: 0, duplicates: 0, notHeld: 0 });
    expect(effect.unknownItems).toEqual(['Junk2']);
  });

  it('says what a pasted layout would do to this bank', () => {
    const pasted: BankConfig = {
      ...current,
      tabs: [{ label: 'Only', icon: null, affinities: [{ tag: 'Woodcutting', products: true, ingredients: false }, { tag: 'Quests', products: true, ingredients: false }] }],
      items: [
        { item: 'Log', tab: 0, placeholder: false, locked: false },
        { item: 'Log', tab: 0, placeholder: true, locked: false },
        { item: 'Axe', tab: 3, placeholder: false, locked: false },
        { item: 'Seed', tab: 0, placeholder: true, locked: false },
        { item: 'Pickaxe', tab: 0, placeholder: true, locked: false },
        { item: 'Gone', tab: 0, placeholder: true, locked: false },
      ],
    };
    const effect = configEffect(pasted, data, save);
    expect(effect.unknownSkills).toEqual(['Quests']);
    expect(effect.unknownItems).toEqual(['Pickaxe', 'Gone']);
    expect(effect).toMatchObject({ duplicates: 1, badTabs: 1, freed: ['Axe'], placeholdersOff: 1, sameAsBank: false, usedAfter: 15 });
    expect(effect.notListed).toHaveLength(12);
    expect(effect.tabs[0]).toMatchObject({ label: 'Only', items: ['Log', 'Axe', 'Seed'], collects: [{ tag: 'Woodcutting' }] });
  });

  it('routes a returning item to the first tab collecting one of its skills', () => {
    const tabs = [
      { label: 'A', icon: null, affinities: [{ tag: 'Firemaking', products: false, ingredients: true }] },
      { label: 'B', icon: null, affinities: [{ tag: 'Woodcutting', products: true, ingredients: false }] },
    ];
    expect(routeItem(tabs, [{ skill: 'Woodcutting', product: true, ingredient: false }])).toBe(1);
    expect(routeItem(tabs, [{ skill: 'Woodcutting', product: true, ingredient: false }, { skill: 'Firemaking', product: false, ingredient: true }])).toBe(0);
    expect(routeItem(tabs, [{ skill: 'Firemaking', product: true, ingredient: false }])).toBeNull();
  });

  it('turns off placeholders that hold a slot for nothing, keeping worn and locked ones', () => {
    const tidy = tidyPlaceholders(current, save, classifier, { noUse: true, spare: false, worn: false, outgrown: false });
    const off = tidy.items.filter((entry, i) => entry.placeholder !== current.items[i].placeholder).map((entry) => entry.item);
    expect(off).toEqual(['Ash', 'Junk', 'Junk2', 'Hook', 'WandCollectable', 'Map']);
    expect(tidy.tabs).toEqual(current.tabs);
    const effect = configEffect({ ...tidy, items: tidy.items.filter((entry) => entry.item !== 'Junk2') }, data, save);
    expect(effect).toMatchObject({ freed: [], placeholdersOff: 5 });
    const locked = { ...current, items: current.items.map((entry) => (entry.item === 'Ash' ? { ...entry, locked: true } : entry)) };
    expect(tidyPlaceholders(locked, save, classifier, { noUse: true, spare: true, worn: false, outgrown: false }).items.find((entry) => entry.item === 'Ash')?.placeholder).toBe(true);
    // Worn items' empty placeholders can go too; they come back to the tab the layout gives them.
    const worn = tidyPlaceholders(current, save, classifier, { noUse: false, spare: false, worn: true, outgrown: false });
    expect(worn.items.filter((entry) => !entry.placeholder).map((entry) => entry.item)).toEqual(['Axe', 'BankBox']);
  });

  it('rebuilds tabs by skill, with gear, tools and the rest apart', () => {
    const rebuilt = rebuildTabs(current, data, save, classifier, { maxTabs: 10, gearApart: true, sellApart: false, orderByUse: true });
    expect(rebuilt.tabs.map((tab) => [tab.label, tab.affinities.map((affinity) => affinity.tag)])).toEqual([
      ['Woodcutting', ['Woodcutting']], ['Firemaking', ['Firemaking']], ['Gear', []], ['Tools', []], ['Other', []],
    ]);
    const tabOf = (item: string) => rebuilt.items.find((entry) => entry.item === item)?.tab;
    expect([tabOf('Log'), tabOf('Ash'), tabOf('Sword'), tabOf('Axe'), tabOf('Chest')]).toEqual([0, 1, 2, 3, 4]);
    expect(rebuilt.tabs[0].icon).toBe('Log');
    expect(rebuilt.sorting).toBe(CUSTOM_SORT);
    // Every known stack once, flags kept, and nothing that the game would send elsewhere.
    expect(sameItems(rebuilt)).toEqual(sameItems(current).filter((item) => item !== 'Junk2'));
    expect(rebuilt.items.find((entry) => entry.item === 'BankBox')?.placeholder).toBe(false);
    const effect = configEffect(rebuilt, data, save);
    expect(effect).toMatchObject({ rerouted: [], notListed: [], badTabs: 0, duplicates: 0, freed: [] });
    // Within a tab, what you use now comes before what you'd sell.
    const other = rebuilt.items.filter((entry) => entry.tab === 4).map((entry) => entry.item);
    expect(other.indexOf('BankBox')).toBeLessThan(other.indexOf('Junk'));
  });

  it('fits a tab limit by sharing tabs, and can put items to sell last', () => {
    const rebuilt = rebuildTabs(current, data, save, classifier, { maxTabs: 2, gearApart: false, sellApart: true, orderByUse: false });
    expect(rebuilt.tabs.map((tab) => tab.label)).toEqual(['Woodcutting', 'Other', 'To sell']);
    expect(rebuilt.sorting).toBe(current.sorting);
    expect(rebuilt.items.filter((entry) => entry.tab === 2).map((entry) => entry.item)).toEqual(['Ash', 'Junk', 'Hook', 'WandCollectable', 'Map'].filter((item) => classifier.classify(item).role === 'sell'));
    const merged = rebuildTabs(current, data, save, classifier, { maxTabs: 1, gearApart: false, sellApart: false, orderByUse: false });
    expect(merged.tabs.map((tab) => tab.label)).toEqual(['Woodcutting & Firemaking', 'Other']);
    expect(merged.tabs[0].affinities.map((affinity) => affinity.tag)).toEqual(['Woodcutting', 'Firemaking']);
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

    // Outgrown gear is never worn, and the plan adds up.
    const worn = wornItems(real, new ProgressContext(real, gameData!));
    for (const entry of report.entries.filter((item) => item.role === 'outgrown')) expect(worn.has(entry.item), entry.item).toBe(false);
    const plan = roomPlan(report);
    expect(plan.slots).toBe(plan.steps.reduce((sum, step) => sum + step.slots, 0));
    expect(plan.steps.find((step) => step.kind === 'noUse')?.slots ?? 0).toBe(roles.sell ?? 0);
    expect(plan.steps.find((step) => step.kind === 'outgrown')?.slots ?? 0).toBe(roles.outgrown ?? 0);
    const upgrades = plan.steps.find((step) => step.kind === 'upgrades');
    if (upgrades) expect(-upgrades.gp).toBeLessThanOrEqual(space.gp + plan.steps.reduce((sum, step) => sum + Math.max(0, step.gp), 0));
    if (space.free !== null) expect(plan.steps.at(-1)?.freeAfter ?? space.free).toBe(space.free + plan.slots);

    // The layout string: the bank as it stands reads back unchanged and would change nothing.
    const current = configFromSave(real, 'Test');
    if (!current) return;
    expect(await readBankString(await writeBankString(current))).toEqual(current);
    expect(configEffect(current, gameData!, real)).toMatchObject({ sameAsBank: true, notListed: [], freed: [], usedAfter: space.used });
    const context = new ProgressContext(real, gameData!);
    const classifier = bankClassifier(gameData!, context);
    const tidy = configEffect(tidyPlaceholders(current, real, classifier, { noUse: true, spare: true, worn: true, outgrown: true }), gameData!, real);
    expect(tidy.freed.length).toBeLessThanOrEqual(space.emptyPlaceholders);
    expect(tidy.usedAfter).toBe(space.used - tidy.freed.length);
    // Sorting keeps the tabs and leaves no item that would jump tabs; locking takes every quest hand-in and key.
    const sorted = sortIntoTabs(current, gameData!);
    expect(sorted.tabs).toEqual(current.tabs);
    expect(configEffect(sorted, gameData!, real).rerouted).toEqual([]);
    const locked = lockNeeded(current, real, classifier, { using: false, unlockRest: false });
    for (const entry of locked.items) {
      if (['quest', 'key'].includes(classifier.classify(entry.item).role)) expect(entry.locked, entry.item).toBe(true);
    }
    for (const maxTabs of [6, 12, 50]) {
      const rebuilt = rebuildTabs(current, gameData!, real, classifier, { maxTabs, gearApart: maxTabs > 6, sellApart: true, orderByUse: true });
      expect(rebuilt.tabs.length).toBeLessThanOrEqual(maxTabs);
      expect(rebuilt.items.map((entry) => entry.item).sort()).toEqual([...new Set(current.items.map((entry) => entry.item))].sort());
      const effect = configEffect(rebuilt, gameData!, real);
      expect(effect).toMatchObject({ notListed: [], badTabs: 0, duplicates: 0, freed: [], unknownSkills: [] });
      expect(effect.tabs.every((tab) => tab.items.length > 0)).toBe(true);
    }
  });
});
