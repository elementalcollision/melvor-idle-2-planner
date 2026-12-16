import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { DecodedSave } from '../schemas/save';
import { HuntingJournalStore } from './hunting-journal';

const uuid = '12345678-1234-4678-9102-030405060708';

function save(savedAt: string, minutes: number, chickens: number, golden = 0): DecodedSave {
  return {
    uuid, savedAt, demo: false,
    statistics: {
      'MelvorBase:HuntingTotalTimeSpent': minutes * 60_000,
      'MelvorBase:HuntingAnimalTrapped': { 'MelvorBase:Chicken': chickens },
      'MelvorBase:HuntingAnimalSpeciesTrapped': { 'MelvorBase:GoldenChicken': golden },
      'MelvorBase:HuntingItemGained': { 'MelvorBase:Feather': chickens * 5 },
    },
  } as unknown as DecodedSave;
}

describe('Hunting journal store', () => {
  it('starts with the first save, stores changes, and ignores repeats and older saves', async () => {
    const store = new HuntingJournalStore(`journal-test-${crypto.randomUUID()}`);
    expect(await store.record(save('2026-01-01T00:00:00Z', 0, 0))).toBe('started');
    expect(await store.record(save('2026-01-01T00:00:00Z', 0, 0))).toBe('unchanged');
    expect(await store.record(save('2026-01-01T00:00:15Z', 0.25, 3))).toBe('recorded');
    expect(await store.record(save('2026-01-01T00:00:30Z', 0.25, 3))).toBe('unchanged');
    expect(await store.record(save('2026-01-01T00:00:10Z', 0.1, 1))).toBe('unchanged');
    const journal = await store.load(uuid);
    expect(journal?.deltas).toHaveLength(1);
    expect(journal?.deltas[0]).toMatchObject({ trapped: { Chicken: 3 }, items: { Feather: 15 } });
  });

  it('records saves that arrive together one at a time', async () => {
    const store = new HuntingJournalStore(`journal-test-${crypto.randomUUID()}`);
    const results = await Promise.all([
      store.record(save('2026-01-01T00:00:00Z', 0, 0)),
      store.record(save('2026-01-01T00:00:15Z', 0.25, 2)),
      store.record(save('2026-01-01T00:00:30Z', 0.5, 4, 1)),
    ]);
    expect(results).toEqual(['started', 'recorded', 'recorded']);
    expect((await store.load(uuid))?.deltas.map((delta) => delta.trapped.Chicken)).toEqual([2, 2]);
  });

  it('starts again when a save cannot follow the last one, and skips saves without statistics', async () => {
    const store = new HuntingJournalStore(`journal-test-${crypto.randomUUID()}`);
    await store.record(save('2026-01-01T00:00:00Z', 5, 100));
    await store.record(save('2026-01-01T00:00:15Z', 5.25, 103));
    expect(await store.record(save('2026-01-01T00:00:30Z', 1, 10))).toBe('restarted');
    const journal = await store.load(uuid);
    expect(journal?.deltas).toHaveLength(0);
    expect(journal?.baseline.trapped.Chicken).toBe(10);
    expect(await store.record({ ...save('2026-01-01T00:01:00Z', 2, 20), statistics: null } as DecodedSave)).toBe('skipped');
  });

  it('folds the oldest changes into the start when it reaches its limit, and can be cleared', async () => {
    const store = new HuntingJournalStore(`journal-test-${crypto.randomUUID()}`, 2);
    await store.record(save('2026-01-01T00:00:00Z', 0, 0));
    for (let step = 1; step <= 4; step++) await store.record(save(`2026-01-01T00:00:${String(step * 10).padStart(2, '0')}Z`, step, step * 2));
    const journal = await store.load(uuid);
    expect(journal?.deltas).toHaveLength(2);
    expect(journal?.baseline).toMatchObject({ savedAt: '2026-01-01T00:00:20Z', trapped: { Chicken: 4 } });
    expect(journal?.latest.trapped.Chicken).toBe(8);
    await store.clear(uuid);
    expect(await store.load(uuid)).toBeNull();
  });
});
