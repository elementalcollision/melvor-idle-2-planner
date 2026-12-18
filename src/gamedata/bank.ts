// Bank space and what each banked item is still for.
//
// How the game's bank works (checked against the game itself, December 2026):
// - The bank holds 100 stacks to start with; shop purchases add more (their
//   bonus is the bank inventory's `FlatMaxStacks`).
// - Every stack counts, including a placeholder whose quantity has reached 0:
//   placeholders keep an item's slot so it returns to the same place.
// - With automatic placeholders on, every new item becomes a placeholder, so
//   selling an item leaves its slot taken until the placeholder is removed.
// - Each item carries bank tags: the skills that make it (products) or use it
//   (ingredients). A tab can collect skills, and new items go to a tab that
//   collects one of their tags.

import { combatData, type EquipItem } from '../combat/data';
import { dominates, isPlain } from '../combat/search';
import type { DecodedSave } from '../schemas/save';
import type { GameDataPackage, GameObject } from './game-data';
import { huntingCatalog } from './hunting';
import { itemIndex, objectAccess, type ItemUse } from './item-sources';
import { listQuests } from './quests';
import { evaluateRequirements, shortId, type ProgressContext, type RequirementResult } from './requirements';

/** Stacks the bank holds before any upgrade. */
export const BASE_BANK_SLOTS = 100;

export interface BankUpgrade {
  id: string;
  name: string;
  slots: number;
  gp: number;
  items: { id: string; name: string; quantity: number; banked: number }[];
  /** Costs a currency other than GP, which the planner does not track. */
  otherCurrency: boolean;
  status: 'open' | 'locked';
  requirements: RequirementResult;
  /** What unlocks it, in words ("Woodcutting level 85"); empty when nothing does. The game gives them all the same few names. */
  unlockedBy: string;
  affordable: boolean;
  /** Marked by the game as an alpha-test purchase that will be removed. */
  alphaOnly: boolean;
  /** GP per slot, with item costs counted at what they sell for. */
  costPerSlot: number;
}

export interface BankSpace {
  /** Null when the save's shop purchases could not be read. */
  capacity: number | null;
  used: number;
  /** Stacks holding at least one item. */
  holding: number;
  /** Placeholders with nothing in them, which still take a slot. */
  emptyPlaceholders: number;
  free: number | null;
  /** Slots added by upgrades already bought. */
  boughtSlots: number;
  /** GP in your wallet. */
  gp: number;
  /** Upgrades not yet bought: those you can buy now first, cheapest per slot first. */
  upgrades: BankUpgrade[];
}

/** What a banked item is for, in the order the planner checks. */
export type BankRole = 'quest' | 'key' | 'now' | 'later' | 'gear' | 'tool' | 'consumable' | 'open' | 'keepsake' | 'outgrown' | 'sell';

export const BANK_ROLES: Record<BankRole, { label: string; hint: string; keep: boolean }> = {
  quest: { label: 'Quest hand-ins', hint: 'Handed in for a quest you have not finished.', keep: true },
  key: { label: 'Keys', hint: 'Worn or in a toolbelt, it opens an area, path or action.', keep: true },
  now: { label: 'Used now', hint: 'An ingredient or cost for something you can do now.', keep: true },
  later: { label: 'Used later', hint: 'Only used by things you have not unlocked yet.', keep: true },
  gear: { label: 'Combat gear', hint: 'Worn in combat and used by nothing else.', keep: false },
  tool: { label: 'Skilling gear', hint: 'Toolbelt items: tools and gear for skills.', keep: false },
  consumable: { label: 'Consumables', hint: 'Food, potions, bait, traps and compost.', keep: true },
  open: { label: 'To open', hint: 'Chests, nests and finds to open.', keep: true },
  keepsake: { label: 'Collectables', hint: 'Rare collectables from hunting, thieving and other skills.', keep: true },
  outgrown: { label: 'Outgrown gear', hint: 'You have gear for the same slot that is at least as good on every stat, and you can wear it. Gear with special effects or set bonuses is never counted as outgrown.', keep: false },
  sell: { label: 'No use left', hint: 'Nothing in the game uses it. Mastery Guild tasks count items you gain, not items you keep, so selling does not undo them.', keep: false },
};

