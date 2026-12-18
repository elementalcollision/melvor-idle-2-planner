// Fight rates for the Mastery Guild's combat tasks: every enemy, fought with each of the player's own loadouts in
// each stance its weapon allows. Enemies only fought in dungeons are counted by dungeon runs. Unsafe fights are
// kept, marked, so a task can show what it would take. Where tasks ask for something none of the loadouts has,
// a change is tried: a weapon for a missing stance, prayers that reach a prayer cost, an item that gives
// lifesteal or puts an effect on enemies. Effects are counted by simulating the fights likeliest to be quickest.
// Runs in the combat worker; gamedata/combat-tasks.ts turns the rates into times.

import {
  chanceAtLeast, hardestHit, MAX_COMBAT_LEVEL, singleHitTarget, withHpLeft,
  type CombatRates, type EnemyFacts, type FightRate, type HitReach, type HitSpread, type LoadoutSuggestion, type PrayerCostTarget,
} from '../gamedata/combat-tasks.ts';
import type { GameDataPackage } from '../gamedata/game-data.ts';
import type { AreaDef, AttackDef, CombatData, EffectApplication, EnemyDef, EquipItem, PrayerDef } from './data.ts';
import type { CombatSession } from './engine.ts';
import { estimate, estimateKill, throughWard } from './estimate.ts';
import {
  buildFight, damageTakenFromAttacks, derive, hitChance, isImmune, resistance, resolveStance,
  type BuiltFight, type Derived, type FightContext, type FighterBase, type Setup,
} from './fighter.ts';
import { ammoNeeded, cloneSetup, levelsMet, setupKey, styleOf, totalStats, weaponStyle } from './search.ts';
import { simulate } from './simulate.ts';

/** A weapon you would have to get counts as quick to get within this many hours. */
const QUICK_HOURS = 8;
/** Fight time simulated to count effects on one fight. */
const EFFECT_SIM_MS = 10 * 60 * 1000;

/** A fighter's combat level: its style's level ratios, rounded down (Hitpoints and Prayer do not count). */
export function combatLevel(data: CombatData, enemy: EnemyDef): number {
  const style = data.styles.get(data.stances.get(enemy.stance)?.style ?? 'Melee');
  return Math.floor((style?.combatLevel ?? []).reduce((sum, { level, ratio }) => sum + (enemy.levels[level] ?? 1) * ratio, 0) + 1e-9);
}

/** Attacks a fighter makes per turn that the other side can dodge, and how many land. */
function dodgeable(attacker: FighterBase, a: Derived, defender: Derived): { attempts: number; landed: number } {
  if (isImmune(attacker, defender)) return { attempts: 0, landed: 0 };
  const chance = hitChance(attacker, a, defender);
  const specialShare = Math.min(1, attacker.specials.reduce((sum, special) => sum + special.chance, 0));
  const options = [...attacker.specials.map((special) => ({ attack: special.attack, weight: special.chance })), { attack: attacker.normal, weight: 1 - specialShare }];
  let attempts = 0;
  for (const { attack, weight } of options) {
    if (weight <= 0 || !attack.avoidable) continue;
    attempts += weight * attack.hits.reduce((sum, group) => sum + group.count, 0);
  }
  return { attempts, landed: attempts * chance };
}

/** The damage range of one hit of these attack parts, as the game rolls it (hitpoint-based parts left out). */
function partsRange(parts: AttackDef['hits'][number]['damage'], p: Derived): { low: number; high: number } {
  let low = 0;
  let high = 0;
  for (const part of parts) {
    if (part.character === 'Target') continue;
    if (part.formula === 'NormalDamage') {
      const from = Math.trunc(p.minHit * part.percent);
      low += from;
      high += Math.max(from, Math.trunc(p.maxHit * part.percent));
    } else if (part.formula === 'MaxHit') {
      low += Math.trunc(p.maxHit * part.percent);
      high += Math.trunc(p.maxHit * part.percent);
    } else if (part.formula === 'Fixed') {
      low += part.fixed;
      high += part.fixed;
    }
  }
  return { low, high };
}

/**
 * The spread of one landed hit, with crits, resistance and damage taken (armour left out). Special attacks take
 * their share of landed hits, each hit of a special with its own range: a special that hits for twice your max
 * hit is often the only way to the biggest single-hit tasks.
 */
function hitSpread(built: BuiltFight, p: Derived, e: Derived): HitSpread {
  const multiplier = (1 + e.damageTaken + damageTakenFromAttacks(built.player, e)) * (1 - resistance(p, e)) * (1 - e.negation);
  const spread: HitSpread = { low: p.minHit, high: p.maxHit, multiplier, crit: p.crit, critMultiplier: p.critMultiplier };
  if (built.player.specials.length === 0) return spread;
  const specialShare = Math.min(1, built.player.specials.reduce((sum, special) => sum + special.chance, 0));
  const options = [...built.player.specials.map((special) => ({ attack: special.attack, weight: special.chance, name: special.attack.name as string | null })),
    { attack: built.player.normal, weight: 1 - specialShare, name: null }];
  const attacks: NonNullable<HitSpread['attacks']> = [];
  let total = 0;
  for (const { attack, weight, name } of options) {
    if (weight <= 0) continue;
    for (const group of attack.hits) {
      const share = weight * group.count;
      total += share;
      attacks.push({ name, share, ...partsRange(group.damage, p) });
    }
  }
  if (total <= 0) return spread;
  for (const attack of attacks) attack.share /= total;
  return { ...spread, attacks };
}

function dungeonFor(data: CombatData, enemy: string): AreaDef | null {
  for (const area of data.areas.values()) {
    if (area.kind === 'dungeon' && area.waves.some((wave) => wave.enemies.some((entry) => entry.enemy === enemy))) return area;
  }
  return null;
}

/** A loadout with another weapon in, in one stance: two-handers clear the off-hand, and ammo follows the weapon. */
function withWeapon(session: CombatSession, base: Setup, weapon: EquipItem, stance: string): Setup | null {
  const data = session.data;
  const next = cloneSetup(base);
  next.equipment.Weapon = weapon.id;
  for (const slot of weapon.occupies) if (slot !== 'Weapon') delete next.equipment[slot];
  const required = ammoNeeded(weapon);
  const ammo = next.equipment.Ammo ? data.equipment.get(next.equipment.Ammo) : undefined;
  if (required && ammo?.ammoType !== required) {
    const owned = [...data.equipment.values()].filter((item) => item.ammoType === required && (session.profile.owned[item.id] ?? 0) > 0
      && levelsMet(item.requirements, session.profile.levels));
    const strongest = owned.sort((a, b) => totalStats(b) - totalStats(a))[0];
    if (!strongest) return null;
    next.equipment.Ammo = strongest.id;
  } else if (!required && ammo?.ammoType) {
    delete next.equipment.Ammo;
  }
  next.stance = stance;
  return next;
}

/** An enemy and where it is fought; `perRun` is how many come in one run of its dungeon. */
interface Target { enemy: EnemyDef; area: AreaDef; inArea: boolean; context: FightContext; perRun: number }

