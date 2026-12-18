import { describe, expect, it } from 'vitest';
import type { DecodedSave } from '../schemas/save';
import { bankClassifier, bankReport } from './bank';
import { configEffect, configFromSave } from './bank-config';
import { lockNeeded, rebuildTabs, sortIntoTabs, tidyPlaceholders } from './bank-layout';
import { roomPlan } from './bank-room';
import type { GameDataPackage } from './game-data';
import { ProgressContext } from './requirements';

const M = (id: string) => `MelvorBase:${id}`;
const level = (skill: string, value: number) => ({ Type: M('Level'), Data: { Component: { Entity: M(skill), Component: 'Experience' }, Level: value, IsOr: false } });
const sells = (value: number) => ({ Currency: M('GoldPieces'), Quantity: value });
const slots = (value: number) => ({ Bonuses: { Global: [], Component: [
  { Stat: { StatsType: M('BankInventory'), Name: 'FlatMaxStacks' }, Value: value, LocalContext: { Component: { Entity: M('Bank'), Component: 'Inventory' } } },
] } });
const gp = (value: number) => ({ Items: [], Currencies: [{ Currency: M('GoldPieces'), Quantity: value }] });

/** A piece of gear with one stat; `extra` adds to its Equipment block, `weapon` makes it a weapon. */
const gear = (id: string, slot: string, value: number, needs: number, extra: Record<string, unknown> = {}, weapon?: string) => ({
  Id: id, DisplayName: id, SellsFor: sells(value * 10),
  Capabilities: {
    [M('Equipment')]: {
      Type: M(slot), Requirements: [level('Defence', needs)],
      Stats: { Stats: [{ Stat: M('StabDefenceBonus'), Value: value }], PowerRatings: [], ProtectionRatings: [] }, ...extra,
    },
    ...(weapon ? { [M('Weapon')]: { Type: M(weapon), Elements: [] } } : {}),
  },
});

const data: GameDataPackage = {
  Namespace: 'MelvorBase',
  EntityConfig: {
    'MelvorBase:Quests': { Quests: [{ Id: M('Open') }] },
    'MelvorBase:Bank': { BankTags: [{ Priority: 0, Id: M('Woodcutting') }] },
  },
  Objects: {
    Item: [
      gear('BronzeHelm', 'Helmet', 2, 1),
      gear('CopperHelm', 'Helmet', 3, 1),
      gear('IronHelm', 'Helmet', 5, 10),
      // Better than Iron, but you can't wear it yet, so Iron isn't outgrown.
      gear('RuneHelm', 'Helmet', 9, 99),
      // Weaker, but it carries a bonus: never counted as outgrown.
      gear('FancyHat', 'Helmet', 1, 1, { Bonuses: { Global: [{ Stat: { Name: 'Luck' }, Value: 1 }], Component: [] } }),
      gear('WornHelm', 'Helmet', 1, 1),
      gear('GoneHelm', 'Helmet', 1, 1),
      gear('OldSword', 'Weapon', 4, 1, {}, 'Sword'),
      gear('NewSword', 'Weapon', 6, 1, {}, 'Sword'),
      // A stronger weapon of another type doesn't outgrow a sword.
      gear('BigBow', 'Weapon', 9, 1, {}, 'Bow'),
      gear('OldArrows', 'Quiver', 1, 1, { CanEquipQuantity: true }),
      gear('NewArrows', 'Quiver', 3, 1, { CanEquipQuantity: true }),
      { Id: 'Log', DisplayName: 'Log', SellsFor: sells(5), Capabilities: {}, BankTags: [{ BankTag: M('Woodcutting'), IsProduct: true, IsIngredient: false }] },
      { Id: 'Junk', DisplayName: 'Junk', SellsFor: sells(7), Capabilities: {} },
      { Id: 'Rope', DisplayName: 'Rope', SellsFor: sells(1), Capabilities: {} },
      { Id: 'Shrimp', DisplayName: 'Shrimp', SellsFor: sells(3), Capabilities: { [M('Food')]: {} } },
    ],
    Quest: [{ Id: 'Open', DisplayName: 'Climb', Steps: [{ Id: '0', TasksInOrder: [{ Id: '0', Goals: [], Costs: { Items: [{ Item: M('Rope'), Quantity: 1 }] } }] }] }],
    FiremakingRecipe: [{ Id: 'BurnLog', DisplayName: 'Log', Ingredients: { Items: [{ Item: M('Log'), Quantity: 1 }] }, Requirements: [] }],
    ShopPurchase: [
      { Id: 'SlotsA', DisplayName: 'Slots', Provides: slots(50), Costs: gp(1_000), Requirements: [], DefaultBuyLimit: 1 },
      { Id: 'SlotsB', DisplayName: 'Slots', Provides: slots(30), Costs: gp(100_000), Requirements: [], DefaultBuyLimit: 1 },
    ],
  },
};