export interface BankEntry {
  item: string;
  name: string;
  quantity: number;
  /** Tab index, when the save's bank layout was read. */
  tab: number | null;
  placeholder: boolean;
  locked: boolean;
  /** GP each when sold. */
  value: number;
  role: BankRole;
  /** One line on why: the use, the quest, the area it opens… */
  reason: string;
  /** Skills the item belongs to by its bank tags. */
  skills: string[];
}

export interface EmptyPlaceholder {
  item: string;
  name: string;
  tab: number;
  /** `worn`: gear or tools you have on, which come back to this slot. */
  verdict: 'worn' | 'useful' | 'spare' | 'outgrown' | 'no use';
  reason: string;
}

export interface BankTabSummary {
  index: number;
  label: string;
  icon: string | null;
  /** Skills the tab collects, with which side (made, used or both). */
  collects: { skill: string; products: boolean; ingredients: boolean }[];
  stacks: number;
  holding: number;
  empty: number;
  /** Stacks holding items that belong to one of the skills the tab collects. */
  matching: number;
}

export interface BankReport {
  space: BankSpace;
  entries: BankEntry[];
  empty: EmptyPlaceholder[];
  tabs: BankTabSummary[];
  settings: NonNullable<NonNullable<DecodedSave['bank']['layout']>['settings']> | null;
}

interface Costs {
  Items?: { Item?: string; Quantity?: number }[];
  Currencies?: { Currency?: string; Quantity?: number }[];
}

interface BankTag {
  BankTag?: string;
  IsProduct?: boolean;
  IsIngredient?: boolean;
}

export const itemValue = (item: GameObject | undefined): number => {
  const sells = item?.SellsFor as { Currency?: string; Quantity?: number } | undefined;
  return sells && shortId(sells.Currency ?? '') === 'GoldPieces' ? sells.Quantity ?? 0 : 0;
};

const bankTags = (item: GameObject | undefined): BankTag[] => (Array.isArray(item?.BankTags) ? item.BankTags as BankTag[] : []);

/** Bank stacks a shop purchase adds, or 0 for purchases that do something else. */
export function bankSlotsFrom(purchase: GameObject): number {
  const component = (purchase.Provides as { Bonuses?: { Component?: unknown } } | undefined)?.Bonuses?.Component;
  if (!Array.isArray(component)) return 0;
  let slots = 0;
  for (const bonus of component as { Stat?: { StatsType?: string; Name?: string }; Value?: number }[]) {
    if (shortId(bonus.Stat?.StatsType ?? '') === 'BankInventory' && bonus.Stat?.Name === 'FlatMaxStacks') slots += bonus.Value ?? 0;
  }
  return slots;
}

function walletGp(save: DecodedSave): number {
  return Number(save.wallet['GoldPieces'] ?? save.wallet['MelvorBase:GoldPieces'] ?? save.gp ?? 0);
}