export function guildRates(session: CombatSession): CombatRates {
  const data = session.data;
  const own = session.ownLoadouts();
  const setups: { title: string; setup: Setup }[] = [];
  const seen = new Set<string>();
  for (const { title, setup } of own) {
    for (const stance of resolveStance(data, setup).options) {
      const variant = { ...setup, stance };
      const key = setupKey(variant);
      if (seen.has(key)) continue;
      seen.add(key);
      setups.push({ title, setup: variant });
    }
  }
  const loadouts = own.map(({ title, setup }) => {
    const { stance, options } = resolveStance(data, setup);
    return { title, style: stance.style, stances: options, prayerCost: setup.prayers.reduce((sum, id) => sum + (data.prayers.get(id)?.cost ?? 0), 0) };
  });
  // Weapons that fight in each stance, for tasks that ask for one none of the loadouts has. The bare-handed
  // and default types are left out.
  const stanceWeapons: Record<string, string[]> = {};
  for (const type of session.gameData.Objects.WeaponType ?? []) {
    if (['Melee', 'Accurate', 'Magic'].includes(type.Id)) continue;
    for (const stance of data.weaponTypes.get(type.Id) ?? []) (stanceWeapons[stance] ??= []).push(typeof type.DisplayName === 'string' ? type.DisplayName : type.Id);
  }
  const inAreas = new Set([...data.areas.values()].filter((area) => area.kind === 'area').flatMap((area) => area.enemies));
  // Dungeon runs per hour by setup, for enemies only fought in dungeons.
  const runs = new Map<string, { runsPerHour: number; safe: boolean }>();
  const dungeonRuns = (dungeon: AreaDef, setup: Setup) => {
    const key = `${dungeon.id}|${setupKey(setup)}`;
    let found = runs.get(key);
    if (!found) {
      const result = estimate(session.fightContext(dungeon, false), setup, { kind: 'dungeon', dungeon });
      found = { runsPerHour: result.problems.length === 0 ? result.runsPerHour : 0, safe: result.safe && result.problems.length === 0 };
      runs.set(key, found);
    }
    return found;
  };

  // Every enemy once: where it is fought, and what a task can ask about it.
  const targets: Target[] = [];
  const enemies: EnemyFacts[] = [];
  for (const enemy of data.enemies.values()) {
    const inArea = inAreas.has(enemy.id);
    const area = inArea ? session.areaFor(enemy.id) : dungeonFor(data, enemy.id);
    if (!area) continue;
    const context = session.fightContext(area, false);
    const e = derive(buildFight(context, setups[0].setup, enemy).enemy, data);
    targets.push({ enemy, area, inArea, context, perRun: inArea ? 0 : data.dungeonLineup(area).filter((entry) => entry.enemy === enemy.id).reduce((sum, entry) => sum + entry.count, 0) });
    enemies.push({
      id: enemy.id, name: enemy.name, level: combatLevel(data, enemy), style: data.stances.get(enemy.stance)?.style ?? 'Melee',
      armour: e.armour, ward: e.maxWard, hp: e.maxHp, inArea,
      unlocked: session.unlocked(area.requirements) && session.unlocked(enemy.requirements), where: area.name, problem: null,
    });
  }

  const fight = (index: number, title: string, setup: Setup): FightRate | string => {
    const { enemy, area, inArea, context, perRun } = targets[index];
    const built = buildFight(context, setup, enemy);
    const p = derive(built.player, data);
    const e = derive(built.enemy, data);
    const kill = estimateKill(context, setup, enemy, built);
    if (!Number.isFinite(kill.killMs) || kill.problems.length > 0) return kill.problems[0] ?? 'Your attacks cannot damage it.';
    const result = estimate(context, setup, { kind: 'enemy', enemy });
    if (result.problems.length > 0) return result.problems[0];
    const dungeon = inArea ? null : dungeonRuns(area, setup);
    const killsPerHour = dungeon ? dungeon.runsPerHour * perRun : result.killsPerHour;
    const theirs = dodgeable(built.enemy, e, p);
    const mine = dodgeable(built.player, p, e);
    const turns = (paidOn: string) => (paidOn === 'Enemy' ? result.enemyTurnsPerHour : result.playerTurnsPerHour);
    const landedPerHour = inArea ? result.playerTurnsPerHour * mine.landed : 0;
    const hit = hitSpread(built, p, e);
    const hitsPerKill = killsPerHour > 0 ? landedPerHour / killsPerHour : 0;
    // Lifesteal heals at least 1 for each hit that deals damage (the game rounds down, then raises to 1), and
    // only what you had lost, so no more than the damage you take.
    const perHit = hitsPerKill > 0 ? e.maxHp / hitsPerKill : 0;
    const stealPerHour = inArea && p.lifesteal > 0 && perHit > 0
      ? Math.min(landedPerHour * (1 - e.negation) * Math.max(1, p.lifesteal * perHit - 0.5), result.damagePerHour) : 0;
    const prayerPerHour = setup.prayers.reduce((sum, id) => {
      const prayer = data.prayers.get(id);
      return sum + (prayer ? prayer.cost * turns(prayer.paidOn) : 0);
    }, 0);
    return {
      enemy: index,
      loadout: title,
      style: built.player.stance.style,
      stance: built.player.stance.id,
      safe: dungeon ? dungeon.safe : result.safe,
      prayerCost: setup.prayers.reduce((sum, id) => sum + (data.prayers.get(id)?.cost ?? 0), 0),
      killMs: kill.killMs,
      killsPerHour,
      damagePerHour: killsPerHour * e.maxHp,
      evadesPerHour: inArea ? Math.max(0, result.enemyTurnsPerHour * (theirs.attempts - theirs.landed)) : 0,
      prayerPerHour: inArea ? prayerPerHour : 0,
      healPerHour: inArea && setup.food ? result.damagePerHour : 0,
      stealPerHour,
      wardPerHour: inArea && e.maxWard > 0 ? killsPerHour * throughWard(kill.averageHit, e.maxHp, e.maxWard, 1 + p.doubleWard).soaked : 0,
      landedPerHour,
      hit,
      xpPerHour: inArea ? result.xpPerHour : {},
    };
  };

  const fights: FightRate[] = [];
  for (const index of targets.keys()) {
    let fought = false;
    for (const { title, setup } of setups) {
      const result = fight(index, title, setup);
      if (typeof result === 'string') enemies[index].problem ??= result;
      else { fights.push(result); fought = true; }
    }
    // A problem only matters when no loadout could fight here.
    if (fought) enemies[index].problem = null;
  }

  // Changes to your loadouts for tasks none of them can do as they are. Each is compared on the toughest open
  // enemy its loadout already beats safely, then every enemy is fought with it, the same way as above.
  const suggestions: LoadoutSuggestion[] = [];
  const levels = session.profile.levels;
  const referenceFor = (title: string) => fights
    .filter((entry) => !entry.suggested && entry.loadout === title && entry.safe && enemies[entry.enemy].inArea && enemies[entry.enemy].unlocked)
    .sort((a, b) => enemies[b.enemy].level - enemies[a.enemy].level || b.killsPerHour - a.killsPerHour)[0];
  const killsAt = (target: Target, setup: Setup) => {
    const result = estimate(target.context, setup, { kind: 'enemy', enemy: target.enemy });
    return result.safe && result.problems.length === 0 && result.killsPerHour > 0 ? result.killsPerHour : 0;
  };
  // Every loadout fought, in each stance, with the changes suggested below added as they are made.
  const fought = [...setups];
  const suggest = (suggestion: LoadoutSuggestion, setup: Setup) => {
    suggestions.push(suggestion);
    fought.push({ title: suggestion.loadout, setup });
    for (const index of targets.keys()) {
      const result = fight(index, suggestion.loadout, setup);
      if (typeof result !== 'string') fights.push({ ...result, suggested: true });
    }
  };
  /** How to get an item: null when it cannot be had now. */
  const getting = (item: EquipItem) => {
    if ((session.profile.owned[item.id] ?? 0) > 0) return { owned: true, hours: 0, how: 'In your bank' };
    if (!levelsMet(item.requirements, levels) || !session.meetsOther(item.id, item.requirements)) return null;
    const got = session.acquirer.get(item.id);
    return got.hours === null ? null : { owned: false, hours: got.hours, how: got.how };
  };

  // Stances none of the loadouts has: the best weapon for each, put into the loadout of its style.
  for (const stance of data.stances.values()) {
    if (!stanceWeapons[stance.id] || loadouts.some((loadout) => loadout.stances.includes(stance.id))) continue;
    const baseIndex = loadouts.findIndex((loadout) => loadout.style === stance.style);
    if (baseIndex < 0) continue;
    const base = own[baseIndex];
    const reference = referenceFor(base.title);
    if (!reference) continue;
    const target = targets[reference.enemy];
    let best: Candidate<EquipItem> | null = null;
    for (const weapon of data.equipment.values()) {
      if (weapon.slot !== 'Weapon' || !(data.weaponTypes.get(weapon.weapon?.type ?? '') ?? []).includes(stance.id)) continue;
      if (!levelsMet(weapon.requirements, levels)) continue;
      const how = getting(weapon);
      const setup = how && withWeapon(session, base.setup, weapon, stance.id);
      const value = setup ? killsAt(target, setup) : 0;
      if (how && setup && value > 0) best = better({ choice: weapon, setup, value, ...how }, best);
    }
    if (!best) continue;
    suggest({
      kind: 'stance', need: stance.id, style: stance.style, item: best.choice.id, name: best.choice.name, owned: best.owned, how: best.how,
      hours: best.hours, base: base.title, loadout: `${base.title} with ${best.choice.name}`, reference: enemies[reference.enemy].name,
      killsPerHour: best.value, baseKillsPerHour: reference.killsPerHour,
    }, best.setup);
  }

  // Prayer costs tasks ask for that your loadouts' prayers fall short of: the prayers you can use that reach each,
  // put into every loadout and chosen by kills. A cost no set of them reaches gets the Prayer level that opens one.
  const prayerPool = [...data.prayers.values()].filter((prayer) => prayer.slotType === 'CombatPrayer'
    && levelsMet(prayer.requirements, levels) && session.meetsOther(prayer.id, prayer.requirements));
  const prayerSlots = combatPrayerSlots(data, levels);
  const prayerReach = mostCost(prayerPool, prayerSlots);
  const prayerTargets: PrayerCostTarget[] = [];
  for (const cost of taskPrayerCosts(session.gameData)) {
    if (loadouts.some((loadout) => loadout.prayerCost >= cost)) continue;
    if (cost > prayerReach) {
      prayerTargets.push({ cost, ...(prayerLevelFor(data, levels, cost) ?? { level: null, prayers: [] }) });
      continue;
    }
    for (const { title, setup } of own) {
      if (suggestions.some((entry) => entry.kind === 'prayers' && entry.base === title && Number(entry.need) >= cost)) continue;
      const reference = referenceFor(title);
      if (!reference) continue;
      const target = targets[reference.enemy];
      let best: (Candidate<PrayerDef[]> & { cost: number }) | null = null;
      for (const set of prayerSets(prayerPool, prayerSlots, cost)) {
        const next = { ...cloneSetup(setup), prayers: set.map((prayer) => prayer.id) };
        const value = killsAt(target, next);
        const total = set.reduce((sum, prayer) => sum + prayer.cost, 0);
        // The faster kills; between equals, the cheaper prayers.
        if (value > 0 && (!best || value > best.value || (value === best.value && total < best.cost))) {
          best = { choice: set, setup: next, value, owned: true, hours: 0, how: 'Prayers you can use now', cost: total };
        }
      }
      if (!best) continue;
      const name = best.choice.map((prayer) => prayer.name).join(' + ');
      suggest({
        kind: 'prayers', need: String(best.cost), style: resolveStance(data, setup).stance.style, item: null, name, owned: true, how: best.how,
        hours: 0, base: title, loadout: `${title} with ${name}`, reference: enemies[reference.enemy].name,
        killsPerHour: best.value, baseKillsPerHour: killsAt(target, setup),
      }, best.setup);
    }
  }

  // Open fights first, then safe ones, when choosing which to look at more closely.
  const rank = (entry: FightRate) => (enemies[entry.enemy].unlocked ? 2 : 0) + (entry.safe ? 1 : 0);
  // Lifesteal: when none of your loadouts has any, the item that steals the most, in whichever loadout it suits.
  // Lifesteal heals at least 1 a hit, so many small hits can steal as much as a few big ones; candidates are
  // compared on the enemy level ranges the lifesteal tasks ask for, each weighted by how much its tasks ask.
  const bands = taskStealBands(session.gameData);
  if (!fights.some((entry) => entry.stealPerHour > 0)) {
    // For each loadout and range, the enemy it lands the most hits on (open and safe first).
    const picks = new Map(own.map(({ title }) => [title, bands.map((band) => fights
      .filter((entry) => !entry.suggested && entry.loadout === title && enemies[entry.enemy].inArea && within(enemies[entry.enemy].level, band.min, band.max))
      .sort((a, b) => rank(b) - rank(a) || b.landedPerHour - a.landedPerHour)[0]?.enemy)]));
    type Tried = Omit<Candidate<EquipItem>, 'value'> & { base: string; reference: number; share: number; perHour: number; rates: number[] };
    const tried: Tried[] = [];
    for (const { title, setup } of own) {
      const reference = referenceFor(title);
      if (!reference) continue;
      for (const item of data.equipment.values()) {
        if (item.slot === 'Weapon' || !givesLifesteal(item) || !levelsMet(item.requirements, levels)) continue;
        const how = getting(item);
        if (!how) continue;
        for (const next of placements(session, setup, item)) {
          const result = fight(reference.enemy, title, next);
          if (typeof result === 'string' || !result.safe || !(result.stealPerHour > 0)) continue;
          const share = derive(buildFight(targets[reference.enemy].context, next, targets[reference.enemy].enemy).player, data).lifesteal;
          const rates = picks.get(title)!.map((index) => {
            if (index === undefined) return 0;
            const there = fight(index, title, next);
            return typeof there === 'string' || !there.safe ? 0 : there.stealPerHour;
          });
          tried.push({ choice: item, setup: next, ...how, base: title, reference: reference.enemy, share, perHour: result.stealPerHour, rates });
        }
      }
    }
    // The time all the lifesteal tasks would take, over the ranges at least one candidate can steal in.
    const counted = bands.map((_band, index) => tried.some((entry) => entry.rates[index] > 0));
    let best: (Candidate<EquipItem> & Tried) | null = null;
    for (const entry of tried) {
      let hours = 0;
      bands.forEach((band, index) => { if (counted[index]) hours += entry.rates[index] > 0 ? band.amount / entry.rates[index] : Infinity; });
      const value = counted.some(Boolean) ? -hours : entry.perHour;
      if (value > -Infinity) best = better({ ...entry, value }, best);
    }
    if (best) {
      suggest({
        kind: 'lifesteal', need: String(best.share), style: resolveStance(data, best.setup).stance.style, item: best.choice.id, name: best.choice.name,
        owned: best.owned, how: best.how, hours: best.hours, base: best.base, loadout: `${best.base} with ${best.choice.name}`,
        reference: enemies[best.reference].name, killsPerHour: killsAt(targets[best.reference], best.setup),
        baseKillsPerHour: killsAt(targets[best.reference], own.find((entry) => entry.title === best!.base)!.setup), perHour: best.perHour,
      }, best.setup);
    }
  }

  // Light: in a dark area each point of darkness your light does not cover takes 5% off your accuracy and evasion,
  // up to 20 points, where you no longer hit at all (as the game does). A loadout short of light somewhere gets the
  // brightest items you have put in, brightest first, as many as each dark area needs; items you would have to get
  // only when your own are not enough. Its fights in dark areas are timed with them.
  const darkAreas = [...new Set(targets.filter((target) => target.area.darkness > 0).map((target) => target.area))]
    .sort((a, b) => a.darkness - b.darkness);
  const lights = [...data.equipment.values()]
    .map((item) => ({ item, light: lightOf(item) }))
    .filter((entry) => entry.light > 0 && entry.item.slot !== 'Weapon' && levelsMet(entry.item.requirements, levels))
    .sort((a, b) => b.light - a.light);
  const inDark = (target: Target) => target.area.darkness > 0;
  for (const { title, setup } of darkAreas.length > 0 ? own : []) {
    const area = (where: AreaDef) => targets.find((target) => target.area === where)!;
    const unlit = (next: Setup, where: AreaDef) => {
      const target = area(where);
      return derive(buildFight(target.context, next, target.enemy).player, data).darkness;
    };
    if (darkAreas.every((where) => unlit(setup, where) <= 0)) continue;
    type Piece = { item: EquipItem; owned: boolean; how: string; hours: number };
    // Adds light items one at a time, brightest first, each into a slot whose own item gives less light; with
    // `getMore`, items you would have to get soon as well as your own.
    const kits = (start: Setup, first: Piece[], getMore: boolean) => {
      const steps: { setup: Setup; items: Piece[] }[] = first.length > 0 ? [{ setup: start, items: first }] : [];
      let current = start;
      const items = [...first];
      const filled = new Set<string>();
      for (const { item, light } of lights) {
        if (filled.has(item.slot) || Object.values(current.equipment).includes(item.id)) continue;
        const how = getting(item);
        if (!how || (!how.owned && (!getMore || how.hours > QUICK_HOURS))) continue;
        // The slot it fits whose item now gives the least light, and then the fewest stats.
        const options = placements(session, current, item).map((next) => {
          const slot = Object.keys(next.equipment).find((key) => next.equipment[key] === item.id && current.equipment[key] !== item.id)!;
          const replaced = data.equipment.get(current.equipment[slot] ?? '');
          return { next, lost: replaced ? lightOf(replaced) : 0, stats: replaced ? totalStats(replaced) : 0 };
        }).filter((option) => option.lost < light).sort((a, b) => a.lost - b.lost || a.stats - b.stats);
        if (options.length === 0) continue;
        filled.add(item.slot);
        current = options[0].next;
        items.push({ item, ...how });
        steps.push({ setup: current, items: [...items] });
      }
      return steps;
    };
    // A two-handed weapon leaves no hand for a lantern, so the strongest one-handed weapon of the same style you
    // own is tried as well.
    const style = resolveStance(data, setup).stance.style;
    const weapon = data.equipment.get(setup.equipment.Weapon ?? '');
    const oneHanded = weapon?.occupies.includes('Offhand') ? [...data.equipment.values()]
      .filter((item) => item.slot === 'Weapon' && !item.occupies.includes('Offhand') && (session.profile.owned[item.id] ?? 0) > 0
        && levelsMet(item.requirements, levels)
        && (data.weaponTypes.get(item.weapon?.type ?? '') ?? []).some((id) => data.stances.get(id)?.style === style))
      .sort((a, b) => totalStats(b) - totalStats(a))[0] : undefined;
    const swapped = oneHanded && placements(session, setup, oneHanded)[0];
    const swap: Piece[] = oneHanded ? [{ item: oneHanded, owned: true, how: 'In your bank', hours: 0 }] : [];
    // In order of preference: your own items, then ones to get, then the same with the one-handed weapon.
    const tiers = [kits(setup, [], false), kits(setup, [], true), ...(swapped ? [kits(swapped, swap, false), kits(swapped, swap, true)] : [])];
    const made = new Set<string>();
    for (const where of darkAreas) {
      if (unlit(setup, where) <= 0) continue;
      // The fewest items that light it fully, or failing that the most light you could have.
      const step = tiers.map((steps) => steps.find((entry) => unlit(entry.setup, where) <= 0)).find(Boolean)
        ?? tiers.flat().sort((a, b) => unlit(a.setup, where) - unlit(b.setup, where) || a.items.length - b.items.length)[0];
      // Only light that lets you hit there at all, and more than you have.
      if (!step || unlit(step.setup, where) >= 20 || unlit(step.setup, where) >= unlit(setup, where)) continue;
      const name = step.items.map(({ item }) => item.name).join(' + ');
      if (made.has(name)) continue;
      made.add(name);
      const loadout = `${title} with ${name}`;
      // Fought in every dark area; compared on the toughest open enemy where it is made for, safe fights first.
      const lit: FightRate[] = [];
      for (const [index, target] of targets.entries()) {
        if (!inDark(target)) continue;
        const result = fight(index, loadout, step.setup);
        if (typeof result !== 'string') lit.push({ ...result, suggested: true });
      }
      const reference = lit.filter((entry) => targets[entry.enemy].area === where)
        .sort((a, b) => rank(b) - rank(a) || enemies[b.enemy].level - enemies[a.enemy].level)[0];
      if (!reference) continue;
      const before = fights.find((entry) => !entry.suggested && entry.loadout === title && entry.enemy === reference.enemy && entry.stance === reference.stance);
      const unowned = step.items.filter((entry) => !entry.owned);
      const target = targets[reference.enemy];
      const light = derive(buildFight(target.context, step.setup, target.enemy).player, data).totals.get('Character', 'FlatLight');
      suggestions.push({
        kind: 'light', need: String(Math.round(light)), style, item: null, name,
        owned: unowned.length === 0, how: unowned.length === 0 ? 'In your bank' : unowned.map((entry) => `${entry.item.name}: ${lowerFirst(entry.how)}`).join('; '),
        hours: unowned.reduce((sum, entry) => sum + entry.hours, 0), base: title, loadout,
        reference: enemies[reference.enemy].name, killsPerHour: reference.killsPerHour, baseKillsPerHour: before?.killsPerHour ?? 0,
        where: where.name, darkness: where.darkness, unsafe: !reference.safe,
      });
      fought.push({ title: loadout, setup: step.setup });
      fights.push(...lit);
    }
  }

  // Effects: tasks count the stuns you land or the bleed damage you deal, which the estimate leaves out. Where no
  // loadout of the style a task asks for puts the effect on enemies, the item that does it best is suggested.
  const wanted = taskEffects(session.gameData);
  const applies = (setup: Setup, effect: string) => canApply(data, buildFight(targets[0].context, setup, targets[0].enemy).player, effect);
  for (const [effect, want] of wanted) {
    const def = data.effects.get(effect);
    if (!def || targets.length === 0) continue;
    for (const style of want.styles) {
      const fits = (setup: Setup) => style === null || resolveStance(data, setup).stance.style === style;
      if (fought.some((entry) => fits(entry.setup) && applies(entry.setup, effect))) continue;
      let best: (Candidate<EquipItem> & { base: string; reference: number }) | null = null;
      for (const { title, setup } of own) {
        const reference = fits(setup) ? referenceFor(title) : undefined;
        if (!reference) continue;
        const target = targets[reference.enemy];
        for (const item of data.equipment.values()) {
          if (!itemApplies(data, item, effect) || !levelsMet(item.requirements, levels)) continue;
          const how = getting(item);
          if (!how) continue;
          for (const next of placements(session, setup, item)) {
            if (!fits(next) || killsAt(target, next) <= 0) continue;
            const sim = simulate(target.context, next, { kind: 'enemy', enemy: target.enemy }, { maxMs: EFFECT_SIM_MS, seed: 1 });
            const amount = (want.measure === 'damage' ? sim.effectDamagePerHour : sim.appliedPerHour)[effect] ?? 0;
            if (amount > 0) best = better({ choice: item, setup: next, value: amount, ...how, base: title, reference: reference.enemy }, best);
          }
        }
      }
      if (!best) continue;
      const base = own.find((entry) => entry.title === best!.base)!.setup;
      suggest({
        kind: 'effect', need: def.name, style: resolveStance(data, best.setup).stance.style, item: best.choice.id, name: best.choice.name,
        owned: best.owned, how: best.how, hours: best.hours, base: best.base, loadout: `${best.base} with ${best.choice.name}`,
        reference: enemies[best.reference].name, killsPerHour: killsAt(targets[best.reference], best.setup),
        baseKillsPerHour: killsAt(targets[best.reference], base), perHour: best.value, measure: want.measure,
      }, best.setup);
    }
  }
  // For every loadout that puts a wanted effect on enemies, the fights likeliest to be quickest are simulated: the
  // best few in each enemy level range the tasks ask about.
  // A suggested change is only simulated for effects none of your own loadouts applies: tasks use your own first.
  const ownApply = new Set([...wanted.keys()].filter((effect) => setups.some(({ setup }) => applies(setup, effect))));
  for (const [index, { title, setup }] of fought.entries()) {
    const effects = [...wanted].filter(([effect]) => applies(setup, effect) && (index < setups.length || !ownApply.has(effect)));
    if (effects.length === 0) continue;
    const stance = resolveStance(data, setup).stance.id;
    const mine = fights.filter((entry) => entry.loadout === title && entry.stance === stance && enemies[entry.enemy].inArea);
    const chosen = new Set<FightRate>();
    for (const [, want] of effects) {
      for (const band of want.bands) {
        const inBand = mine.filter((entry) => within(enemies[entry.enemy].level, band.min, band.max));
        const top = (by: (entry: FightRate) => number, count: number) => [...inBand].sort((a, b) => rank(b) - rank(a) || by(b) - by(a)).slice(0, count);
        for (const entry of [...top((entry) => entry.landedPerHour, 3), ...top((entry) => entry.killsPerHour, 2)]) chosen.add(entry);
      }
    }
    for (const entry of chosen) {
      const target = targets[entry.enemy];
      const sim = simulate(target.context, setup, { kind: 'enemy', enemy: target.enemy }, { maxMs: EFFECT_SIM_MS, seed: 1 });
      entry.effects = Object.fromEntries(effects.map(([effect]) => [effect, { applied: sim.appliedPerHour[effect] ?? 0, damage: sim.effectDamagePerHour[effect] ?? 0 }]));
    }
  }
  // Lifesteal heals on each tick of damage over time too, and only what you have lost, so in each enemy level range
  // the lifesteal tasks ask about, the fights estimated to steal the most are simulated.
  for (const { title, setup } of fought) {
    const stance = resolveStance(data, setup).stance.id;
    const mine = fights.filter((entry) => entry.loadout === title && entry.stance === stance && entry.stealPerHour > 0);
    const chosen = new Set<FightRate>();
    for (const band of bands) {
      const inBand = mine.filter((entry) => within(enemies[entry.enemy].level, band.min, band.max));
      for (const entry of inBand.sort((a, b) => rank(b) - rank(a) || b.stealPerHour - a.stealPerHour).slice(0, 3)) chosen.add(entry);
    }
    // The enemy a suggested lifesteal item is described against is simulated too, so its figure matches the times.
    const change = suggestions.find((entry) => entry.kind === 'lifesteal' && entry.loadout === title);
    const reference = change && mine.find((entry) => enemies[entry.enemy].name === change.reference);
    if (reference) chosen.add(reference);
    for (const entry of chosen) {
      const target = targets[entry.enemy];
      entry.stealPerHour = simulate(target.context, setup, { kind: 'enemy', enemy: target.enemy }, { maxMs: EFFECT_SIM_MS, seed: 1 }).stolenPerHour;
    }
    if (change && reference) change.perHour = reference.stealPerHour;
  }
  // Single-hit tasks: a weapon you own that lands the hits they ask for more often than your loadouts do, often
  // through a special attack that hits far harder than its normal hits, goes into the loadout of its style. It is
  // picked for the most hours saved over those tasks, a task none of your fights can do counting as many hours.
  const stancesOf = (weapon: EquipItem) => data.weaponTypes.get(weapon.weapon?.type ?? '') ?? [];
  const singleHits = new Map<string, { stance: string; minLevel: number | null; maxLevel: number | null; damage: number; amount: number }>();
  for (const task of session.gameData.Objects.MasteryGuildTask ?? []) {
    const goal = task.Goal as { Type?: unknown; Data?: Record<string, unknown> } | undefined;
    if (!String(goal?.Type ?? '').endsWith(':CombatSingleHitDamage') || !goal?.Data) continue;
    const target = singleHitTarget(goal.Data);
    if (!target) continue;
    const key = `${target.stance}|${target.minLevel}|${target.maxLevel}|${target.damage}`;
    const entry = singleHits.get(key) ?? { ...target, amount: 0 };
    entry.amount += typeof goal.Data.MaxProgress === 'number' ? goal.Data.MaxProgress : 0;
    singleHits.set(key, entry);
  }
  const fitsHit = (target: { minLevel: number | null; maxLevel: number | null; damage: number }) => (index: number) =>
    targets[index].inArea && enemies[index].hp >= target.damage
    && (target.minLevel === null || enemies[index].level >= target.minLevel) && (target.maxLevel === null || enemies[index].level <= target.maxLevel);
  const bigHitsPerHour = (entry: FightRate, damage: number) =>
    entry.landedPerHour * chanceAtLeast(entry.hit, damage) * withHpLeft(entry, enemies[entry.enemy], damage);
  const UNREACHED_HOURS = 1e5;
  for (const stance of new Set([...singleHits.values()].map((target) => target.stance))) {
    const combos = [...singleHits.values()].filter((target) => target.stance === stance);
    const inUse = new Set(own.map(({ setup }) => setup.equipment.Weapon));
    const weapons = [...data.equipment.values()].filter((weapon) => weapon.slot === 'Weapon' && !inUse.has(weapon.id) && stancesOf(weapon).includes(stance)
      && (session.profile.owned[weapon.id] ?? 0) > 0 && levelsMet(weapon.requirements, levels));
    if (weapons.length === 0) continue;
    const baseline = combos.map((target) => {
      const fits = fitsHit(target);
      return fights.filter((entry) => entry.stance === stance && fits(entry.enemy)).reduce((top, entry) => Math.max(top, bigHitsPerHour(entry, target.damage)), 0);
    });
    let pick: { weapon: EquipItem; setup: Setup; title: string; saved: number; reference: FightRate; perHour: number; basePerHour: number; damage: number } | null = null;
    for (const weapon of weapons) {
      const base = own.find((entry) => styleOf(data, entry.setup) === weaponStyle(data, weapon));
      const setup = base && withWeapon(session, base.setup, weapon, stance);
      if (!setup) continue;
      const hardest = new Map<number, number>();
      const hardestOn = (index: number) => {
        let found = hardest.get(index);
        if (found === undefined) {
          const built = buildFight(targets[index].context, setup, targets[index].enemy);
          found = hardestHit(hitSpread(built, derive(built.player, data), derive(built.enemy, data))).damage;
          hardest.set(index, found);
        }
        return found;
      };
      const fought = new Map<number, FightRate | null>();
      const fightOn = (index: number) => {
        if (!fought.has(index)) {
          const result = fight(index, base.title, setup);
          fought.set(index, typeof result === 'string' ? null : result);
        }
        return fought.get(index) ?? null;
      };
      let saved = 0;
      let top: { reference: FightRate; perHour: number; basePerHour: number; damage: number; saved: number } | null = null;
      for (const [index, target] of combos.entries()) {
        const fits = fitsHit(target);
        const allowed = [...targets.keys()].filter(fits);
        const open = allowed.some((entry) => enemies[entry].unlocked) ? allowed.filter((entry) => enemies[entry].unlocked) : allowed;
        // The few enemies it hits hardest, fought in full.
        const softest = open.filter((entry) => hardestOn(entry) >= target.damage).sort((a, b) => hardestOn(b) - hardestOn(a)).slice(0, 3);
        let rate = 0;
        let reference: FightRate | null = null;
        for (const entry of softest) {
          const result = fightOn(entry);
          const perHour = result ? bigHitsPerHour(result, target.damage) : 0;
          if (perHour > rate) { rate = perHour; reference = result; }
        }
        if (!reference || rate <= baseline[index] * 1.1) continue;
        const gain = (baseline[index] > 0 ? Math.min(UNREACHED_HOURS, target.amount / baseline[index]) : UNREACHED_HOURS) - target.amount / rate;
        saved += gain;
        if (!top || gain > top.saved) top = { reference, perHour: rate, basePerHour: baseline[index], damage: target.damage, saved: gain };
      }
      if (top && saved > 0 && (!pick || saved > pick.saved)) pick = { ...top, weapon, setup, title: base.title, saved };
    }
    if (!pick) continue;
    const attack = hardestHit(pick.reference.hit).attack;
    suggest({
      kind: 'hit', need: String(pick.damage), style: resolveStance(data, pick.setup).stance.style, item: pick.weapon.id, name: pick.weapon.name,
      owned: true, how: 'In your bank', hours: 0, base: pick.title, loadout: `${pick.title} with ${pick.weapon.name}`,
      reference: enemies[pick.reference.enemy].name, killsPerHour: pick.reference.killsPerHour, baseKillsPerHour: 0,
      perHour: pick.perHour, basePerHour: pick.basePerHour, stance, attack,
    }, pick.setup);
  }

  // Single-hit tasks no fight reaches: the level of the skill that raises your max hit at which a weapon you own
  // would get there, against the enemy the task allows that takes the most damage. Only that level changes; gear,
  // prayers and potions stay as they are in your loadouts. A weapon's special attack counts if it hits harder.
  const hitReach: HitReach[] = [];
  const reachDone = new Set<string>();
  for (const task of session.gameData.Objects.MasteryGuildTask ?? []) {
    const goal = task.Goal as { Type?: unknown; Data?: Record<string, unknown> } | undefined;
    if (!String(goal?.Type ?? '').endsWith(':CombatSingleHitDamage') || !goal?.Data) continue;
    const target = singleHitTarget(goal.Data);
    const key = target && `${target.stance}|${target.minLevel}|${target.maxLevel}|${target.damage}`;
    if (!target || !key || reachDone.has(key)) continue;
    reachDone.add(key);
    const fits = (index: number) => targets[index].inArea && enemies[index].hp >= target.damage
      && (target.minLevel === null || enemies[index].level >= target.minLevel) && (target.maxLevel === null || enemies[index].level <= target.maxLevel);
    if (fights.some((entry) => entry.stance === target.stance && fits(entry.enemy) && hardestHit(entry.hit).damage >= target.damage)) continue;
    const allowed = [...targets.keys()].filter(fits);
    const where = allowed.some((index) => enemies[index].unlocked) ? allowed.filter((index) => enemies[index].unlocked) : allowed;
    // Each loadout that fights in the stance, and each weapon you own and can use that does, in a loadout of its style.
    const candidates: { setup: Setup; weapon: EquipItem }[] = [];
    const tried = new Set<string>();
    for (const { setup } of own) {
      const weapon = data.equipment.get(setup.equipment.Weapon ?? '');
      if (!weapon || tried.has(weapon.id) || !stancesOf(weapon).includes(target.stance)) continue;
      tried.add(weapon.id);
      candidates.push({ setup: { ...cloneSetup(setup), stance: target.stance }, weapon });
    }
    for (const weapon of data.equipment.values()) {
      if (weapon.slot !== 'Weapon' || tried.has(weapon.id) || !stancesOf(weapon).includes(target.stance)) continue;
      if ((session.profile.owned[weapon.id] ?? 0) <= 0 || !levelsMet(weapon.requirements, levels)) continue;
      const base = own.find((entry) => styleOf(data, entry.setup) === weaponStyle(data, weapon));
      const setup = base && withWeapon(session, base.setup, weapon, target.stance);
      if (!setup) continue;
      tried.add(weapon.id);
      candidates.push({ setup, weapon });
    }
    if (candidates.length === 0 || where.length === 0) continue;
    const ratios = data.styles.get(resolveStance(data, candidates[0].setup).stance.style)?.maxHit.levels ?? [];
    const skill = [...ratios].sort((a, b) => b.ratio - a.ratio)[0]?.level;
    if (!skill) continue;
    const current = levels[skill] ?? 1;
    const hardestAt = (setup: Setup, index: number, level = current) => {
      const { context, enemy } = targets[index];
      const built = buildFight({ ...context, levels: { ...context.levels, [skill]: level } }, setup, enemy);
      return hardestHit(hitSpread(built, derive(built.player, data), derive(built.enemy, data)));
    };
    // The enemies that take the most damage, ranked with the first candidate; the same few suit the others.
    const softest = where.map((index) => ({ index, damage: hardestAt(candidates[0].setup, index).damage }))
      .sort((a, b) => b.damage - a.damage).slice(0, 3).map((entry) => entry.index);
    const best = (setup: Setup, level?: number) => softest.map((index) => hardestAt(setup, index, level))
      .reduce((top, hit) => (hit.damage > top.damage ? hit : top), { damage: 0, attack: null as string | null });
    const ranked = candidates.map((candidate) => ({ ...candidate, now: best(candidate.setup) })).sort((a, b) => b.now.damage - a.now.damage);
    let found: HitReach | null = null;
    for (const candidate of ranked.slice(0, 3)) {
      const entry = { ...target, skill, current, weapon: candidate.weapon.name };
      if (candidate.now.damage >= target.damage) {
        found = { ...entry, level: current, hardest: candidate.now.damage, attack: candidate.now.attack };
        break;
      }
      const top = best(candidate.setup, MAX_COMBAT_LEVEL);
      if (top.damage < target.damage) {
        if (!found || (found.level === null && top.damage > found.hardest)) found = { ...entry, level: null, hardest: top.damage, attack: top.attack };
        continue;
      }
      // Max hit only grows with the level, so the lowest level that reaches it is found by halving.
      let low = current;
      let high = MAX_COMBAT_LEVEL;
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (best(candidate.setup, middle).damage >= target.damage) high = middle;
        else low = middle;
      }
      const at = best(candidate.setup, high);
      if (!found || found.level === null || high < found.level) found = { ...entry, level: high, hardest: at.damage, attack: at.attack };
    }
    // Nothing you own gets there: the weapon you could get that does at the lowest level.
    if (found && found.level === null) {
      const options: { setup: Setup; weapon: EquipItem; top: number }[] = [];
      let strongest: { weapon: EquipItem; hit: { damage: number; attack: string | null } } | null = null;
      for (const weapon of data.equipment.values()) {
        if (weapon.slot !== 'Weapon' || tried.has(weapon.id) || !stancesOf(weapon).includes(target.stance)) continue;
        if (session.acquirer.get(weapon.id).status === 'unknown') continue;
        const base = own.find((entry) => styleOf(data, entry.setup) === weaponStyle(data, weapon));
        const setup = base && withWeapon(session, base.setup, weapon, target.stance);
        if (!setup) continue;
        const hit = best(setup, MAX_COMBAT_LEVEL);
        if (hit.damage >= target.damage) options.push({ setup, weapon, top: hit.damage });
        else if (hit.damage > found.hardest && (!strongest || hit.damage > strongest.hit.damage)) strongest = { weapon, hit };
      }
      let pick: { weapon: EquipItem; level: number; attack: string | null; hours: number } | null = null;
      for (const option of options.sort((a, b) => b.top - a.top).slice(0, 3)) {
        let low = Math.max(current, (option.weapon.requirements.levels[skill] ?? 1) - 1);
        let high = MAX_COMBAT_LEVEL;
        while (high - low > 1) {
          const middle = Math.floor((low + high) / 2);
          if (best(option.setup, middle).damage >= target.damage) high = middle;
          else low = middle;
        }
        const hours = session.acquirer.get(option.weapon.id).hours ?? Infinity;
        if (!pick || high < pick.level || (high === pick.level && hours < pick.hours)) {
          pick = { weapon: option.weapon, level: high, attack: best(option.setup, high).attack, hours };
        }
      }
      const needs = (weapon: EquipItem) => Object.entries(weapon.requirements.levels).filter(([name, level]) => level > (levels[name] ?? 1))
        .map(([name, level]) => `${name} ${level}`).join(', ') || null;
      if (pick) {
        found.stronger = {
          weapon: pick.weapon.name, attack: pick.attack, level: pick.level, hardest: target.damage, needs: needs(pick.weapon), how: session.acquirer.get(pick.weapon.id).how,
        };
      } else if (strongest) {
        found.stronger = {
          weapon: strongest.weapon.name, attack: strongest.hit.attack, level: null, hardest: strongest.hit.damage, needs: needs(strongest.weapon),
          how: session.acquirer.get(strongest.weapon.id).how,
        };
      }
    }
    if (found) hitReach.push(found);
  }

  return { enemies, fights, loadouts, stanceWeapons, suggestions, prayerReach, prayerTargets, hitReach };
}

