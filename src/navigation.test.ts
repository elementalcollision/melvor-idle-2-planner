import { describe, expect, it } from 'vitest';
import { isPlannerView, navigation, navigationGroups, parseRoute, routeHash, viewLabel } from './navigation';

describe('planner routes', () => {
  it('reads a page and its detail from the address', () => {
    expect(parseRoute('#quests/MQ14')).toEqual({ view: 'quests', detail: 'MQ14' });
    expect(parseRoute('#guild')).toEqual({ view: 'guild', detail: null });
    expect(parseRoute('#items/Rune%20Sword')).toEqual({ view: 'items', detail: 'Rune Sword' });
  });

  it('ignores addresses that are not a planner page', () => {
    expect(parseRoute('')).toBeNull();
    expect(parseRoute('#')).toBeNull();
    expect(parseRoute('#nowhere/thing')).toBeNull();
  });

  it('opens the page without a detail when the detail is not valid percent-encoding', () => {
    expect(parseRoute('#items/100%')).toEqual({ view: 'items', detail: null });
  });

  it('writes addresses that read back to the same route', () => {
    for (const route of [{ view: 'calculator', detail: 'Fishing' }, { view: 'items', detail: 'A/B C' }, { view: 'settings', detail: null }] as const) {
      expect(parseRoute(routeHash(route))).toEqual(route);
    }
    expect(routeHash({ view: 'dashboard', detail: null })).toBe('#dashboard');
  });

  it('lists every page once, in its group', () => {
    const views = navigation.map(({ view }) => view);
    expect(new Set(views).size).toBe(views.length);
    expect(navigationGroups.flatMap(({ items }) => items.map(({ view }) => view))).toEqual(views);
    expect(views.every(isPlannerView)).toBe(true);
    expect(viewLabel('advisor')).toBe('Next steps');
  });
});