const stack = (item: string, quantity: number, placeholder = true) => ({ item, quantity, placeholder, locked: false });
const held: Record<string, number> = {
  BronzeHelm: 1, CopperHelm: 2, IronHelm: 1, RuneHelm: 1, FancyHat: 1, OldSword: 1, NewSword: 1, BigBow: 1, OldArrows: 50, NewArrows: 50,
  Log: 20, Junk: 10, Rope: 1, Shrimp: 5,
};
const save = {
  version: 34, uuid: '12345678-1234-4678-9102-030405060708', name: 'T', mode: 'Normal', savedAt: '2026-01-01T00:00:00Z',
  demo: false, totalLevel: 10, gp: '900', slayerCoins: '0', activity: { kind: null, target: null },
  skills: [{ name: 'Defence', level: 20, xp: 0 }, { name: 'Woodcutting', level: 5, xp: 0 }],
  bank: {
    stacks: 16, tabs: 2, unknownTrailingBytes: 0, items: held,
    layout: {
      newItemTab: 0,
      tabs: [
        { label: 'Wood', icon: 'Log', affinities: [{ tag: 'Woodcutting', products: true, ingredients: false }], stacks: [stack('Junk', 10, false)] },
        { label: 'Other', icon: null, affinities: [], stacks: [
          ...Object.entries(held).filter(([item]) => item !== 'Junk').map(([item, quantity]) => stack(item, quantity)),
          stack('GoneHelm', 0), stack('WornHelm', 0),
        ] },
      ],
      settings: null,
    },
  },
  wallet: {}, shopPurchases: {}, unknownComponents: [],
  quests: { [M('Open')]: { state: 1, steps: {} } },
  equipment: { Helmet: { item: M('WornHelm'), quantity: 1 } },
} as unknown as DecodedSave;

const context = new ProgressContext(save, data);
const report = bankReport(data, context);
const classifier = bankClassifier(data, context);
const role = (item: string) => report.entries.find((entry) => entry.item === item)?.role;

describe('outgrown gear', () => {
  it('counts plain gear beaten on every stat by gear you own and can wear', () => {
    expect(role('BronzeHelm')).toBe('outgrown');
    expect(role('CopperHelm')).toBe('outgrown');
    expect(report.entries.find((entry) => entry.item === 'CopperHelm')?.reason).toBe('Your IronHelm is as good or better on every stat');
    expect(role('OldSword')).toBe('outgrown');
  });

  it('keeps gear only something you cannot wear beats, gear with bonuses, other weapon types and stacked ammo', () => {
    expect(role('IronHelm')).toBe('gear');
    expect(role('RuneHelm')).toBe('gear');
    expect(role('FancyHat')).toBe('gear');
    expect(role('NewSword')).toBe('gear');
    expect(role('BigBow')).toBe('gear');
    expect(role('OldArrows')).toBe('gear');
  });

  it('sorts empty placeholders of outgrown gear apart from gear you have on', () => {
    expect(report.empty.map((entry) => [entry.item, entry.verdict])).toEqual([['GoneHelm', 'outgrown'], ['WornHelm', 'worn']]);
  });
});