/** A weapon, item or set of prayers tried in a loadout, and how good and how easy to get it is. */
interface Candidate<T> { choice: T; setup: Setup; value: number; owned: boolean; hours: number; how: string }

/** What you own beats what you would have to get; then quick to get beats slow; then the higher value. */
function better<T extends Candidate<unknown>>(candidate: T, best: T | null): T {
  if (!best) return candidate;
  if (candidate.owned !== best.owned) return candidate.owned ? candidate : best;
  const quick = (entry: T) => entry.owned || entry.hours <= QUICK_HOURS;
  if (quick(candidate) !== quick(best)) return quick(candidate) ? candidate : best;
  const wins = quick(candidate) ? candidate.value > best.value : candidate.hours < best.hours;
  return wins ? candidate : best;
}

/** The ways an item can go into a loadout: each free-to-use slot it fits; a weapon in its first stance of the same style. */
function placements(session: CombatSession, setup: Setup, item: EquipItem): Setup[] {
  const data = session.data;
  const levels = session.profile.levels;
  if (item.slot === 'Weapon') {
    const style = resolveStance(data, setup).stance.style;
    const stance = (data.weaponTypes.get(item.weapon?.type ?? '') ?? []).find((id) => data.stances.get(id)?.style === style);
    const next = stance ? withWeapon(session, setup, item, stance) : null;
    return next ? [next] : [];
  }
  const weapon = data.equipment.get(setup.equipment.Weapon ?? '');
  const out: Setup[] = [];
  for (const slot of data.slots) {
    if (slot.fits !== item.slot || !levelsMet(slot.requirements, levels) || weapon?.occupies.includes(slot.id)) continue;
    const next = cloneSetup(setup);
    next.equipment[slot.id] = item.id;
    for (const other of item.occupies) if (other !== slot.id) delete next.equipment[other];
    out.push(next);
  }
  return out;
}