export function bankSpace(data: GameDataPackage, context: ProgressContext): BankSpace {
  const save = context.save;
  const purchases = save.shopPurchases;
  const layout = save.bank.layout;
  const used = save.bank.stacks;
  const holding = layout
    ? layout.tabs.reduce((sum, tab) => sum + tab.stacks.filter((stack) => stack.quantity > 0).length, 0)
    : Object.keys(save.bank.items).length;
  const gp = walletGp(save);
  const index = itemIndex(data);
  let boughtSlots = 0;
  const upgrades: BankUpgrade[] = [];
  for (const purchase of data.Objects.ShopPurchase ?? []) {
    const slots = bankSlotsFrom(purchase);
    if (slots <= 0) continue;
    const owned = purchases?.[`MelvorBase:${purchase.Id}`] ?? purchases?.[purchase.Id] ?? 0;
    if (owned > 0) {
      boughtSlots += slots * owned;
      continue;
    }
    const costs = (purchase.Costs ?? {}) as Costs;
    const price = (costs.Currencies ?? []).find((cost) => shortId(cost.Currency ?? '') === 'GoldPieces')?.Quantity ?? 0;
    const items = (costs.Items ?? []).map((cost) => ({
      id: shortId(String(cost.Item ?? '')), name: context.name('Item', cost.Item), quantity: cost.Quantity ?? 1, banked: context.banked(String(cost.Item ?? '')),
    }));
    const otherCurrency = (costs.Currencies ?? []).some((cost) => shortId(cost.Currency ?? '') !== 'GoldPieces');
    const requirements = evaluateRequirements(purchase.Requirements, context);
    const itemGp = items.reduce((sum, cost) => sum + itemValue(index.item(cost.id)) * cost.quantity, 0);
    upgrades.push({
      id: purchase.Id,
      name: typeof purchase.DisplayName === 'string' ? purchase.DisplayName : purchase.Id,
      slots,
      gp: price,
      items,
      otherCurrency,
      status: requirements.status === 'met' ? 'open' : 'locked',
      requirements,
      unlockedBy: requirements.groups.map((group) => group.options.map((option) => option.label).join(' or ')).join(', '),
      affordable: !otherCurrency && gp >= price && items.every((cost) => cost.banked >= cost.quantity),
      alphaOnly: /alpha/i.test(`${purchase.Id} ${String(purchase.Description ?? '')}`),
      costPerSlot: (price + itemGp) / slots,
    });
  }
  const rank = (upgrade: BankUpgrade) => (upgrade.status === 'open' ? 0 : 2) + (upgrade.alphaOnly ? 1 : 0);
  upgrades.sort((a, b) => rank(a) - rank(b) || a.costPerSlot - b.costPerSlot || a.name.localeCompare(b.name));
  const capacity = purchases ? BASE_BANK_SLOTS + boughtSlots : null;
  return {
    capacity,
    used,
    holding,
    emptyPlaceholders: Math.max(0, used - holding),
    free: capacity === null ? null : capacity - used,
    boughtSlots,
    gp,
    upgrades,
  };
}

/** Items worn or carried now, and where: combat gear, toolbelts and saved loadouts. */
export function wornItems(save: DecodedSave, context: ProgressContext): Map<string, string> {
  const worn = new Map<string, string>();
  const note = (item: string | null | undefined, where: string) => {
    if (item && !worn.has(shortId(item))) worn.set(shortId(item), where);
  };
  for (const slot of Object.values(save.equipment ?? {})) note(slot.item, 'Worn in combat');
  for (const [skill, slots] of Object.entries(save.toolbelts ?? {})) {
    for (const slot of Object.values(slots)) note(slot.item, `In your ${context.anyName(skill)} toolbelt`);
  }
  for (const [skill, slots] of Object.entries({
    Woodcutting: save.woodcuttingToolbelt, Mining: save.miningToolbelt, Fishing: save.fishingToolbelt, Thieving: save.thievingToolbelt,
  })) {
    for (const item of Object.values(slots ?? {})) note(item, `In your ${skill} toolbelt`);
  }
  const combat = save.combat;
  for (const slot of Object.values(combat?.current.equipment ?? {})) note(slot.item, 'Worn in combat');
  for (const slot of Object.values(combat?.current.toolbelt ?? {})) note(slot.item, 'In your combat toolbelt');
  for (const [id, setup] of Object.entries(combat?.loadouts ?? {})) {
    const name = combat?.loadoutNames[id] ?? 'a saved';
    for (const slot of [...Object.values(setup.equipment ?? {}), ...Object.values(setup.toolbelt ?? {})]) note(slot.item, `In your ${name} loadout`);
    note(setup.food, `In your ${name} loadout`);
  }
  return worn;
}

interface ItemRequirements {
  /** Items that must be worn or in a toolbelt, and the first thing that needs them. */
  keys: Map<string, { name: string; toolbelt: boolean }>;
  /** Items that only had to be found once (a lifetime statistic), and what finding them unlocks. */
  found: Map<string, string>;
}

