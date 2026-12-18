import { existsSync, readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { formatDuration, formatGp, formatRate } from '../components/combat-ui';
import { parseGameData } from '../gamedata/game-data';
import { decodeCompressedSave } from '../save/decoder';
import type { EquipItem } from './data';
import { acquireTimes, analyze, catalog, CombatSession, defaultOptions, detail, overview } from './engine';
import { combatLevel, guildRates } from './guild-rates';
import { costKey, goalKey, questTimes } from './quest-times';
import { adviceTimes, quickestWins, unlockKey } from './advice-times';
import { buildAdvice } from '../gamedata/advisor';
import { listQuests } from '../gamedata/quests';
import type { EnemyFacts } from '../gamedata/combat-tasks';
import { bonusesFor, collectBonuses } from '../gamedata/bonuses';
import { guildPlan } from '../gamedata/skill-setup';
import { goalValue, score, type Estimate } from './estimate';
import { hitChance, resistance, type Derived, type FighterBase } from './fighter';
import { ammoNeeded, setupItems } from './search';
import { simulate } from './simulate';

const fighter = (stance = 'Slash') => ({ stance: { id: stance } }) as unknown as FighterBase;
const stats = (values: Partial<Derived>) => ({
  accuracy: 1, evasion: {}, flatHitChance: 0, power: 0, protection: 0, resistanceMultiplier: 1, triangleResistance: 0, ...values,
}) as Derived;

describe('combat formulas', () => {
  it('works out hit chance from accuracy against evasion', () => {
    expect(hitChance(fighter(), stats({ accuracy: 1000 }), stats({ evasion: { Slash: 500 } }))).toBeCloseTo(0.75);
    expect(hitChance(fighter(), stats({ accuracy: 500 }), stats({ evasion: { Slash: 1000 } }))).toBeCloseTo(0.25);
    expect(hitChance(fighter(), stats({ accuracy: 1000 }), stats({ evasion: { Slash: 1000 } }))).toBeCloseTo(0.5);
    // A flat bonus adds on top and the chance stays within 0 and 1.
    expect(hitChance(fighter(), stats({ accuracy: 1000, flatHitChance: 0.4 }), stats({ evasion: { Slash: 500 } }))).toBe(1);
    // Evasion is per attacking stance.
    expect(hitChance(fighter('Stab'), stats({ accuracy: 1000 }), stats({ evasion: { Slash: 500, Stab: 2000 } }))).toBeCloseTo(0.25);
  });

  it('caps damage resistance at 70% before the combat triangle', () => {
    expect(resistance(stats({ power: 100 }), stats({ protection: 100 }))).toBeCloseTo(0.5);
    expect(resistance(stats({ power: 0 }), stats({ protection: 0 }))).toBe(0);
    expect(resistance(stats({ power: 10 }), stats({ protection: 10_000 }))).toBeCloseTo(0.7);
    expect(resistance(stats({ power: 100 }), stats({ protection: 100, resistanceMultiplier: 1.2 }))).toBeCloseTo(0.6);
    expect(resistance(stats({ power: 10 }), stats({ protection: 10_000, triangleResistance: 0.25 }))).toBeCloseTo(0.875);
  });

  it('only asks for ammo when a weapon does not carry its own', () => {
    const bow = { ammoType: null, weapon: { requiredAmmo: 'Arrows' } } as unknown as EquipItem;
    const javelin = { ammoType: 'Javelins', weapon: { requiredAmmo: 'Javelins' } } as unknown as EquipItem;
    const sword = { ammoType: null, weapon: { requiredAmmo: null } } as unknown as EquipItem;
    expect(ammoNeeded(bow)).toBe('Arrows');
    expect(ammoNeeded(javelin)).toBeNull();
    expect(ammoNeeded(sword)).toBeNull();
    expect(ammoNeeded(undefined)).toBeNull();
  });

  it('scores a loadout that could die far below one that cannot', () => {
    const base = { runsPerHour: 10, gpPerHour: 0, xpPerHour: { Attack: 1000, Hitpoints: 300 }, foodPerHour: 0, prayerPointsPerHour: 0, problems: [] as string[] };
    const safe = { ...base, safe: true } as unknown as Estimate;
    const risky = { ...base, runsPerHour: 100, safe: false } as unknown as Estimate;
    expect(score(safe, { kind: 'runs' })).toBeGreaterThan(score(risky, { kind: 'runs' }));
    expect(goalValue(safe, { kind: 'xp', skill: 'All' })).toBe(1300);
    expect(goalValue(safe, { kind: 'xp', skill: 'Attack' })).toBe(1000);
    // With food to save, a loadout that eats less wins a close race.
    const hungry = { ...safe, runsPerHour: 10.2, foodPerHour: 300 } as Estimate;
    expect(score(safe, { kind: 'runs' }, 'food')).toBeGreaterThan(score(hungry, { kind: 'runs' }, 'food'));
    expect(score(hungry, { kind: 'runs' }, 'fastest')).toBeGreaterThan(score(safe, { kind: 'runs' }, 'fastest'));
  });

  it('formats rates, gold and durations for the page', () => {
    expect(formatRate(17.29)).toBe('17.3');
    expect(formatRate(3.104)).toBe('3.10');
    expect(formatRate(420.4)).toBe('420');
    expect(formatGp(36_400)).toBe('36.4k');
    expect(formatGp(-291_000)).toBe('-291k');
    expect(formatGp(1_250_000)).toBe('1.25M');
    expect(formatDuration(0.5)).toBe('30 min');
    expect(formatDuration(null)).toBe('—');
  });
});

const savePaths = (process.env.MELVOR_PLANNER_TEST_SAVES ?? '').split(':').filter((path) => path && existsSync(path));
const dataPath = process.env.MELVOR_PLANNER_TEST_GAME_DATA;
describe.runIf(savePaths.length > 0 && dataPath && existsSync(dataPath))('combat simulator on real saves', () => {
  it.each(savePaths)('searches, simulates and explains fights for %s', async (path) => {
    const save = await decodeCompressedSave(new Uint8Array(readFileSync(path)), async (bytes) =>
      new Uint8Array(zlib.brotliDecompressSync(bytes, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })));
    const session = new CombatSession(parseGameData(new Uint8Array(readFileSync(dataPath!))), save);
    const names = catalog(session);
    expect(names.enemies.length).toBeGreaterThan(50);
    expect(names.dungeons.length).toBeGreaterThan(5);

    const enemy = names.enemies.find((entry) => entry.unlocked)!;
    const dungeon = names.dungeons.find((entry) => entry.unlocked) ?? names.dungeons[0];
    for (const target of [{ kind: 'enemy' as const, id: enemy.id }, { kind: 'dungeon' as const, id: dungeon.id }]) {
      const result = analyze(session, target, defaultOptions());
      expect(result.ms).toBeLessThan(30_000);
      expect(result.cards[0].key).toBe('live');
      const owned = result.cards.find((card) => card.key === 'owned')!;
      const bis = result.cards.find((card) => card.key === 'bis')!;
      expect(owned).toBeDefined();
      expect(bis).toBeDefined();
      for (const card of result.cards) {
        expect(Number.isFinite(card.value)).toBe(true);
        for (const item of setupItems(card.setup)) expect(names.names[item], `${item} has a name`).toBeTruthy();
      }
      // Best from your bank only uses what is in the bank; best in slot does at least as well by its own measure.
      const bankItems = [...Object.values(owned.setup.equipment), owned.setup.potion, ...owned.setup.utilities, owned.setup.food].filter((id): id is string => Boolean(id));
      for (const item of bankItems) expect(names.owned[item] ?? 0, `${item} is owned`).toBeGreaterThan(0);
      if (owned.estimate.safe && owned.estimate.problems.length === 0) {
        expect(bis.estimate.problems).toEqual([]);
        expect(goalValue(bis.estimate, { kind: 'runs' })).toBeGreaterThanOrEqual(goalValue(owned.estimate, { kind: 'runs' }) * 0.95);
      }
      expect(result.detail.pieces.length).toBeGreaterThan(0);
      // The next gear by level: each step needs levels you don't have yet, at most pathLevels ahead, adds to the
      // fight at those levels, and beats the step before it in its slot.
      const bySlot = new Map<string, typeof result.improve.path>();
      for (const step of result.improve.path) {
        expect(step.needs.length).toBeGreaterThan(0);
        for (const need of step.needs) {
          expect(need.level).toBeGreaterThan(names.levels[need.skill] ?? 1);
          expect(need.level - (names.levels[need.skill] ?? 1)).toBeLessThanOrEqual(result.improve.pathLevels);
        }
        expect(step.gain).toBeGreaterThan(0);
        expect(names.names[step.item], `${step.item} has a name`).toBeTruthy();
        const before = bySlot.get(step.slot) ?? [];
        if (before.length > 0) {
          expect(step.previous).toBe(before.at(-1)!.item);
          expect(step.overPrevious).toBeGreaterThan(0);
        } else expect(step.previous).toBeNull();
        bySlot.set(step.slot, [...before, step]);
      }

      // "Try a swap" puts the chosen item in and simulates it.
      const weapons = result.detail.choices.find((choice) => choice.id === 'Weapon');
      const other = weapons?.options.find((option) => option.choice && option.choice !== weapons.current);
      if (other?.choice) {
        const swapped = detail(session, target, defaultOptions(), 'swap', result.detail.setup, 'owned', { id: 'Weapon', choice: other.choice });
        expect(swapped.setup.equipment.Weapon).toBe(other.choice);
        expect(swapped.sim.runs + swapped.sim.problems.length).toBeGreaterThan(0);
      }
    }

    // The same fight simulated twice with the same seed comes out the same.
    const found = session.encounter({ kind: 'enemy', id: enemy.id })!;
    const context = session.fightContext(found.area, false);
    const first = simulate(context, session.profile.live, found.encounter, { maxMs: 600_000, seed: 7 });
    const second = simulate(context, session.profile.live, found.encounter, { maxMs: 600_000, seed: 7 });
    expect(second.kills).toBe(first.kills);
    expect(second.damageTakenPerHour).toBe(first.damageTakenPerHour);

    const rows = overview(session, 'dungeons', defaultOptions());
    expect(rows).toHaveLength(names.dungeons.length);
    expect(overview(session, 'slayer', defaultOptions())).toHaveLength(Object.keys(session.profile.slayerTasks).length);
  }, 180_000);

  it.each(savePaths)('times every source of an item for %s', async (path) => {
    const save = await decodeCompressedSave(new Uint8Array(readFileSync(path)), async (bytes) =>
      new Uint8Array(zlib.brotliDecompressSync(bytes, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })));
    const session = new CombatSession(parseGameData(new Uint8Array(readFileSync(dataPath!))), save);
    const items = ['NormalLog', 'IronOre', 'RawShrimp', 'BirdNest', 'Feathers', 'AdamantArrows', 'ArenaRewardToken', 'MagicBow'];
    const times = acquireTimes(session, items);
    const more = acquireTimes(session, items, 100);
    for (const item of items) {
      const timing = times[item];
      expect(timing.sources.length, item).toBeGreaterThan(0);
      expect(new Set(timing.sources.map((source) => source.key)).size, `${item} keys are unique`).toBe(timing.sources.length);
      // The quickest way to one more is the quickest of the sources.
      const open = timing.sources.filter((source) => source.hours !== null && source.status !== 'locked').map((source) => source.hours!);
      expect(timing.next.hours, item).toBe(open.length > 0 ? Math.min(...open) : null);
      // A hundred never take less than one, from any source.
      more[item].sources.forEach((source, i) => {
        if (source.hours !== null && timing.sources[i].hours !== null) expect(source.hours, `${item} ${source.key}`).toBeGreaterThanOrEqual(timing.sources[i].hours!);
      });
    }
    // Gathering uses the skill models: a normal tree gives logs at the woodcutting rate, not one per three seconds.
    const tree = times.NormalLog.sources.find((source) => source.key === 'WoodcuttingRecipe:NormalTree:')!;
    const rate = session.actionRate('WoodcuttingRecipe', 'NormalTree', 'Woodcutting')!;
    expect(rate.product).toBe('NormalLog');
    expect(tree.hours).toBeCloseTo(1 / rate.products);
  }, 120_000);

  it.each(savePaths)('times the quests still to do for %s', async (path) => {
    const save = await decodeCompressedSave(new Uint8Array(readFileSync(path)), async (bytes) =>
      new Uint8Array(zlib.brotliDecompressSync(bytes, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })));
    const session = new CombatSession(parseGameData(new Uint8Array(readFileSync(dataPath!))), save);
    const times = questTimes(session);
    const quests = listQuests(session.gameData, session.context);
    const left = quests.filter((quest) => quest.status !== 'complete' && quest.status !== 'finished');
    expect(Object.keys(times).sort()).toEqual(left.map((quest) => quest.id).sort());
    let timedParts = 0;
    for (const quest of left) {
      const timing = times[quest.id];
      const parts = Object.values(timing.parts);
      expect(timing.timed + timing.locked + timing.untimed, quest.name).toBe(parts.length);
      expect(timing.hours, quest.name).toBeCloseTo(parts.filter((part) => !part.locked && part.hours !== null).reduce((sum, part) => sum + part.hours!, 0), 6);
      timedParts += timing.timed;
      // Every part is an unfinished goal or a hand-in the bank falls short of, on a step not yet done.
      for (const step of quest.steps) {
        for (const task of step.tasks) {
          for (const goal of task.goals) {
            const part = timing.parts[goalKey(step.id, task.id, goal.id)];
            expect(!!part, `${quest.name} ${goal.label}`).toBe(step.status !== 'done' && !goal.complete && goal.progress < goal.max);
            if (part && part.hours !== null && goal.goal.Type === 'MelvorBase:CombatKillEnemy' && goal.target) {
              const perHour = session.rate('enemy', goal.target.ref.replace('MelvorBase:', ''));
              expect(part.hours).toBeCloseTo((goal.max - goal.progress) / perHour, 6);
            }
          }
          for (const cost of task.costs) if (timing.parts[costKey(step.id, task.id, cost.item)]) expect(cost.banked).toBeLessThan(cost.quantity);
        }
      }
    }
    if (left.length > 0) expect(timedParts, 'some quest part is timed').toBeGreaterThan(0);
  }, 120_000);

  it.each(savePaths)('times the Next steps for %s', async (path) => {
    const save = await decodeCompressedSave(new Uint8Array(readFileSync(path)), async (bytes) =>
      new Uint8Array(zlib.brotliDecompressSync(bytes, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })));
    const session = new CombatSession(parseGameData(new Uint8Array(readFileSync(dataPath!))), save);
    const advice = buildAdvice(session.gameData, session.context);
    const fast = adviceTimes(session, null);
    const full = adviceTimes(session, guildRates(session));
    expect([fast.combat, full.combat]).toEqual([false, true]);
    expect(Object.keys(full.items).sort()).toEqual(advice.newItems.map((item) => item.id).sort());
    expect(full.guilds.map((guild) => guild.entity).sort()).toEqual(advice.guilds.map((guild) => guild.guild.entity).sort());
    for (const near of advice.nearUnlocks) {
      const timing = full.unlocks[unlockKey(near.entry)];
      expect(timing.blockers, near.entry.name).toHaveLength(near.blockers.length);
      const open = timing.blockers.every((part) => part.hours !== null && !part.locked);
      expect(timing.hours === null, near.entry.name).toBe(!open);
      if (open) expect(timing.hours!).toBeCloseTo(timing.blockers.reduce((sum, part) => sum + part.hours!, 0), 6);
      for (const [index, part] of timing.blockers.entries()) {
        if (part.hours !== null) expect(part.hours, near.blockers[index].action).toBeGreaterThanOrEqual(0);
        // Fights only time combat levels once the loadouts' rates are in.
        if (fast.unlocks[unlockKey(near.entry)].blockers[index].how.startsWith('Timing fights')) expect(part.how.startsWith('Timing fights')).toBe(false);
      }
    }
    const wins = quickestWins(advice, full);
    expect(wins.length).toBeLessThanOrEqual(6);
    for (let index = 1; index < wins.length; index++) expect(wins[index].hours).toBeGreaterThanOrEqual(wins[index - 1].hours);
    for (const kind of ['quest', 'guild', 'unlock'] as const) expect(wins.filter((win) => win.kind === kind).length).toBeLessThanOrEqual(kind === 'unlock' ? 3 : 2);
  }, 180_000);

  it.each(savePaths)('times combat guild tasks with your own loadouts for %s', async (path) => {
    const save = await decodeCompressedSave(new Uint8Array(readFileSync(path)), async (bytes) =>
      new Uint8Array(zlib.brotliDecompressSync(bytes, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })));
    const session = new CombatSession(parseGameData(new Uint8Array(readFileSync(dataPath!))), save);
    // Combat level is the enemy's style's level ratios, rounded down: the first golbins are level 1.
    expect(combatLevel(session.data, session.data.enemies.get('Golbin')!)).toBe(1);
    const rates = guildRates(session);
    expect(rates.enemies.length).toBeGreaterThan(100);
    expect(rates.loadouts[0].title).toMatch(/^Live/);
    for (const entry of rates.fights) {
      expect(rates.enemies[entry.enemy], 'fight points at an enemy').toBeDefined();
      expect(entry.killMs).toBeGreaterThan(0);
    }
    // A weapon is suggested only for a stance none of the loadouts has, goes into the loadout of its style, and
    // is one you could use now. Prayers are suggested only for a cost no loadout reaches, from prayers you can
    // use, in the slots you have; a lifesteal item only when no loadout steals HP.
    for (const change of rates.suggestions) {
      expect(rates.fights.some((entry) => entry.suggested && entry.loadout === change.loadout), `${change.loadout} is fought`).toBe(true);
      expect(rates.loadouts.find((loadout) => loadout.title === change.base)?.style).toBe(change.style);
      if (change.kind === 'stance') {
        expect(rates.loadouts.some((loadout) => loadout.stances.includes(change.need))).toBe(false);
        const item = session.data.equipment.get(change.item!)!;
        expect(session.data.weaponTypes.get(item.weapon!.type)).toContain(change.need);
        expect(Object.entries(item.requirements.levels).every(([skill, need]) => (session.profile.levels[skill] ?? 1) >= need)).toBe(true);
        expect(rates.fights.some((entry) => entry.suggested && entry.loadout === change.loadout && entry.stance === change.need)).toBe(true);
      } else if (change.kind === 'prayers') {
        expect(Number(change.need)).toBeLessThanOrEqual(rates.prayerReach);
        expect(rates.loadouts.every((loadout) => loadout.prayerCost < Number(change.need))).toBe(true);
        expect(rates.fights.find((entry) => entry.loadout === change.loadout)?.prayerCost).toBe(Number(change.need));
      } else if (change.kind === 'light') {
        // Light only where some area is darker than the loadout's light, with more light than it has, fought only
        // in dark areas, and able to hit where it was made for.
        expect(change.darkness).toBeGreaterThan(0);
        expect(Number(change.need)).toBeGreaterThan(0);
        expect(change.killsPerHour).toBeGreaterThan(change.baseKillsPerHour);
        const area = [...session.data.areas.values()].find((entry) => entry.name === change.where)!;
        expect(area.darkness).toBe(change.darkness);
        const darkEnemies = new Set([...session.data.areas.values()].filter((entry) => entry.darkness > 0)
          .flatMap((entry) => [...entry.enemies, ...entry.waves.flatMap((wave) => wave.enemies.map((member) => member.enemy))]));
        for (const entry of rates.fights.filter((fight) => fight.loadout === change.loadout)) expect(darkEnemies.has(rates.enemies[entry.enemy].id)).toBe(true);
      } else if (change.kind === 'hit') {
        // A weapon you own, for single hits in a stance, that lands them more often than your loadouts do.
        expect(change.owned).toBe(true);
        expect(session.profile.owned[change.item!] ?? 0).toBeGreaterThan(0);
        expect(change.perHour).toBeGreaterThan((change.basePerHour ?? 0) * 1.1);
        expect(rates.fights.some((entry) => entry.loadout === change.loadout && entry.stance === change.stance)).toBe(true);
      } else if (change.kind === 'lifesteal') {
        expect(rates.fights.some((entry) => !entry.suggested && entry.stealPerHour > 0)).toBe(false);
        expect(Number(change.need)).toBeGreaterThan(0);
        expect(change.perHour).toBeGreaterThan(0);
      } else {
        // An item for an effect none of your loadouts of that style puts on enemies: its fights were simulated.
        const effect = [...session.data.effects.values()].find((def) => def.name === change.need)!.id;
        expect(change.perHour).toBeGreaterThan(0);
        expect(rates.fights.some((entry) => entry.loadout === change.loadout && (entry.effects?.[effect]?.[change.measure!] ?? 0) > 0)).toBe(true);
      }
    }
    // Effect counts come from simulated fights, and only appear on fights of loadouts that can apply the effect.
    for (const entry of rates.fights.filter((fight) => fight.effects)) {
      for (const counts of Object.values(entry.effects!)) expect(counts.applied >= 0 && counts.damage >= 0).toBe(true);
    }
    // Ward tasks count only what an enemy's ward soaks up, so only warded enemies in open areas have a rate.
    for (const entry of rates.fights) {
      const facts = rates.enemies[entry.enemy];
      if (!(facts.ward > 0) || !facts.inArea) expect(entry.wardPerHour).toBe(0);
    }
    // Armour (which breaks only to a hit that gets through it with its value left over) and ward (which soaks the
    // share of it left) are estimated close to what the simulator, which follows the game's rules, finds.
    const own = new Map(session.ownLoadouts().map((entry) => [entry.title, entry.setup]));
    for (const has of [(facts: EnemyFacts) => facts.armour > 0, (facts: EnemyFacts) => facts.ward > 0]) {
      const fight = rates.fights.filter((entry) => !entry.suggested && entry.safe && rates.enemies[entry.enemy].inArea && has(rates.enemies[entry.enemy]))
        .sort((a, b) => b.killsPerHour - a.killsPerHour)[0];
      if (!fight) continue;
      const enemy = session.data.enemies.get(rates.enemies[fight.enemy].id)!;
      const sim = simulate(session.fightContext(session.areaFor(enemy.id)!, false), { ...own.get(fight.loadout)!, stance: fight.stance },
        { kind: 'enemy', enemy }, { maxMs: 3_600_000, seed: 3 });
      expect(fight.killsPerHour / sim.killsPerHour, `${enemy.name} kills`).toBeGreaterThan(0.7);
      expect(fight.killsPerHour / sim.killsPerHour, `${enemy.name} kills`).toBeLessThan(1.3);
      if (fight.wardPerHour > 0) {
        expect(fight.wardPerHour / sim.wardNegatedPerHour, `${enemy.name} ward`).toBeGreaterThan(0.7);
        expect(fight.wardPerHour / sim.wardNegatedPerHour, `${enemy.name} ward`).toBeLessThan(1.3);
      }
    }
    for (const target of rates.prayerTargets) expect(target.cost).toBeGreaterThan(rates.prayerReach);
    // The rates cross to the page as plain data.
    expect(structuredClone(rates)).toEqual(rates);
    const all = collectBonuses(session.context);
    const plan = guildPlan(session.context, 'MelvorBase:Attack', bonusesFor(all, 'MelvorBase:Attack'), rates);
    if (plan && plan.tasks.length > 0 && rates.fights.some((entry) => entry.safe)) {
      expect(plan.tasks.some((task) => task.combat && task.seconds !== null)).toBe(true);
    }
  }, 180_000);
});