/** Whether these effect applications put `effect` on the target, directly or through an effect they apply. */
function appliesTo(data: CombatData, list: EffectApplication[], effect: string, depth = 0): boolean {
  return list.some((entry) => (entry.appliesTo === 'Target' && entry.effect === effect)
    || (depth < 2 && appliesTo(data, data.effects.get(entry.effect)?.block.effects ?? [], effect, depth + 1)));
}

/** Whether a fighter can put an effect on its target: from its gear, passives and prayers, or one of its attacks. */
function canApply(data: CombatData, player: FighterBase, effect: string): boolean {
  return appliesTo(data, player.effects, effect)
    || [player.normal, ...player.specials.map((special) => special.attack)].some((attack) => appliesTo(data, [...attack.preHit, ...attack.onHit], effect));
}

/** Whether an item puts an effect on enemies: through its own effects or its special attacks. */
function itemApplies(data: CombatData, item: EquipItem, effect: string): boolean {
  return appliesTo(data, item.block.effects, effect) || item.attacks.some(({ attack }) => {
    const def = data.attacks.get(attack);
    return def !== undefined && appliesTo(data, [...def.preHit, ...def.onHit], effect);
  });
}

interface EffectWant {
  /** Whether tasks count the times it is applied or the damage it deals. */
  measure: 'applied' | 'damage';
  /** The player combat styles tasks ask for it with; null for any. */
  styles: (string | null)[];
  /** The enemy combat level ranges tasks ask for it against. */
  bands: { min?: number; max?: number }[];
}