/** Requirements that name an item: wearing it, or having found it at least once. */
function itemRequirements(data: GameDataPackage, context: ProgressContext): ItemRequirements {
  const keys = new Map<string, { name: string; toolbelt: boolean }>();
  const found = new Map<string, string>();
  const visit = (value: unknown, owner: GameObject, type: string, inRequirements: boolean) => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, owner, type, inRequirements);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    const item = (record.Data as { Item?: unknown } | undefined)?.Item;
    if (inRequirements && typeof record.Type === 'string' && typeof item === 'string') {
      const id = shortId(item);
      const kind = shortId(record.Type);
      if (/ItemEquipped$/.test(kind) && !keys.has(id)) keys.set(id, { name: context.name(type, owner.Id), toolbelt: kind.startsWith('Toolbelt') });
      if (kind === 'ItemStatistic' && !found.has(id)) found.set(id, context.name(type, owner.Id));
    }
    for (const [field, child] of Object.entries(record)) {
      visit(child, owner, type, inRequirements || /Requirements$/.test(field));
    }
  };
  for (const [type, objects] of Object.entries(data.Objects)) {
    for (const object of objects) visit(object, object, type, false);
  }
  return { keys, found };
}

/** Hunting bait: each animal names the bait it prefers. */
function huntingBait(data: GameDataPackage, context: ProgressContext): Map<string, string[]> {
  const bait = new Map<string, string[]>();
  for (const animal of data.Objects.HuntingAnimal ?? []) {
    if (typeof animal.PreferredBait !== 'string') continue;
    const id = shortId(animal.PreferredBait);
    bait.set(id, [...(bait.get(id) ?? []), context.name('HuntingAnimal', animal.Id)]);
  }
  return bait;
}

function describeUse(use: ItemUse): string {
  if (use.role === 'upgrade') return `Upgrades into ${use.name}`;
  return use.skill ? `${use.skill}: ${use.name}` : use.name;
}

export interface BankClassifier {
  /** What an item is for, whether or not it is in the bank. */
  classify(id: string): { role: BankRole; reason: string };
  /** For an empty placeholder: whether it is worth keeping. */
  verdict(id: string): { verdict: EmptyPlaceholder['verdict']; reason: string };
}

