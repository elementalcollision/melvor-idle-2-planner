// Fight rates for the Mastery Guild's combat tasks: every enemy, fought with each of the player's own loadouts in
// each stance its weapon allows. Enemies only fought in dungeons are counted by dungeon runs. Unsafe fights are
// kept, marked, so a task can show what it would take. For a stance none of the loadouts has, the best weapon
// you own or can get is tried in the loadout of its style. Runs in the combat worker; gamedata/combat-tasks.ts
// turns the rates into times.

import type { CombatRates, EnemyFacts, FightRate, WeaponSuggestion } from '../gamedata/combat-tasks.ts';
import type { AreaDef, CombatData, EnemyDef, EquipItem } from './data.ts';
import type { CombatSession } from './engine.ts';
import { estimate, estimateKill } from './estimate.ts';
import {
  buildFight, damageTakenFromAttacks, derive, hitChance, isImmune, resistance, resolveStance,
  type BuiltFight, type Derived, type FightContext, type FighterBase, type Setup,
} from './fighter.ts';
import { ammoNeeded, cloneSetup, levelsMet, setupKey, totalStats } from './search.ts';

/** A weapon you would have to get counts as quick to get within this many hours. */
const QUICK_HOURS = 8;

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

/** The spread of one landed normal hit, with crits, resistance and damage taken (armour left out). */
function hitSpread(built: BuiltFight, p: Derived, e: Derived): FightRate['hit'] {
  const multiplier = (1 + e.damageTaken + damageTakenFromAttacks(built.player, e)) * (1 - resistance(p, e)) * (1 - e.negation);
  return { low: p.minHit, high: p.maxHit, multiplier, crit: p.crit, critMultiplier: p.critMultiplier };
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
      armour: e.armour, ward: e.maxWard, inArea,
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
      landedPerHour: inArea ? result.playerTurnsPerHour * mine.landed : 0,
      hit: hitSpread(built, p, e),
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

  // Stances none of the loadouts has: the best weapon for each, put into the loadout of its style and timed the
  // same way. Weapons are compared on the toughest open enemy that loadout already beats safely.
  const suggestions: WeaponSuggestion[] = [];
  for (const stance of data.stances.values()) {
    if (!stanceWeapons[stance.id] || loadouts.some((loadout) => loadout.stances.includes(stance.id))) continue;
    const baseIndex = loadouts.findIndex((loadout) => loadout.style === stance.style);
    if (baseIndex < 0) continue;
    const base = own[baseIndex];
    const reference = fights.filter((entry) => entry.loadout === base.title && entry.safe && enemies[entry.enemy].inArea && enemies[entry.enemy].unlocked)
      .sort((a, b) => enemies[b.enemy].level - enemies[a.enemy].level || b.killsPerHour - a.killsPerHour)[0];
    if (!reference) continue;
    const target = targets[reference.enemy];
    let best: { weapon: EquipItem; setup: Setup; value: number; owned: boolean; hours: number; how: string } | null = null;
    const better = (candidate: NonNullable<typeof best>) => {
      if (!best) return true;
      // What you own beats what you would have to get; then quick to get beats slow; then the faster kills.
      if (candidate.owned !== best.owned) return candidate.owned;
      const quick = (entry: NonNullable<typeof best>) => entry.owned || entry.hours <= QUICK_HOURS;
      if (quick(candidate) !== quick(best)) return quick(candidate);
      return quick(candidate) ? candidate.value > best.value : candidate.hours < best.hours;
    };
    for (const weapon of data.equipment.values()) {
      if (weapon.slot !== 'Weapon' || !(data.weaponTypes.get(weapon.weapon?.type ?? '') ?? []).includes(stance.id)) continue;
      if (!levelsMet(weapon.requirements, session.profile.levels) || !session.meetsOther(weapon.id, weapon.requirements)) continue;
      const owned = (session.profile.owned[weapon.id] ?? 0) > 0;
      const got = owned ? null : session.acquirer.get(weapon.id);
      if (got && got.hours === null) continue;
      const setup = withWeapon(session, base.setup, weapon, stance.id);
      if (!setup) continue;
      const result = estimate(target.context, setup, { kind: 'enemy', enemy: target.enemy });
      if (!result.safe || result.problems.length > 0 || !(result.killsPerHour > 0)) continue;
      const candidate = { weapon, setup, value: result.killsPerHour, owned, hours: got?.hours ?? 0, how: got?.how ?? 'In your bank' };
      if (better(candidate)) best = candidate;
    }
    if (!best) continue;
    const title = `${base.title} with ${best.weapon.name}`;
    suggestions.push({
      stance: stance.id, style: stance.style, item: best.weapon.id, name: best.weapon.name, owned: best.owned, how: best.how,
      hours: best.owned ? 0 : best.hours, base: base.title, loadout: title, reference: enemies[reference.enemy].name,
      killsPerHour: best.value, baseKillsPerHour: reference.killsPerHour,
    });
    for (const index of targets.keys()) {
      const result = fight(index, title, best.setup);
      if (typeof result !== 'string') fights.push({ ...result, suggested: true });
    }
  }
  return { enemies, fights, loadouts, stanceWeapons, suggestions };
}