/** The effects Mastery Guild tasks ask you to put on enemies, with the styles and enemy levels they ask for. */
function taskEffects(gameData: GameDataPackage): Map<string, EffectWant> {
  const wanted = new Map<string, EffectWant>();
  const tail = (value: unknown) => String(value ?? '').slice(String(value ?? '').lastIndexOf(':') + 1);
  for (const task of gameData.Objects.MasteryGuildTask ?? []) {
    const goal = task.Goal as { Type?: unknown; Data?: Record<string, unknown> } | undefined;
    const type = tail(goal?.Type);
    if (type !== 'CombatApplyEffect' && type !== 'CombatDamageDealtByEffect') continue;
    const effect = tail(type === 'CombatApplyEffect' ? goal?.Data?.Effect : goal?.Data?.CombatEffect);
    if (!effect) continue;
    const want = wanted.get(effect) ?? { measure: type === 'CombatApplyEffect' ? 'applied' : 'damage', styles: [], bands: [] };
    wanted.set(effect, want);
    const conditions = Array.isArray(goal?.Data?.Conditions) ? goal.Data.Conditions as { Type?: unknown; Data?: Record<string, unknown> }[] : [];
    let style: string | null = null;
    let band: { min?: number; max?: number } = {};
    for (const condition of conditions) {
      const kind = tail(condition.Type);
      const who = (condition.Data?.Component as { Component?: unknown } | undefined)?.Component;
      if (kind === 'CharacterUsingCombatStyle' && who === 'Player') style = tail(condition.Data?.Style);
      if (kind === 'EnemyCombatLevelCondition') {
        const { MinCombatLevel: min, MaxCombatLevel: max } = condition.Data ?? {};
        band = { min: typeof min === 'number' ? min : undefined, max: typeof max === 'number' ? max : undefined };
      }
    }
    if (!want.styles.includes(style)) want.styles.push(style);
    if (!want.bands.some((entry) => entry.min === band.min && entry.max === band.max)) want.bands.push(band);
  }
  return wanted;
}

