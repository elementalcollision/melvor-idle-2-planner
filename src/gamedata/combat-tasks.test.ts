import { describe, expect, it } from 'vitest';
import { throughWard } from '../combat/estimate';
import {
  chanceAtLeast, combatTaskTime, combatXpRate, hardestHit, singleHitTarget, withHpLeft,
  type CombatRates, type EnemyFacts, type FightRate, type HitReach, type LoadoutSuggestion,
} from './combat-tasks';

// Three enemies: a level 12 Ranged golbin in an open area, a level 25 Melee troll in a locked one, and a boss only
// fought in a dungeon. Two loadouts: Melee (Stab or Slash) and Magic.

const enemy = (id: string, level: number, style: string, extra: Partial<EnemyFacts> = {}): EnemyFacts => ({
  id, name: id, level, style, armour: 0, ward: 0, hp: 1000, inArea: true, unlocked: true, where: `${id} Woods`, problem: null, ...extra,
});
const fight = (enemyIndex: number, loadout: string, style: string, stance: string, values: Partial<FightRate> = {}): FightRate => ({
  enemy: enemyIndex, loadout, style, stance, safe: true, prayerCost: 0, killMs: 10_000, killsPerHour: 100, damagePerHour: 5000,
  evadesPerHour: 300, prayerPerHour: 0, healPerHour: 0, stealPerHour: 0, wardPerHour: 0, landedPerHour: 600, hit: { low: 0, high: 100, multiplier: 1, crit: 0, critMultiplier: 1.5 },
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
  prayerReach: 3,
  prayerTargets: [],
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
  });

  it('times ward tasks on the damage an enemy ward soaks up', () => {
    const hasWard = (min: number, max: number) => ({ Type: 'MelvorBase:CharacterHasWard', Data: { Component: { Component: 'Enemy' }, MinWard: min, MaxWard: max } });
    const warded: CombatRates = {
      ...rates,
      enemies: [...rates.enemies, enemy('Wisp', 30, 'Magic', { ward: 8 })],
      fights: [...rates.fights, fight(3, 'Live: Melee', 'Melee', 'Stab', { wardPerHour: 2000 })],
    };
    expect(combatTaskTime(warded, 'CombatDamageNegatedByWard', { Conditions: [hasWard(1, 10)] }, 4000)).toEqual({ seconds: 7200, blocked: null, note: 'Wisp, Live: Melee, Stab' });
    expect(combatTaskTime(warded, 'CombatDamageNegatedByWard', { Conditions: [hasWard(11, 20)] }, 4000)!.note).toBe('no enemy fits');
    // A ward of 8 takes 8/8 of the first hit, 7/8 of the next, and so on, wearing down 1 a hit (2 on a double ward roll).
    expect(throughWard(50, 1000, 8, 1).soaked).toBeCloseTo(50 * 4.5);
    expect(throughWard(50, 1000, 8, 2).soaked).toBeCloseTo(50 * (1 + 0.75 + 0.5 + 0.25));
    expect(throughWard(50, 1000, 0, 1)).toEqual({ hits: 20, soaked: 0 });
    // An enemy with 1 + 6.25 + 12.5 + 18.75 + 25 = 63.5 HP dies on the fifth hit, while the ward is still 4 of 8.
    expect(throughWard(50, 63.5, 8, 1)).toEqual({ hits: expect.closeTo(5), soaked: expect.closeTo(50 * (1 + 0.875 + 0.75 + 0.625 + 0.5)) });
    // With the ward worn away, the rest of the kill goes at 50 a hit.
    expect(throughWard(50, 1000, 8, 1).hits).toBeCloseTo(8 + (1000 - (1 + 6.25 + 12.5 + 18.75 + 25 + 31.25 + 37.5 + 43.75)) / 50);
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

  it('counts special attacks in big hits, with their share of landed hits', () => {
    // 80% of landed hits are normal (up to 100), 20% are a special that hits 100 to 200.
    const hit = { low: 0, high: 100, multiplier: 1, crit: 0, critMultiplier: 1.5, attacks: [
      { name: null, share: 0.8, low: 0, high: 100 }, { name: 'Smash', share: 0.2, low: 100, high: 200 },
    ] };
    expect(chanceAtLeast(hit, 150)).toBeCloseTo(0.1);
    expect(chanceAtLeast(hit, 50)).toBeCloseTo(0.8 * 0.5 + 0.2);
    expect(hardestHit(hit)).toEqual({ damage: 200, attack: 'Smash' });
    expect(hardestHit({ ...hit, attacks: undefined, crit: 0.1 })).toEqual({ damage: 150, attack: null });
  });

  it('reads what a single-hit task asks for, when it is only a stance and enemy levels', () => {
    expect(singleHitTarget({ MinDamage: 350, Conditions: [level(50, null), stance('Crush')] }))
      .toEqual({ stance: 'Crush', minLevel: 50, maxLevel: null, damage: 350 });
    expect(singleHitTarget({ MinDamage: 350, Conditions: [level(50, null), stance('Crush'), style('Enemy', 'Melee')] })).toBeNull();
    expect(singleHitTarget({ MinDamage: 350, Conditions: [level(50, null)] })).toBeNull();
  });

  it('says what level and weapon would reach a single hit none of your fights does', () => {
    const reach = (entry: Partial<HitReach>): CombatRates => ({
      ...rates,
      hitReach: [{ stance: 'Slash', minLevel: 1, maxLevel: 19, damage: 350, skill: 'Strength', current: 70, level: 87, hardest: 352, weapon: 'Big Sword', attack: 'Lash', ...entry }],
    });
    const task = { MinDamage: 350, Conditions: [level(1, 19), stance('Slash')] };
    const blocked = (value: CombatRates) => combatTaskTime(value, 'CombatSingleHitDamage', task, 1)!.blocked;
    expect(blocked(reach({}))).toBe('your hardest hits reach about 100; it needs 350: Strength 87 gets there with the Big Sword\'s Lash');
    expect(blocked(reach({ level: 70, attack: null }))).toBe('your hardest hits reach about 100; it needs 350: the Big Sword in your bank already gets there, in a loadout that uses Slash');
    expect(blocked(reach({ level: null, hardest: 300, attack: null })))
      .toBe('your hardest hits reach about 100; it needs 350. Even at Strength 120, the Big Sword reaches only about 300: it needs stronger gear');
    expect(blocked(reach({ level: null, hardest: 300, attack: null, stronger: { weapon: 'Dragon Sword', attack: null, level: 95, hardest: 350, needs: 'Attack 80', how: 'Drops from Dragons' } })))
      .toBe('your hardest hits reach about 100; it needs 350. Even at Strength 120, the Big Sword reaches only about 300. A Dragon Sword (needs Attack 80) gets there at Strength 95: drops from Dragons');
    expect(blocked(reach({ level: null, hardest: 300, attack: null, stronger: { weapon: 'Dragon Sword', attack: null, level: null, hardest: 330, needs: null, how: 'Drops from Dragons' } })))
      .toBe('your hardest hits reach about 100; it needs 350. Even at Strength 120, the Big Sword reaches only about 300, and the strongest weapon you could get, a Dragon Sword, about 330: it needs stronger armour and bonuses as well');
    // A task of another stance or damage keeps the plain message.
    expect(combatTaskTime(reach({}), 'CombatSingleHitDamage', { ...task, MinDamage: 400 }, 1)!.blocked).toBe('your hardest hits reach about 100; it needs 400');
  });

  it('times single hits with a weapon you own that lands them more often, for those tasks only', () => {
    const sword: LoadoutSuggestion = {
      kind: 'hit', need: '150', style: 'Melee', item: 'MelvorBase:BigSword', name: 'Big Sword', owned: true, how: 'In your bank', hours: 0,
      base: 'Live: Melee', loadout: 'Live: Melee with Big Sword', reference: 'Golbin', killsPerHour: 80, baseKillsPerHour: 0, perHour: 60, basePerHour: 0, stance: 'Slash', attack: 'Lash',
    };
    const withSword: CombatRates = {
      ...rates,
      fights: [...rates.fights, fight(0, 'Live: Melee with Big Sword', 'Melee', 'Slash', {
        killsPerHour: 80, suggested: true, hit: { low: 0, high: 100, multiplier: 1, crit: 0, critMultiplier: 1.5, attacks: [{ name: null, share: 0.8, low: 0, high: 100 }, { name: 'Lash', share: 0.2, low: 100, high: 200 }] },
      })],
      suggestions: [sword],
    };
    // The own Slash fight lands 90+ on 10% of 600 hits an hour; the sword on 0.8 × 10% + 20% of them, less those
    // that land when the enemy has under 90 hitpoints left.
    const time = combatTaskTime(withSword, 'CombatSingleHitDamage', { MinDamage: 90, Conditions: [stance('Slash')] }, 168)!;
    expect(time.note).toBe('Golbin, Live: Melee with Big Sword, Slash');
    expect(time.seconds).toBeCloseTo(3600 / withHpLeft(withSword.fights.at(-1)!, rates.enemies[0], 90), 6);
    // Kill tasks keep your own loadouts.
    expect(combatTaskTime(withSword, 'CombatKillEnemy', { Conditions: [level(1, 19), stance('Slash')] }, 150)!.note).toBe('Golbin, Live: Melee, Slash');
  });

  it('counts a big hit only while the enemy has that many hitpoints left', () => {
    // 4 hits a kill on a 120 HP enemy, about 30 each: the first 3 land with 50 or more HP left.
    const slash = rates.fights[1];
    expect(withHpLeft(slash, { ...rates.enemies[0], hp: 120 }, 50)).toBeCloseTo(0.75);
    expect(withHpLeft(slash, { ...rates.enemies[0], hp: 1000 }, 50)).toBe(1);
    expect(withHpLeft(slash, { ...rates.enemies[0], hp: 40 }, 50)).toBe(0);
    const frail: CombatRates = { ...rates, enemies: rates.enemies.map((facts) => ({ ...facts, hp: 40 })) };
    expect(combatTaskTime(frail, 'CombatSingleHitDamage', { MinDamage: 50, Conditions: [level(1, 19)] }, 1)!.blocked)
      .toBe('a hit counts only up to the hitpoints the enemy has left, and none you can fight here has 50');
  });

  it('trains combat levels on the best safe fight in an open area', () => {
    expect(combatXpRate(rates, 'Attack')).toEqual({ xpPerHour: 4000, name: 'Golbin, Live: Melee' });
    expect(combatXpRate(rates, 'Strength')?.xpPerHour).toBe(3000);
    // The only Magic fight is not safe.
    expect(combatXpRate(rates, 'Magic')).toBeNull();
  });

  it('times a stance your loadouts lack with a suggested weapon, and only when they cannot do the task', () => {
    const suggestion = (owned: boolean): LoadoutSuggestion => ({
      kind: 'stance', need: 'Crush', style: 'Melee', item: 'MelvorBase:Mallet', name: 'Mallet', owned, how: owned ? 'In your bank' : 'Buy it from the shop for 500 GP',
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

  it('times prayer-cost tasks with prayers you can switch to, and names the Prayer level for costs out of reach', () => {
    const prayer = (min: number) => ({ Type: 'MelvorBase:TotalPrayerCostActive', Data: { Component: { Component: 'Prayer' }, MinBaseTotalCost: min } });
    const swap: LoadoutSuggestion = {
      kind: 'prayers', need: '11', style: 'Melee', item: null, name: 'Guidance + Battleharden', owned: true, how: 'Prayers you can use now', hours: 0,
      base: 'Live: Melee', loadout: 'Live: Melee with Guidance + Battleharden', reference: 'Golbin', killsPerHour: 140, baseKillsPerHour: 150,
    };
    const prayers: CombatRates = {
      ...rates,
      fights: [...rates.fights, fight(0, swap.loadout, 'Melee', 'Slash', { prayerCost: 11, evadesPerHour: 200, suggested: true })],
      suggestions: [swap],
      prayerReach: 11,
      prayerTargets: [{ cost: 14, level: 65, prayers: ['Chivalry', 'Deadeye'] }, { cost: 30, level: null, prayers: [] }],
    };
    expect(combatTaskTime(prayers, 'CombatEvadeAttacks', { Conditions: [level(1, 19), prayer(10)] }, 100)).toEqual({
      seconds: 1800, blocked: null, note: 'Golbin, Live: Melee with Guidance + Battleharden, Slash',
    });
    expect(combatTaskTime(prayers, 'CombatEvadeAttacks', { Conditions: [level(1, 19), prayer(14)] }, 100)!.blocked)
      .toBe('needs prayers costing 14 or more in all; the most yours reach together is 11. Prayer level 65 opens Chivalry + Deadeye');
    expect(combatTaskTime(prayers, 'CombatEvadeAttacks', { Conditions: [prayer(30)] }, 100)!.blocked)
      .toBe('needs prayers costing 30 or more in all; the most yours reach together is 11, and no Prayer level alone opens more');
  });

  it('times lifesteal tasks from HP stolen, with a suggested item when no loadout has lifesteal', () => {
    const steal = { Conditions: [level(1, 19)] };
    expect(combatTaskTime(rates, 'CombatStealHitpoints', steal, 500)!.blocked).toBe('none of your loadouts has lifesteal, and no item you can get now gives any');
    const cloak: LoadoutSuggestion = {
      kind: 'lifesteal', need: '0.02', style: 'Melee', item: 'MelvorBase:DireWolfCloak', name: 'Dire Wolf Cloak', owned: false, how: 'Drops from Dire Wolf (1 in 246)',
      hours: 1.5, base: 'Live: Melee', loadout: 'Live: Melee with Dire Wolf Cloak', reference: 'Golbin', killsPerHour: 150, baseKillsPerHour: 150, perHour: 250,
    };
    const withCloak: CombatRates = { ...rates, fights: [...rates.fights, fight(0, cloak.loadout, 'Melee', 'Slash', { stealPerHour: 250, suggested: true })], suggestions: [cloak] };
    expect(combatTaskTime(withCloak, 'CombatStealHitpoints', steal, 500)).toEqual({
      seconds: 7200, blocked: 'get a Dire Wolf Cloak first: drops from Dire Wolf (1 in 246)', note: 'Golbin, Live: Melee with Dire Wolf Cloak, Slash',
    });
  });

  it('times effect tasks from simulated fights, preferring your own loadouts, and says when none applies the effect', () => {
    const stun = { Effect: 'MelvorBase:Stun', Conditions: [style('Player', 'Melee')] };
    const bleed = { CombatEffect: 'MelvorBase:Bleed', Conditions: [level(1, 19)] };
    expect(combatTaskTime(rates, 'CombatApplyEffect', stun, 80)!.blocked).toBe('none of your loadouts applies Stun, and no item you can get now does');
    expect(combatTaskTime(rates, 'CombatDamageDealtByEffect', bleed, 80)!.blocked).toBe('none of your loadouts deals Bleed damage, and no item you can get now does');
    const mantis: LoadoutSuggestion = {
      kind: 'effect', need: 'Bleed', style: 'Melee', item: 'MelvorBase:MantisDefender', name: 'Mantis Defender', owned: true, how: 'In your bank', hours: 0,
      base: 'Live: Melee', loadout: 'Live: Melee with Mantis Defender', reference: 'Golbin', killsPerHour: 140, baseKillsPerHour: 150, perHour: 900, measure: 'damage',
    };
    const effects: CombatRates = {
      ...rates,
      fights: [
        ...rates.fights.map((entry) => (entry.loadout === 'Live: Melee' && entry.stance === 'Slash' && entry.enemy === 0 ? { ...entry, effects: { Stun: { applied: 40, damage: 0 } } } : entry)),
        fight(0, 'Magic', 'Magic', 'Offensive', { effects: { Stun: { applied: 400, damage: 0 } } }),
        fight(0, mantis.loadout, 'Melee', 'Stab', { suggested: true, effects: { Stun: { applied: 90, damage: 0 }, Bleed: { applied: 60, damage: 900 } } }),
      ],
      suggestions: [mantis],
    };
    // The Magic loadout stuns more, but the task asks for Melee; your own Melee loadout beats the suggested item.
    expect(combatTaskTime(effects, 'CombatApplyEffect', stun, 80)).toEqual({ seconds: 7200, blocked: null, note: 'Golbin, Live: Melee, Slash' });
    expect(combatTaskTime(effects, 'CombatDamageDealtByEffect', bleed, 900)).toEqual({ seconds: 3600, blocked: null, note: 'Golbin, Live: Melee with Mantis Defender, Stab' });
  });

  it('times fights in dark areas with light you own as your own loadout, and asks for light you would have to get', () => {
    const light = (owned: boolean, name: string): LoadoutSuggestion => ({
      kind: 'light', need: '46', style: 'Melee', item: null, name, owned, how: owned ? 'In your bank' : 'Glowstone Ring: fish it at Shimmering Depths',
      hours: owned ? 0 : 2, base: 'Live: Melee', loadout: `Live: Melee with ${name}`, reference: 'Wraith', killsPerHour: 50, baseKillsPerHour: 10,
      where: 'Mausoleum', darkness: 54,
    });
    const dark = (owned: boolean, ownFight: boolean): CombatRates => ({
      ...rates,
      enemies: [...rates.enemies, enemy('Wraith', 60, 'Magic', { where: 'Mausoleum' })],
      fights: [
        ...rates.fights,
        ...(ownFight ? [fight(3, 'Live: Melee', 'Melee', 'Stab', { killsPerHour: 10 })] : []),
        fight(3, 'Live: Melee with Rune Lantern', 'Melee', 'Stab', { killsPerHour: 50, suggested: true }),
      ],
      suggestions: [light(owned, 'Rune Lantern')],
    });
    const wraith = { Enemy: 'MelvorBase:Wraith', Conditions: null };
    // A lantern from your bank beats fighting half blind.
    expect(combatTaskTime(dark(true, true), 'CombatKillEnemy', wraith, 100)).toEqual({ seconds: 7200, blocked: null, note: 'Wraith, Live: Melee with Rune Lantern, Stab' });
    // Light you would have to get is used only when your own loadouts cannot fight there at all.
    expect(combatTaskTime(dark(false, true), 'CombatKillEnemy', wraith, 100)!.note).toBe('Wraith, Live: Melee, Stab');
    expect(combatTaskTime(dark(false, false), 'CombatKillEnemy', wraith, 100)).toEqual({
      seconds: 7200, blocked: 'get the light first: Glowstone Ring: fish it at Shimmering Depths', note: 'Wraith, Live: Melee with Rune Lantern, Stab',
    });
  });
});
