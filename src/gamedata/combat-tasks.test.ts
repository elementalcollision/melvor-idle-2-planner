import { describe, expect, it } from 'vitest';
import { chanceAtLeast, combatTaskTime, combatXpRate, type CombatRates, type EnemyFacts, type FightRate } from './combat-tasks';

// Three enemies: a level 12 Ranged golbin in an open area, a level 25 Melee troll in a locked one, and a boss only
// fought in a dungeon. Two loadouts: Melee (Stab or Slash) and Magic.

const enemy = (id: string, level: number, style: string, extra: Partial<EnemyFacts> = {}): EnemyFacts => ({
  id, name: id, level, style, armour: 0, ward: 0, inArea: true, unlocked: true, where: `${id} Woods`, problem: null, ...extra,
});
const fight = (enemyIndex: number, loadout: string, style: string, stance: string, values: Partial<FightRate> = {}): FightRate => ({
  enemy: enemyIndex, loadout, style, stance, safe: true, prayerCost: 0, killMs: 10_000, killsPerHour: 100, damagePerHour: 5000,
  evadesPerHour: 300, prayerPerHour: 0, healPerHour: 0, landedPerHour: 600, hit: { low: 0, high: 100, multiplier: 1, crit: 0, critMultiplier: 1.5 },
  xpPerHour: { Attack: 4000 }, ...values,
});

const rates: CombatRates = {
  enemies: [enemy('Golbin', 12, 'Ranged'), enemy('Troll', 25, 'Melee', { unlocked: false, armour: 60 }), enemy('Boss', 40, 'Magic', { inArea: false, where: 'Boss Den' })],
  fights: [
    fight(0, 'Live: Melee', 'Melee', 'Stab', { killsPerHour: 120 }),
    fight(0, 'Live: Melee', 'Melee', 'Slash', { killsPerHour: 150, xpPerHour: { Attack: 1000, Strength: 3000 } }),
    fight(0, 'Magic', 'Magic', 'Offensive', { killsPerHour: 200, safe: false, xpPerHour: { Magic: 9000 } }),
    fight(1, 'Live: Melee', 'Melee', 'Stab', { killsPerHour: 400, prayerCost: 3 }),
    fight(2, 'Live: Melee', 'Melee', 'Stab', { killsPerHour: 6, killMs: 25_000 }),
  ],
  loadouts: [{ title: 'Live: Melee', style: 'Melee', stances: ['Stab', 'Slash'], prayerCost: 3 }, { title: 'Magic', style: 'Magic', stances: ['Offensive'], prayerCost: 0 }],
  stanceWeapons: { Crush: ['Mallet', 'Morning Star'] },
  suggestions: [],
};

const level = (min: number, max: number | null) => ({ Type: 'MelvorBase:EnemyCombatLevelCondition', Data: { Component: { Component: 'Enemy' }, MinCombatLevel: min, MaxCombatLevel: max } });
const style = (who: 'Enemy' | 'Player', value: string) => ({ Type: 'MelvorBase:CharacterUsingCombatStyle', Data: { Component: { Component: who }, Style: `MelvorBase:${value}` } });
const stance = (value: string) => ({ Type: 'MelvorBase:CharacterUsingStance', Data: { Component: { Component: 'Player' }, Stance: `MelvorBase:${value}` } });