describe('making room', () => {
  const plan = roomPlan(report);

  it('frees slots for nothing first, then sells, then buys the upgrades the GP covers', () => {
    expect(plan.free).toBe(100 - 16);
    expect(plan.steps.map((step) => [step.kind, step.slots, step.gp, step.freeAfter])).toEqual([
      ['placeholders', 1, 0, 85],
      // Bronze 20 GP, Copper 2 × 30, the old sword 40.
      ['outgrown', 3, 120, 88],
      ['noUse', 1, 70, 89],
      // 900 GP held and 190 raised buy the 1,000 GP upgrade.
      ['upgrades', 50, -1_000, 139],
    ]);
    expect(plan.slots).toBe(55);
    expect(plan.shortOf.map((short) => [short.upgrade.id, short.gpShort])).toEqual([['SlotsB', 100_000 - 90]]);
  });

  it('counts stacks that selling alone would not free', () => {
    const outgrown = plan.steps.find((step) => step.kind === 'outgrown')!;
    expect(outgrown.flagged).toBe(3);
    expect(outgrown.items[0]).toMatchObject({ item: 'CopperHelm', quantity: 2, gp: 60 });
    expect(plan.steps.find((step) => step.kind === 'noUse')!.flagged).toBe(0);
  });

  it('the layout string turns the flags off so selling frees the slots', () => {
    const tidy = tidyPlaceholders(configFromSave(save, 'x')!, save, classifier, { noUse: true, outgrown: true, spare: false, worn: false });
    const effect = configEffect(tidy, data, save);
    expect(effect.freed).toEqual(['GoneHelm']);
    expect(tidy.items.filter((entry) => ['BronzeHelm', 'CopperHelm', 'OldSword'].includes(entry.item)).every((entry) => !entry.placeholder)).toBe(true);
    expect(tidy.items.find((entry) => entry.item === 'IronHelm')?.placeholder).toBe(true);
  });

  it('puts outgrown gear in the tab to sell', () => {
    const rebuilt = rebuildTabs(configFromSave(save, 'x')!, data, save, classifier, { maxTabs: 10, gearApart: true, sellApart: true, orderByUse: false });
    const sellTab = rebuilt.tabs.findIndex((tab) => tab.label === 'To sell');
    expect(rebuilt.items.filter((entry) => entry.tab === sellTab).map((entry) => entry.item).sort())
      .toEqual(['BronzeHelm', 'CopperHelm', 'GoneHelm', 'Junk', 'OldSword']);
  });
});

describe('layout processes', () => {
  const current = configFromSave(save, 'x')!;

  it('sorts items into the tab that collects their skill and leaves the rest', () => {
    const sorted = sortIntoTabs(current, data);
    expect(sorted.tabs).toEqual(current.tabs);
    expect(sorted.items.find((entry) => entry.item === 'Log')?.tab).toBe(0);
    expect(sorted.items.find((entry) => entry.item === 'Junk')?.tab).toBe(0);
    expect(sorted.items.find((entry) => entry.item === 'Rope')?.tab).toBe(1);
    expect(sorted.items.filter((entry, index) => entry.tab !== current.items[index].tab).map((entry) => entry.item)).toEqual(['Log']);
  });

  it('locks quest hand-ins and worn gear, and items you still use only when asked', () => {
    const locked = (config: typeof current) => config.items.filter((entry) => entry.locked).map((entry) => entry.item).sort();
    expect(locked(lockNeeded(current, save, classifier, { using: false, unlockRest: false }))).toEqual(['Rope', 'WornHelm']);
    expect(locked(lockNeeded(current, save, classifier, { using: true, unlockRest: false }))).toEqual(['Log', 'Rope', 'Shrimp', 'WornHelm']);
    const already = { ...current, items: current.items.map((entry) => (entry.item === 'Junk' ? { ...entry, locked: true } : entry)) };
    expect(locked(lockNeeded(already, save, classifier, { using: false, unlockRest: false }))).toContain('Junk');
    expect(locked(lockNeeded(already, save, classifier, { using: false, unlockRest: true }))).not.toContain('Junk');
  });
});