const within = (value: number, min?: number, max?: number) => (min === undefined || value >= min) && (max === undefined || value <= max);

/** The enemy level ranges Mastery Guild lifesteal tasks ask for, with the hitpoints their tasks ask for in all. */
function taskStealBands(gameData: GameDataPackage): { min?: number; max?: number; amount: number }[] {
  const bands = new Map<string, { min?: number; max?: number; amount: number }>();
  const tail = (value: unknown) => String(value ?? '').slice(String(value ?? '').lastIndexOf(':') + 1);
  for (const task of gameData.Objects.MasteryGuildTask ?? []) {
    const goal = task.Goal as { Type?: unknown; Data?: Record<string, unknown> } | undefined;
    if (tail(goal?.Type) !== 'CombatStealHitpoints') continue;
    const conditions = Array.isArray(goal?.Data?.Conditions) ? goal.Data.Conditions as { Type?: unknown; Data?: Record<string, unknown> }[] : [];
    const level = conditions.find((condition) => tail(condition.Type) === 'EnemyCombatLevelCondition')?.Data ?? {};
    const min = typeof level.MinCombatLevel === 'number' ? level.MinCombatLevel : undefined;
    const max = typeof level.MaxCombatLevel === 'number' ? level.MaxCombatLevel : undefined;
    const key = `${min ?? ''}-${max ?? ''}`;
    const band = bands.get(key) ?? { min, max, amount: 0 };
    band.amount += typeof goal?.Data?.MaxProgress === 'number' ? goal.Data.MaxProgress : 0;
    bands.set(key, band);
  }
  return [...bands.values()];
}

