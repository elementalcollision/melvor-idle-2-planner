// What the save says about the player for combat: levels, the gear and supplies they own, their loadouts,
// account-wide bonuses (shop, pets, Mastery Guild ranks, Astrology) and what is unlocked.

import type { GameDataPackage } from '../gamedata/game-data.ts';
import { evaluateRequirements, ProgressContext } from '../gamedata/requirements.ts';
import type { DecodedSave } from '../schemas/save.ts';
import { combatData, mergeBlocks, parseBlock, short, type BonusBlock, type CombatData, type Requirements } from './data.ts';
import { emptySetup, type Setup } from './fighter.ts';

export const COMBAT_SKILLS = ['Attack', 'Strength', 'Defence', 'Hitpoints', 'Ranged', 'Magic', 'Prayer', 'Slayer'] as const;

export interface CombatProfile {
  levels: Record<string, number>;
  account: BonusBlock;
  /** The active loadout as the game has it now. */
  live: Setup;
  liveName: string;
  loadouts: { id: string; name: string; setup: Setup; active: boolean }[];
  /** Items owned: bank plus everything equipped in any loadout. */
  owned: Record<string, number>;
  /** Enemies with a current Slayer task, and its progress. */
  slayerTasks: Record<string, { master: string; total: number; done: number }>;
  prayerPoints: number;
  gold: number;
  /** Prayers, spells and slots whose non-level requirements (quests, kill counts) are met. */
  unlocked: Set<string>;
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {});

export function accountBonuses(save: DecodedSave, data: GameDataPackage, context: ProgressContext): BonusBlock {
  const blocks: BonusBlock[] = [];
  const purchases = save.shopPurchases ?? {};
  const bought = new Set(Object.entries(purchases).filter(([, count]) => count > 0).map(([id]) => short(id)));
  for (const purchase of data.Objects.ShopPurchase ?? []) {
    if (bought.has(purchase.Id)) blocks.push(parseBlock(record(purchase.Provides).Bonuses));
  }
  const pets = new Set(Object.entries(save.pets ?? {}).filter(([, owned]) => owned).map(([id]) => short(id)));
  for (const pet of data.Objects.Pet ?? []) if (pets.has(pet.Id)) blocks.push(parseBlock(pet.Bonuses));
  for (const bonus of data.Objects.MasteryGuildBonus ?? []) {
    if (evaluateRequirements(bonus.Requirements, context).status === 'met') blocks.push(parseBlock(record(bonus.Rewards).Bonuses));
  }
  const nodes = new Set<string>();
  for (const constellation of Object.values(save.astrologyConstellations ?? {})) {
    for (const node of [...constellation.minorNodes, ...constellation.majorNodes]) nodes.add(short(node));
  }
  for (const node of data.Objects.AstrologyNode ?? []) if (nodes.has(node.Id)) blocks.push(parseBlock(node.Bonuses));
  return mergeBlocks(...blocks);
}

function toSetup(data: CombatData, setup: NonNullable<DecodedSave['combat']>['current'], weaponStances: Record<string, string>): Setup {
  const result = emptySetup();
  for (const [slot, entry] of Object.entries(setup.equipment ?? {})) result.equipment[short(slot)] = short(entry.item);
  const toolbelt = setup.toolbelt ?? {};
  for (const [slot, entry] of Object.entries(toolbelt)) {
    const tool = data.tools.get(short(entry.item));
    if (!tool) continue;
    if (tool.slotType === 'CombatPotion') result.potion = tool.id;
    else result.utilities.push(tool.id);
    void slot;
  }
  result.food = setup.food ? short(setup.food) : null;
  result.prayers = Object.values(setup.prayers ?? {}).map(short);
  result.spell = setup.spell ? short(setup.spell) : null;
  result.imbuement = setup.imbuement ? short(setup.imbuement) : null;
  if (setup.stance) result.stance = short(setup.stance);
  else {
    const weapon = result.equipment.Weapon ? data.equipment.get(result.equipment.Weapon) : undefined;
    const type = weapon?.weapon?.type ?? 'Melee';
    const stance = weaponStances[`MelvorBase:${type}`] ?? weaponStances[type];
    result.stance = stance ? short(stance) : null;
  }
  return result;
}

export function combatProfile(save: DecodedSave, gameData: GameDataPackage): CombatProfile {
  const data = combatData(gameData);
  const context = new ProgressContext(save, gameData);
  const levels: Record<string, number> = {};
  for (const skill of save.skills) levels[short(skill.name)] = context.level(skill.name) ?? 1;
  for (const skill of COMBAT_SKILLS) levels[skill] ??= skill === 'Hitpoints' ? 10 : 1;

  const owned: Record<string, number> = {};
  for (const [item, count] of Object.entries(save.bank.items)) owned[short(item)] = (owned[short(item)] ?? 0) + count;
  const combat = save.combat;
  const loadouts: CombatProfile['loadouts'] = [];
  const addEquipped = (setup: NonNullable<DecodedSave['combat']>['current']) => {
    for (const entry of Object.values(setup.equipment ?? {})) owned[short(entry.item)] = (owned[short(entry.item)] ?? 0) + Math.max(1, entry.quantity);
    for (const entry of Object.values(setup.toolbelt ?? {})) owned[short(entry.item)] = (owned[short(entry.item)] ?? 0) + Math.max(1, entry.quantity);
  };
  let live = emptySetup();
  let liveName = 'Equipped now';
  if (combat) {
    live = toSetup(data, combat.current, combat.weaponStances);
    addEquipped(combat.current);
    const active = combat.activeLoadout;
    liveName = active ? combat.loadoutNames[active] ?? 'Equipped now' : 'Equipped now';
    for (const [id, name] of Object.entries(combat.loadoutNames)) {
      if (id === active) { loadouts.push({ id, name, setup: live, active: true }); continue; }
      const stored = combat.loadouts[id];
      if (!stored || !stored.equipment || Object.keys(stored.equipment).length === 0) continue;
      addEquipped(stored);
      loadouts.push({ id, name, setup: toSetup(data, stored, combat.weaponStances), active: false });
    }
  } else if (save.equipment) {
    for (const [slot, entry] of Object.entries(save.equipment)) live.equipment[short(slot)] = short(entry.item);
  }

  const slayerTasks: CombatProfile['slayerTasks'] = {};
  for (const [master, task] of Object.entries(save.slayerTasks ?? {})) {
    if (task.done < task.total) slayerTasks[short(task.enemy)] = { master: short(master), total: task.total, done: task.done };
  }

  const unlocked = new Set<string>();
  const check = (id: string, requirements: Requirements) => {
    if (requirements.other.length === 0 || evaluateRequirements(requirements.other, context).status !== 'unmet') unlocked.add(id);
  };
  for (const prayer of data.prayers.values()) check(prayer.id, prayer.requirements);
  for (const spell of data.spells.values()) check(spell.id, spell.requirements);
  for (const imbuement of data.imbuements.values()) check(imbuement.id, imbuement.requirements);

  const wallet = (currency: string) => Number(save.wallet[`MelvorBase:${currency}`] ?? save.wallet[currency] ?? 0) || 0;
  return {
    levels,
    account: accountBonuses(save, gameData, context),
    live,
    liveName,
    loadouts,
    owned,
    slayerTasks,
    prayerPoints: wallet('PrayerPoints'),
    gold: wallet('GoldPieces') || Number(save.gp) || 0,
    unlocked,
  };
}