describe('combat task times', () => {
  it('times a kill task on the quickest open, safe fight that fits', () => {
    const time = combatTaskTime(rates, 'CombatKillEnemy', { PlayerCombatStyle: 'MelvorBase:Melee', Conditions: [level(10, 19), style('Enemy', 'Ranged')] }, 300)!;
    expect(time.seconds).toBeCloseTo(300 / 150 * 3600, 6);
    expect(time.blocked).toBeNull();
    expect(time.note).toBe('Golbin, Live: Melee, Slash');
    // A stance on the player narrows the fights.
    expect(combatTaskTime(rates, 'CombatKillEnemy', { Conditions: [level(10, 19), stance('Stab')] }, 120)!.seconds).toBeCloseTo(3600, 6);
  });

  it('prefers a safe fight, then shows what an unsafe or locked one would take', () => {
    // Any style: the Magic fight is quicker but not safe, so the Slash one wins.
    expect(combatTaskTime(rates, 'CombatKillEnemy', { Conditions: [level(1, 19)] }, 150)!.note).toBe('Golbin, Live: Melee, Slash');
    const magic = combatTaskTime(rates, 'CombatKillEnemy', { PlayerCombatStyle: 'MelvorBase:Magic', Conditions: [] }, 200)!;
    expect(magic).toMatchObject({ seconds: 3600, blocked: 'not safe with your loadouts yet' });
    const troll = combatTaskTime(rates, 'CombatKillEnemy', { Conditions: [level(20, 29)] }, 400)!;
    expect(troll).toMatchObject({ seconds: 3600, blocked: 'Troll Woods is locked', note: 'Troll, Live: Melee, Stab' });
  });

  it('says what is missing when no loadout fits', () => {
    expect(combatTaskTime(rates, 'CombatDamageEnemy', { Conditions: [level(1, 99), stance('Crush')] }, 100)).toEqual({
      seconds: null, blocked: 'none of your loadouts can use Crush: needs a Mallet or Morning Star', note: null,
    });
    expect(combatTaskTime(rates, 'CombatKillEnemy', { PlayerCombatStyle: 'MelvorBase:Ranged', Conditions: [] }, 10)!.blocked).toBe('you have no Ranged loadout');
    const prayer = { Type: 'MelvorBase:TotalPrayerCostActive', Data: { Component: { Component: 'Prayer' }, MinBaseTotalCost: 10 } };
    expect(combatTaskTime(rates, 'CombatEvadeAttacks', { Conditions: [prayer] }, 10)!.blocked).toBe("needs prayers costing 10 or more in all; your loadouts' come to 3");
    expect(combatTaskTime(rates, 'CombatKillEnemy', { Conditions: [level(200, null)] }, 10)!.note).toBe('no enemy fits');
    // Conditions it does not know leave the task untimed.
    expect(combatTaskTime(rates, 'CombatKillEnemy', { Conditions: [{ Type: 'MelvorBase:SomethingNew', Data: {} }] }, 10)).toBeNull();
    expect(combatTaskTime(rates, 'CombatApplyEffect', {}, 10)).toBeNull();
  });

  it('counts dungeon bosses over runs and checks timed kills', () => {
    const boss = combatTaskTime(rates, 'CombatKillEnemy', { Enemy: 'MelvorBase:Boss', Conditions: null }, 3)!;
    expect(boss).toMatchObject({ seconds: 1800, note: 'Boss in Boss Den runs, Live: Melee, Stab' });
    expect(combatTaskTime(rates, 'CombatKillEnemyTime', { Enemy: 'MelvorBase:Boss', TimeMS: 30_000 }, 1)).toMatchObject({ seconds: 25, blocked: null });
    expect(combatTaskTime(rates, 'CombatKillEnemyTime', { Enemy: 'MelvorBase:Boss', TimeMS: 20_000 }, 1)).toMatchObject({
      seconds: null, blocked: 'your quickest kill takes about 25 s; it needs under 20 s',
    });
  });

  it('works out how often one hit reaches a damage threshold', () => {
    expect(chanceAtLeast({ low: 0, high: 100, multiplier: 1, crit: 0, critMultiplier: 1.5 }, 50)).toBeCloseTo(0.5);
    // A 10% crit doubles the hit: 90% × 0.5 + 10% × 0.75.
    expect(chanceAtLeast({ low: 0, high: 100, multiplier: 1, crit: 0.1, critMultiplier: 2 }, 50)).toBeCloseTo(0.525);
    expect(chanceAtLeast({ low: 0, high: 100, multiplier: 0.5, crit: 0, critMultiplier: 1.5 }, 60)).toBe(0);
    const big = combatTaskTime(rates, 'CombatSingleHitDamage', { MinDamage: 50, Conditions: [stance('Slash')] }, 300)!;
    expect(big.seconds).toBeCloseTo(300 / (600 * 0.5) * 3600, 6);
  });

  it('trains combat levels on the best safe fight in an open area', () => {
    expect(combatXpRate(rates, 'Attack')).toEqual({ xpPerHour: 4000, name: 'Golbin, Live: Melee' });
    expect(combatXpRate(rates, 'Strength')?.xpPerHour).toBe(3000);
    // The only Magic fight is not safe.
    expect(combatXpRate(rates, 'Magic')).toBeNull();
  });

  it('times a stance your loadouts lack with a suggested weapon, and only when they cannot do the task', () => {
    const suggestion = (owned: boolean) => ({
      stance: 'Crush', style: 'Melee', item: 'MelvorBase:Mallet', name: 'Mallet', owned, how: owned ? 'In your bank' : 'Buy it from the shop for 500 GP',
      hours: owned ? 0 : 0.01, base: 'Live: Melee', loadout: 'Live: Melee with Mallet', reference: 'Golbin', killsPerHour: 90, baseKillsPerHour: 150,
    });
    const crush = (owned: boolean): CombatRates => ({
      ...rates,
      fights: [...rates.fights, fight(0, 'Live: Melee with Mallet', 'Melee', 'Crush', { killsPerHour: 90, damagePerHour: 4000, suggested: true, hit: { low: 0, high: 400, multiplier: 1, crit: 0, critMultiplier: 1.5 } })],
      suggestions: [suggestion(owned)],
    });
    expect(combatTaskTime(crush(true), 'CombatDamageEnemy', { Conditions: [level(1, 19), stance('Crush')] }, 4000)).toEqual({
      seconds: 3600, blocked: null, note: 'Golbin, Live: Melee with Mallet, Crush',
    });
    expect(combatTaskTime(crush(false), 'CombatDamageEnemy', { Conditions: [level(1, 19), stance('Crush')] }, 4000)!.blocked)
      .toBe('get a Mallet first: buy it from the shop for 500 GP');
    // A task your own loadouts can do keeps them, even where the suggested weapon would do more damage.
    expect(combatTaskTime(crush(true), 'CombatDamageEnemy', { Conditions: [level(1, 19)] }, 5000)!.note).toBe('Golbin, Live: Melee, Stab');
    // A single hit your own weapons never reach falls to the suggested one.
    expect(combatTaskTime(crush(true), 'CombatSingleHitDamage', { MinDamage: 200, Conditions: [level(1, 19)] }, 1)!.note).toBe('Golbin, Live: Melee with Mallet, Crush');
    expect(combatTaskTime(rates, 'CombatSingleHitDamage', { MinDamage: 200, Conditions: [level(1, 19)] }, 1)!.blocked)
      .toBe('your hardest hits reach about 100; it needs 200');
  });
});