/** The light an item gives when worn. */
function lightOf(item: EquipItem): number {
  return item.block.bonuses.reduce((sum, bonus) => sum + (bonus.type === 'Character' && bonus.name === 'FlatLight' && bonus.on === 'Player' && !bonus.condition ? bonus.value : 0), 0);
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** Whether an item's stats or bonuses give lifesteal on every hit (not only to one effect, such as bleed). */
function givesLifesteal(item: EquipItem): boolean {
  return Object.keys(item.stats).some((stat) => /lifesteal/i.test(stat))
    || item.block.bonuses.some((bonus) => /lifesteal/i.test(bonus.keys.stat ?? '') && bonus.value > 0);
}

/** The prayer costs Mastery Guild tasks ask for, lowest first. */
function taskPrayerCosts(gameData: GameDataPackage): number[] {
  const costs = new Set<number>();
  for (const task of gameData.Objects.MasteryGuildTask ?? []) {
    const goal = task.Goal as { Data?: { Conditions?: unknown } } | undefined;
    const conditions = Array.isArray(goal?.Data?.Conditions) ? goal.Data.Conditions as { Type?: unknown; Data?: { MinBaseTotalCost?: unknown } }[] : [];
    for (const condition of conditions) {
      const cost = condition.Data?.MinBaseTotalCost;
      if (String(condition.Type).endsWith(':TotalPrayerCostActive') && typeof cost === 'number' && cost > 0) costs.add(cost);
    }
  }
  return [...costs].sort((a, b) => a - b);
}

function combatPrayerSlots(data: CombatData, levels: Record<string, number>): number {
  return data.prayerSlots.filter((slot) => slot.fits === 'CombatPrayer' && levelsMet(slot.requirements, levels)).length;
}

/** The highest total cost any `slots` of these prayers come to. */
function mostCost(prayers: PrayerDef[], slots: number): number {
  return prayers.map((prayer) => prayer.cost).sort((a, b) => b - a).slice(0, slots).reduce((sum, cost) => sum + cost, 0);
}

/** Sets of prayers that fill every slot and cost at least `cost` together; a free slot is always worth filling. */
function prayerSets(pool: PrayerDef[], slots: number, cost: number, limit = 300): PrayerDef[][] {
  const size = Math.min(slots, pool.length);
  const sets: PrayerDef[][] = [];
  const walk = (start: number, chosen: PrayerDef[], total: number) => {
    if (chosen.length === size) {
      if (total >= cost) sets.push(chosen);
      return;
    }
    for (let index = start; index < pool.length && sets.length < limit; index++) walk(index + 1, [...chosen, pool[index]], total + pool[index].cost);
  };
  walk(0, [], 0);
  return sets;
}

/** The lowest Prayer level whose prayers cost `cost` or more together, and the dearest of them, if any level does. */
function prayerLevelFor(data: CombatData, levels: Record<string, number>, cost: number): { level: number; prayers: string[] } | null {
  // Only prayers that ask for nothing beyond levels you can train, other skills' levels you already have included.
  const candidates = [...data.prayers.values()].filter((prayer) => prayer.slotType === 'CombatPrayer' && prayer.requirements.other.length === 0
    && Object.entries(prayer.requirements.levels).every(([skill, level]) => skill === 'Prayer' || (levels[skill] ?? 1) >= level));
  const steps = [...new Set(candidates.map((prayer) => prayer.requirements.levels.Prayer ?? 1))]
    .filter((level) => level > (levels.Prayer ?? 1)).sort((a, b) => a - b);
  for (const level of steps) {
    const at = { ...levels, Prayer: level };
    const pool = candidates.filter((prayer) => levelsMet(prayer.requirements, at)).sort((a, b) => b.cost - a.cost);
    const slots = combatPrayerSlots(data, at);
    if (mostCost(pool, slots) >= cost) return { level, prayers: pool.slice(0, slots).map((prayer) => prayer.name) };
  }
  return null;
}
