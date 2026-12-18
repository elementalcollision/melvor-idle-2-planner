// Ways to improve a bank layout before handing it back to the game as a string.
// Each takes a layout (from the save or a pasted string) and returns a new one; nothing here
// touches the save. See bank-config.ts for what the game does on import.

import type { DecodedSave } from '../schemas/save';
import type { BankClassifier, BankRole } from './bank';
import {
  bankSkills, bankStacks, itemSkills, MAX_BANK_TABS, routeItem, type BankConfig, type BankConfigItem, type BankConfigTab,
} from './bank-config';
import type { GameDataPackage } from './game-data';
import { itemIndex } from './item-sources';
import { shortId } from './requirements';

export interface TidyOptions {
  /** Items nothing in the game uses any more, and collectables: placeholders off, held or not. */
  noUse: boolean;
  /** Empty placeholders of gear and tools you aren't wearing. */
  spare: boolean;
  /** Empty placeholders of what you wear or keep in a toolbelt; it comes back to the same tab. */
  worn: boolean;
  /** Gear you have outgrown: placeholders off, held or not, so selling it frees the slot. */
  outgrown: boolean;
}

/** Turns placeholder flags off where keeping the slot does nothing for you. Tabs and order stay. */
export function tidyPlaceholders(config: BankConfig, save: DecodedSave, classifier: BankClassifier, options: TidyOptions): BankConfig {
  const held = new Set(bankStacks(save).filter((stack) => stack.quantity > 0).map((stack) => stack.item));
  return {
    ...config,
    items: config.items.map((entry) => {
      if (!entry.placeholder || entry.locked) return entry;
      const { verdict } = classifier.verdict(entry.item);
      const empty = !held.has(entry.item);
      const drop = (options.noUse && verdict === 'no use') || (options.outgrown && verdict === 'outgrown')
        || (empty && options.spare && verdict === 'spare') || (empty && options.worn && verdict === 'worn');
      return drop ? { ...entry, placeholder: false } : entry;
    }),
  };
}

/** Keeps your tabs and moves each item to the tab the game sends it to: the first tab collecting one of its
 * skills. Items no tab collects stay where they are. Fixes items that would jump tabs after running out. */
export function sortIntoTabs(config: BankConfig, data: GameDataPackage): BankConfig {
  const index = itemIndex(data);
  const order = bankSkills(data);
  const known = order ? new Set(order) : null;
  // The game drops affinities for skills its bank doesn't know, so route as it would.
  const tabs = config.tabs.map((tab) => ({ ...tab, affinities: tab.affinities.filter((affinity) => !known || known.has(affinity.tag)) }));
  return {
    ...config,
    items: config.items.map((entry) => {
      const route = routeItem(tabs, itemSkills(index.item(entry.item), known));
      return route === null || route === entry.tab ? entry : { ...entry, tab: route };
    }),
  };
}

export interface LockOptions {
  /** Also lock ingredients, consumables and chests: items you still use but might sell some of. */
  using: boolean;
  /** Unlock everything else. */
  unlockRest: boolean;
}

const MUST_KEEP = new Set<BankRole>(['quest', 'key', 'keepsake']);
const STILL_USED = new Set<BankRole>(['now', 'later', 'consumable', 'open']);

/** Locks items you must keep: quest hand-ins, keys, what you wear and collectables, and with `using` items you
 * still use. In the game a locked item can't be sold, and selling selected items skips it. Empty placeholders
 * that are being removed are left alone. */
export function lockNeeded(config: BankConfig, save: DecodedSave, classifier: BankClassifier, options: LockOptions): BankConfig {
  const held = new Set(bankStacks(save).filter((stack) => stack.quantity > 0).map((stack) => stack.item));
  return {
    ...config,
    items: config.items.map((entry) => {
      if (!held.has(entry.item) && !entry.placeholder) return entry;
      const role = classifier.classify(entry.item).role;
      const need = classifier.verdict(entry.item).verdict === 'worn' || MUST_KEEP.has(role) || (options.using && STILL_USED.has(role));
      const locked = need || (entry.locked && !options.unlockRest);
      return locked === entry.locked ? entry : { ...entry, locked };
    }),
  };
}

export interface RebuildOptions {
  /** Most tabs to use, the fixed ones included (at most 50). */
  maxTabs: number;
  /** Gear and lasting toolbelt tools in tabs of their own, rather than with the skill that makes them.
   * Toolbelt items the game uses up (potions, catalysts) stay with their skill. */
  gearApart: boolean;
  /** Items nothing uses and gear you have outgrown in a last tab, ready to sell. */
  sellApart: boolean;
  /** Order each tab by what its items are for, and switch the bank to custom sort so the order holds. */
  orderByUse: boolean;
}

