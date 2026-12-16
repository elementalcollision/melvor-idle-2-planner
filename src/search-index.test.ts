import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseGameData } from './gamedata/game-data';
import { buildSearchIndex, searchEntries, type SearchEntry, type SearchKind } from './search-index';

const entry = (kind: SearchKind, label: string, extra = ''): SearchEntry => ({
  key: `${kind}:${label}`, kind, label, hint: '', route: { view: 'items', detail: label }, text: `${label} ${extra}`.toLowerCase(),
});

describe('search', () => {
  const entries = [
    entry('Item', 'Rune Sword'), entry('Item', 'Runecrafting Cape'), entry('Skill', 'Runecrafting'),
    entry('Guild', 'Runecrafting guild', 'mastery'), entry('Item', 'Fortune Charm'), entry('Item', 'Golden Rune'),
    entry('Page', 'Quests'), entry('Quest', 'Cold Plunge'),
  ];
  const labels = (query: string, limit?: number) => searchEntries(entries, query, limit).map(({ label }) => label);

  it('puts exact names first, then names that start with the query, then names with a word that does', () => {
    expect(labels('runecrafting')).toEqual(['Runecrafting', 'Runecrafting guild', 'Runecrafting Cape']);
    // Among names that start with the query, skills and guilds come before items.
    expect(labels('rune')).toEqual(['Runecrafting', 'Runecrafting guild', 'Rune Sword', 'Runecrafting Cape', 'Golden Rune']);
    expect(labels('tune')).toEqual(['Fortune Charm']);
  });

  it('needs every word of the query, in any order', () => {
    expect(labels('guild rune')).toEqual(['Runecrafting guild']);
    expect(labels('mastery')).toEqual(['Runecrafting guild']);
    expect(labels('  ')).toEqual([]);
    expect(labels('plunge cold')).toEqual(['Cold Plunge']);
  });

  it('stops at the limit', () => {
    expect(labels('r', 2)).toHaveLength(2);
  });

  it('finds pages and skill calculators before game data is imported', () => {
    const index = buildSearchIndex(null);
    expect(searchEntries(index, 'next steps')[0]).toMatchObject({ kind: 'Page', route: { view: 'advisor', detail: null } });
    expect(searchEntries(index, 'fishing')[0]).toMatchObject({ kind: 'Skill', route: { view: 'calculator', detail: 'Fishing' } });
    expect(index.some(({ kind }) => kind === 'Item' || kind === 'Quest')).toBe(false);
  });
});

const dataPath = process.env.MELVOR_PLANNER_TEST_GAME_DATA;
describe.runIf(dataPath && existsSync(dataPath))('search over installed game data', () => {
  it('finds items, quests and guilds with routes to their pages', () => {
    const index = buildSearchIndex(parseGameData(new Uint8Array(readFileSync(dataPath!))));
    const keys = new Set(index.map(({ key }) => key));
    expect(keys.size).toBe(index.length);
    for (const kind of ['Item', 'Quest', 'Guild'] as const) expect(index.some((found) => found.kind === kind)).toBe(true);
    expect(searchEntries(index, 'thieving guild')[0]).toMatchObject({ kind: 'Guild', route: { view: 'guild', detail: 'Thieving' } });
  });
});