/** Says what any item is for, from the game data and this save's progress. */
export function bankClassifier(data: GameDataPackage, context: ProgressContext): BankClassifier {
  const save = context.save;
  const index = itemIndex(data);
  const worn = wornItems(save, context);
  const { keys, found } = itemRequirements(data, context);
  const bait = huntingBait(data, context);
  const collectables = huntingCatalog(data).collectable;
  const quests = new Map(listQuests(data, context).map((quest) => [quest.id, quest]));
  const purchases = save.shopPurchases ?? {};
  const access = new Map<string, boolean>();
  const accessible = (use: ItemUse): boolean | null => {
    const key = `${use.type}:${use.id}`;
    if (access.has(key)) return access.get(key)!;
    const object = context.object(use.type, use.id);
    if (!object) return null;
    let open = objectAccess(use.type, object, index, context).status === 'met';
    if (use.type === 'ShopPurchase') {
      const limit = typeof object.DefaultBuyLimit === 'number' ? object.DefaultBuyLimit : 0;
      const owned = purchases[`MelvorBase:${use.id}`] ?? purchases[use.id] ?? 0;
      if (limit > 0 && owned >= limit) open = false;
    }
    access.set(key, open);
    return open;
  };
  const roles = new Map<string, { role: BankRole; reason: string }>();

  // Gear you have outgrown: something you own for the same slot is at least as good on every
  // stat and you can wear it. Only plain gear counts (no special effects, attacks or set bonus),
  // weapons only against weapons of the same type, element and ammo, and never stacked ammo.
  const combat = combatData(data);
  const owned = new Set<string>([
    ...Object.entries(save.bank.items).filter(([, quantity]) => quantity > 0).map(([id]) => shortId(id)),
    ...worn.keys(),
  ]);
  const ownedGear = [...owned].map((id) => combat.equipment.get(id)).filter((gear): gear is EquipItem => gear !== undefined);
  const wearable = new Map<string, boolean>();
  const canWear = (gear: EquipItem) => {
    if (!wearable.has(gear.id)) wearable.set(gear.id, evaluateRequirements(gear.requirements.raw, context).status === 'met');
    return wearable.get(gear.id)!;
  };
  const sameKind = (a: EquipItem, b: EquipItem) => {
    if (a.slot !== b.slot) return false;
    if (!a.weapon || !b.weapon) return !a.weapon && !b.weapon;
    return a.weapon.type === b.weapon.type && a.weapon.requiredAmmo === b.weapon.requiredAmmo
      && a.weapon.elements.every((element) => b.weapon!.elements.includes(element));
  };
  const outgrownBy = (id: string): string | null => {
    const gear = combat.equipment.get(id);
    if (!gear || gear.stackable || !isPlain(gear) || combat.setsByItem.has(id) || worn.has(id)) return null;
    const better = ownedGear.find((other) => other.id !== id && sameKind(gear, other) && dominates(other, gear)
      // Two items with the same stats: keep one of them.
      && (!dominates(gear, other) || other.id < id) && canWear(other));
    return better?.id ?? null;
  };

  const decide = (id: string): { role: BankRole; reason: string } => {
    const item = index.item(id);
    const uses = index.uses(id);
    const quest = uses.find((use) => use.type === 'Quest' && !['complete', 'finished'].includes(quests.get(use.id)?.status ?? 'complete'));
    if (quest) return { role: 'quest', reason: `For ${quests.get(quest.id)?.name ?? quest.name}` };
    const key = keys.get(id);
    if (key) return { role: 'key', reason: key.toolbelt ? `In your toolbelt for ${key.name}` : `Wear it for ${key.name}` };
    const others = uses.filter((use) => use.type !== 'Quest');
    const now = others.filter((use) => accessible(use) === true);
    if (now.length > 0) return { role: 'now', reason: describeUse(now[0]) + (now.length > 1 ? ` and ${now.length - 1} more` : '') };
    const later = others.filter((use) => accessible(use) === false);
    if (later.length > 0) return { role: 'later', reason: describeUse(later[0]) + (later.length > 1 ? ` and ${later.length - 1} more` : '') };
    const animals = bait.get(id);
    if (animals) return { role: 'consumable', reason: `Hunting bait for ${animals[0]}${animals.length > 1 ? ` and ${animals.length - 1} more` : ''}` };
    const capabilities = Object.keys((item?.Capabilities as Record<string, unknown> | undefined) ?? {}).map(shortId);
    if (capabilities.includes('Equipment')) {
      const better = outgrownBy(id);
      if (better) return { role: 'outgrown', reason: `Your ${context.name('Item', better)} is as good or better on every stat` };
      return { role: 'gear', reason: gearReason(item!, context) };
    }
    if (capabilities.includes('Toolbelt')) return { role: 'tool', reason: 'Toolbelt item' };
    if (capabilities.includes('Openable')) return { role: 'open', reason: 'Open it for what is inside' };
    if (capabilities.length > 0) return { role: 'consumable', reason: capabilities.map((name) => name.replace(/([a-z])([A-Z])/g, '$1 $2')).join(', ') };
    if (collectables.has(id)) return { role: 'keepsake', reason: `Collectable from ${collectables.get(id)!.name}` };
    // Other skills' collectables carry no flag; the game names them all "…Collectable".
    if (id.endsWith('Collectable')) {
      const source = index.sources(id)[0];
      return { role: 'keepsake', reason: source ? `Collectable from ${source.skill ? `${source.skill}: ` : ''}${source.name}` : 'Collectable' };
    }
    if (found.has(id)) return { role: 'sell', reason: `Finding one was enough for ${found.get(id)}` };
    const finished = uses.find((use) => use.type === 'Quest');
    if (finished) return { role: 'sell', reason: `Only for ${quests.get(finished.id)?.name ?? finished.name}, which you finished` };
    return { role: 'sell', reason: 'Nothing uses it' };
  };

  const classify = (id: string) => {
    const known = roles.get(id);
    if (known) return known;
    const result = decide(id);
    roles.set(id, result);
    return result;
  };
  const verdict = (id: string) => {
    const wornAt = worn.get(id);
    if (wornAt) return { verdict: 'worn' as const, reason: wornAt };
    const { role, reason } = classify(id);
    const verdict = role === 'sell' || role === 'keepsake' ? 'no use' as const : role === 'outgrown' ? 'outgrown' as const
      : role === 'gear' || role === 'tool' ? 'spare' as const : 'useful' as const;
    return { verdict, reason };
  };
  return { classify, verdict };
}