/** The game's custom sort, the last of its sort orders. */
export const CUSTOM_SORT = 7;

type Group = { key: string; skills: string[]; items: string[] };

const FIXED_LABELS: Record<string, string> = { gear: 'Gear', tools: 'Tools', other: 'Other', sell: 'To sell' };
const FIXED_ORDER = ['gear', 'tools', 'other', 'sell'];
const BROAD_SKILLS = new Set(['Shop', 'Thieving', 'Combat', 'Bank']);
const ROLE_ORDER: BankRole[] = ['now', 'later', 'quest', 'key', 'consumable', 'open', 'gear', 'tool', 'keepsake', 'outgrown', 'sell'];

function skillLabel(skills: string[]): string {
  if (skills.length === 1) return skills[0];
  if (skills.length === 2) return `${skills[0]} & ${skills[1]}`;
  return `${skills[0]}, ${skills[1]} +${skills.length - 2}`;
}

/**
 * Regroups the items into tabs by the skill that makes them, each tab collecting its skills so
 * new items land in it too. Small skills share a tab with the skill their items overlap most.
 * Placeholder flags and locks stay as they were.
 */
export function rebuildTabs(config: BankConfig, data: GameDataPackage, save: DecodedSave, classifier: BankClassifier, options: RebuildOptions): BankConfig {
  const index = itemIndex(data);
  const order = bankSkills(data);
  const known = order ? new Set(order) : null;
  const skillRank = (skill: string) => (order ? order.indexOf(skill) : 0);
  const gameOrder = new Map((data.Objects.Item ?? []).map((item, i) => [item.Id, i]));

  // Everything listed, then any stack the layout left out, so nothing is stranded in the first tab.
  const entries = new Map<string, BankConfigItem>();
  for (const entry of config.items) if (index.item(entry.item) && !entries.has(entry.item)) entries.set(entry.item, entry);
  for (const stack of bankStacks(save)) {
    if (!entries.has(stack.item) && index.item(stack.item)) entries.set(stack.item, { item: stack.item, tab: 0, placeholder: stack.placeholder, locked: stack.locked });
  }

  const fixedGroup = (id: string): string | null => {
    const role = classifier.classify(id).role;
    if (options.sellApart && (role === 'sell' || role === 'outgrown')) return 'sell';
    if (options.gearApart) {
      const capabilities = (index.item(id)?.Capabilities as Record<string, { ConsumesOn?: unknown } | undefined> | undefined) ?? {};
      const has = (name: string) => Object.keys(capabilities).some((key) => shortId(key) === name);
      if (has('Equipment')) return 'gear';
      const toolbelt = Object.entries(capabilities).find(([key]) => shortId(key) === 'Toolbelt')?.[1];
      if (toolbelt && !toolbelt.ConsumesOn) return 'tools';
    }
    return null;
  };
  const homeSkill = (id: string): string | null => {
    const tags = itemSkills(index.item(id), known);
    return tags.find((tag) => tag.product)?.skill ?? tags.find((tag) => tag.ingredient)?.skill ?? null;
  };

  const fixed = new Map<string, string[]>();
  const bySkill = new Map<string, string[]>();
  for (const id of entries.keys()) {
    const group = fixedGroup(id) ?? (homeSkill(id) === null ? 'other' : null);
    if (group) fixed.set(group, [...(fixed.get(group) ?? []), id]);
    else bySkill.set(homeSkill(id)!, [...(bySkill.get(homeSkill(id)!) ?? []), id]);
  }

  // Fit the skill groups into the tabs left. Join the two groups whose skills share the most of
  // the game's items (Fishing and Cooking, Mining and Smithing), among pairs that would still make
  // a tab of about average size; when no such pair is related, join the two smallest.
  const fixedCount = FIXED_ORDER.filter((key) => fixed.has(key)).length;
  const budget = Math.max(1, Math.min(MAX_BANK_TABS, Math.round(options.maxTabs)) - fixedCount);
  let groups: Group[] = [...bySkill.entries()].map(([skill, items]) => ({ key: skill, skills: [skill], items: [...items] }));
  const shared = new Map<string, number>();
  const tagged = new Map<string, number>();
  for (const item of data.Objects.Item ?? []) {
    const skills = [...new Set(itemSkills(item, known).map((tag) => tag.skill))];
    for (const a of skills) {
      tagged.set(a, (tagged.get(a) ?? 0) + 1);
      for (const b of skills) if (a !== b) shared.set(`${a}|${b}`, (shared.get(`${a}|${b}`) ?? 0) + 1);
    }
  }
  const total = (group: Group) => group.skills.reduce((sum, skill) => sum + (tagged.get(skill) ?? 0), 0);
  const related = (a: Group, b: Group) => {
    const common = a.skills.reduce((sum, x) => sum + b.skills.reduce((inner, y) => inner + (shared.get(`${x}|${y}`) ?? 0), 0), 0);
    return common / Math.sqrt(Math.max(1, total(a) * total(b)));
  };
  const target = Math.ceil(1.5 * groups.reduce((sum, group) => sum + group.items.length, 0) / budget);
  while (groups.length > budget) {
    groups.sort((a, b) => skillRank(a.key) - skillRank(b.key));
    let pair: [number, number] = [0, 1];
    let best = -Infinity;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const size = groups[i].items.length + groups[j].items.length;
        const fits = size <= target;
        const score = fits && related(groups[i], groups[j]) > 0 ? 1 + related(groups[i], groups[j]) : -size;
        if (score > best) {
          best = score;
          pair = [i, j];
        }
      }
    }
    const [keep, join] = pair;
    groups[keep].skills.push(...groups[join].skills);
    groups[keep].items.push(...groups[join].items);
    groups.splice(join, 1);
  }
  for (const group of groups) {
    const counts = new Map(group.skills.map((skill) => [skill, bySkill.get(skill)?.length ?? 0]));
    group.skills.sort((a, b) => counts.get(b)! - counts.get(a)! || skillRank(a) - skillRank(b));
  }
  // Tabs are in the game's skill order, except that tabs collecting a skill whose items mostly
  // come from elsewhere (bought, stolen, dropped) go after the rest, so that, when an item is
  // made by one skill and also sold or dropped by another, it goes to its maker's tab.
  const broad = (group: Group) => (group.skills.some((skill) => BROAD_SKILLS.has(skill)) ? 1 : 0);
  groups.sort((a, b) => broad(a) - broad(b) || Math.min(...a.skills.map(skillRank)) - Math.min(...b.skills.map(skillRank)));

  // Skill tabs collect what their skills make, so the game sends new items to the same place.
  // Each item goes where the game itself would route it; a tab left with nothing is dropped.
  const skillItems = groups.flatMap((group) => group.items.map((id) => [id, group] as const));
  let tabs: (BankConfigTab & { key: string })[] = [];
  let members: string[][] = [];
  for (let pass = 0; pass < 3; pass++) {
    tabs = [
      ...groups.map((group) => ({
        key: group.key, label: skillLabel(group.skills), icon: null,
        affinities: group.skills.map((skill) => ({ tag: skill, products: true, ingredients: false })),
      })),
      ...FIXED_ORDER.filter((key) => fixed.has(key)).map((key) => ({ key, label: FIXED_LABELS[key], icon: null, affinities: [] })),
    ];
    members = tabs.map(() => []);
    for (const [id, group] of skillItems) {
      const route = routeItem(tabs, itemSkills(index.item(id), known));
      // A group is only dropped when every item of it went elsewhere, so its home is always there.
      members[route ?? Math.max(0, groups.indexOf(group))].push(id);
    }
    tabs.forEach((tab, i) => {
      if (i >= groups.length) members[i].push(...fixed.get(tab.key)!);
    });
    const emptyGroups = groups.filter((_, i) => members[i].length === 0);
    if (emptyGroups.length === 0) break;
    groups = groups.filter((group) => !emptyGroups.includes(group));
  }

  // Within a tab: by what the items are for, or as the layout had them (new ones last, in the game's order).
  const listed = new Map(config.items.map((entry, i) => [entry.item, i]));
  const position = (id: string) => listed.get(id) ?? config.items.length + (gameOrder.get(id) ?? 0);
  const roleRank = (id: string) => ROLE_ORDER.indexOf(classifier.classify(id).role);
  const compare = options.orderByUse
    ? (a: string, b: string) => roleRank(a) - roleRank(b) || (gameOrder.get(a) ?? 0) - (gameOrder.get(b) ?? 0)
    : (a: string, b: string) => position(a) - position(b);
  // A tab's icon: the first thing its main skill makes, in the game's own item order.
  const firstInGame = (ids: string[]) => ids.reduce<string | null>((best, id) => (best === null || (gameOrder.get(id) ?? 0) < (gameOrder.get(best) ?? 0) ? id : best), null);
  const items: BankConfigItem[] = [];
  tabs.forEach((tab, i) => {
    const list = members[i].sort(compare);
    const main = tab.affinities[0]?.tag;
    const made = main ? list.filter((id) => itemSkills(index.item(id), known).some((tag) => tag.skill === main && tag.product)) : [];
    tab.icon = firstInGame(made.length > 0 ? made : list);
    for (const id of list) items.push({ ...entries.get(id)!, tab: i });
  });
  return {
    ...config,
    sorting: options.orderByUse ? CUSTOM_SORT : config.sorting,
    tabs: tabs.map(({ key: _key, ...tab }) => tab),
    items,
  };
}
