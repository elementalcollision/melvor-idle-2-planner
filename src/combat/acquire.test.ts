import { describe, expect, it } from 'vitest';
import type { GameDataPackage } from '../gamedata/game-data';
import { ProgressContext } from '../gamedata/requirements';
import type { DecodedSave } from '../schemas/save';
import { Acquirer, type ActionRateFinder, type RateFinder } from './acquire';

const M = (id: string) => `MelvorBase:${id}`;
const items = (...entries: [string, number][]) => ({ Items: entries.map(([item, quantity]) => ({ Item: M(item), Quantity: quantity })) });

const data: GameDataPackage = {
  Namespace: 'MelvorBase',
  EntityConfig: {},
  Objects: {
    Item: [
      { Id: 'Ore', DisplayName: 'Ore' }, { Id: 'Bar', DisplayName: 'Bar' }, { Id: 'Ticket', DisplayName: 'Ticket' },
      { Id: 'Token', DisplayName: 'Token' }, { Id: 'Gem', DisplayName: 'Gem' },
      { Id: 'Pouch', DisplayName: 'Pouch', Capabilities: { 'MelvorBase:Openable': { DropTable: [{ Item: M('Gem'), Weight: 1, MinQuantity: 1, MaxQuantity: 1 }] } } },
    ],
    MiningRecipe: [{ Id: 'OreRock', DisplayName: 'Ore Rock', Product: { Item: M('Ore'), Quantity: 1 } }],
    ArtisanRecipe: [{ Id: 'BarRecipe', DisplayName: 'Bar', Product: { Item: M('Bar'), Quantity: 1 }, Costs: items(['Ore', 2]) }],
    Enemy: [
      { Id: 'Golbin', DisplayName: 'Golbin', Drops: { FixedItems: [{ Item: M('Token'), MinQuantity: 1, MaxQuantity: 1 }, { Item: M('Ticket'), MinQuantity: 1, MaxQuantity: 1 }] } },
      { Id: 'Ogre', DisplayName: 'Ogre', Drops: { FixedItems: [{ Item: M('Pouch'), MinQuantity: 1, MaxQuantity: 1 }] } },
    ],
    AgilityCourse: [{ Id: 'Arena', DisplayName: 'Arena', EntryCost: items(['Ticket', 5]), CompletionRewards: items(['Token', 20]) }],
  },
};

const save = {
  version: 34, uuid: '12345678-1234-4678-9102-030405060708', name: 'T', mode: 'Normal', savedAt: '2026-01-01T00:00:00Z',
  demo: false, totalLevel: 10, gp: '0', slayerCoins: '0', activity: { kind: null, target: null }, skills: [],
  bank: { stacks: 0, tabs: 0, items: {}, unknownTrailingBytes: 0 }, wallet: {}, shopPurchases: {}, unknownComponents: [],
  quests: {}, statistics: {}, masteryGuilds: {}, pets: {}, equipment: {}, huntingJournal: null,
} as unknown as DecodedSave;

const kills: RateFinder = (kind, id) => (kind === 'enemy' && id === 'Golbin' ? 60 : 0);
const actions: ActionRateFinder = (type) => {
  if (type === 'MiningRecipe') return { actions: 1200, products: 1500, product: 'Ore' };
  if (type === 'ArtisanRecipe') return { actions: 600, products: 600, product: 'Bar' };
  if (type === 'AgilityCourse') return { actions: 30, products: 0, product: null };
  return null;
};
const acquirer = (owned: Record<string, number>, finder: ActionRateFinder = actions) =>
  new Acquirer(data, new ProgressContext(save, data), owned, 0, kills, finder);
const timing = (list: ReturnType<Acquirer['sources']>, type: string) => list.find((entry) => entry.source?.type === type)!;

describe('time to get an item from each source', () => {
  it('gathers at the rate the skill models give, or one action every three seconds without them', () => {
    expect(timing(acquirer({}).sources('Ore'), 'MiningRecipe').hours).toBeCloseTo(1 / 1500);
    expect(timing(acquirer({}, () => null).sources('Ore'), 'MiningRecipe').hours).toBeCloseTo(1 / 1200);
    expect(timing(acquirer({}).sources('Ore', 300), 'MiningRecipe')).toMatchObject({ hours: 0.2, status: 'farm', key: 'MiningRecipe:OreRock:' });
  });

  it('uses the bank first and then farms the rest of the materials', () => {
    const owned = { Ore: 10 };
    expect(timing(acquirer(owned).sources('Bar'), 'ArtisanRecipe')).toMatchObject({ status: 'now', hours: 1 / 600 });
    // Ten bars need twenty ore: ten from the bank, ten mined.
    const ten = timing(acquirer(owned).sources('Bar', 10), 'ArtisanRecipe');
    expect(ten.status).toBe('farm');
    expect(ten.hours).toBeCloseTo(10 / 1500 + 10 / 600);
    expect(ten.how).toContain('10× Ore');
  });

  it('counts entry costs, such as an Arena\'s tickets, in a course\'s time', () => {
    const list = acquirer({}).sources('Token', 20);
    // One run gives 20 tokens and costs 5 tickets, which Golbins drop at 60 kills an hour.
    expect(timing(list, 'AgilityCourse').hours).toBeCloseTo(20 / 600 + 5 / 60);
    expect(timing(list, 'AgilityCourse').how).toContain('5× Ticket');
    expect(timing(list, 'Enemy').hours).toBeCloseTo(20 / 60);
    // With the tickets in the bank, only the runs remain.
    expect(timing(acquirer({ Ticket: 5 }).sources('Token', 20), 'AgilityCourse').hours).toBeCloseTo(20 / 600);
  });

  it('says why a source has no time', () => {
    expect(timing(acquirer({}).sources('Pouch'), 'Enemy')).toMatchObject({ hours: null, status: 'unknown', blocker: 'Your loadouts cannot beat it' });
    expect(timing(acquirer({}).sources('Gem'), 'Item')).toMatchObject({ hours: null, blocker: 'The chest cannot be timed' });
    expect(timing(acquirer({ Pouch: 3 }).sources('Gem', 2), 'Item')).toMatchObject({ hours: 0, status: 'now' });
  });

  it('picks the same quickest way for one more as the sources list', () => {
    const owned = { Ore: 10, Bar: 4 };
    for (const item of ['Ore', 'Bar', 'Token', 'Gem']) {
      const finder = acquirer(owned);
      const open = finder.sources(item).filter((entry) => entry.hours !== null && entry.status !== 'locked').map((entry) => entry.hours!);
      const next = finder.get(item, 0, true);
      expect(next.hours, item).toBe(open.length > 0 ? Math.min(...open) : null);
    }
  });
});