export function bankReport(data: GameDataPackage, context: ProgressContext): BankReport {
  const save = context.save;
  const index = itemIndex(data);
  const space = bankSpace(data, context);
  const { classify, verdict } = bankClassifier(data, context);

  const layout = save.bank.layout;
  const stacks = layout
    ? layout.tabs.flatMap((tab, tabIndex) => tab.stacks.map((stack) => ({ ...stack, tab: tabIndex as number | null })))
    : Object.entries(save.bank.items).map(([item, quantity]) => ({ item, quantity, placeholder: false, locked: false, tab: null as number | null }));
  const entries: BankEntry[] = [];
  const empty: EmptyPlaceholder[] = [];
  const seen = new Set<string>();
  for (const stack of stacks) {
    const item = index.item(stack.item);
    const name = context.name('Item', stack.item);
    const { role, reason } = classify(stack.item);
    if (stack.quantity <= 0) {
      empty.push({ item: stack.item, name, tab: stack.tab ?? 0, ...verdict(stack.item) });
      continue;
    }
    // The game keeps one stack per item; merge any duplicates an older layout left.
    if (seen.has(stack.item)) {
      const existing = entries.find((entry) => entry.item === stack.item)!;
      existing.quantity += stack.quantity;
      continue;
    }
    seen.add(stack.item);
    const skills = [...new Set(bankTags(item).map((tag) => shortId(tag.BankTag ?? '')).filter(Boolean))];
    entries.push({
      item: stack.item, name, quantity: stack.quantity, tab: stack.tab, placeholder: stack.placeholder, locked: stack.locked,
      value: itemValue(item), role, reason, skills,
    });
  }

  const tabs: BankTabSummary[] = (layout?.tabs ?? []).map((tab, tabIndex) => {
    const collects = tab.affinities.map((affinity) => ({ skill: affinity.tag, products: affinity.products, ingredients: affinity.ingredients }));
    const matches = (itemId: string) => bankTags(index.item(itemId)).some((tag) => collects.some((affinity) => affinity.skill === shortId(tag.BankTag ?? '')
      && ((affinity.products && tag.IsProduct) || (affinity.ingredients && tag.IsIngredient))));
    const holding = tab.stacks.filter((stack) => stack.quantity > 0).length;
    return {
      index: tabIndex,
      label: tab.label,
      icon: tab.icon,
      collects,
      stacks: tab.stacks.length,
      holding,
      empty: tab.stacks.length - holding,
      matching: collects.length ? tab.stacks.filter((stack) => stack.quantity > 0 && matches(stack.item)).length : 0,
    };
  });

  return { space, entries, empty, tabs, settings: layout?.settings ?? null };
}

function gearReason(item: GameObject, context: ProgressContext): string {
  const equipment = (item.Capabilities as Record<string, { Requirements?: unknown }> | undefined)?.['MelvorBase:Equipment'];
  const result = evaluateRequirements(equipment?.Requirements ?? [], context);
  if (result.status === 'met') return 'You can wear it';
  const unmet = result.groups.find((group) => group.status !== 'met')?.options[0];
  return unmet ? `Needs ${unmet.label}` : 'You cannot wear it yet';
}

/** The game's sort orders, by the number the save stores. */
export const SORT_ORDERS = ['Default', 'Item value, high to low', 'Item value, low to high', 'Stack value, high to low',
  'Stack value, low to high', 'Quantity, high to low', 'Quantity, low to high', 'Custom'] as const;
