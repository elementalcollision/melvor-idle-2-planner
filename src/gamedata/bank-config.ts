// The game's bank layout string: read it, write it, and say what importing it would do.
//
// What the game does (checked against its own code, December 2026):
// - The string is Base64 of zlib-compressed UTF-8 JSON. Property names are case-sensitive and
//   PascalCase; enums are numbers; unknown properties are ignored and missing ones keep their
//   defaults. Six-character codes are cloud share codes instead, fetched from the game's server.
// - Export lists every stack, tab by tab, with its tab, placeholder flag and lock. No quantities.
// - Import moves every stack to the first tab, rebuilds the tabs (at most 50), then goes through
//   the items in order: it remembers each one's tab and position, sets its lock and placeholder
//   flag, and moves its stack. An unknown item is skipped, a tab number out of range means the
//   first tab, and a skill the bank doesn't know is dropped from a tab. Stacks the string doesn't
//   list stay in the first tab. Turning an item's placeholder flag off removes its stack if it is
//   empty, which frees the slot. Import then locks the layout.
// - A new item goes to the first tab that collects one of its skills (made by it, or used by it),
//   else to the tab the last import gave it, else to the bank's "new items" tab.

import { z } from 'zod';
import type { DecodedSave } from '../schemas/save';
import type { GameDataPackage, GameObject } from './game-data';
import { itemIndex } from './item-sources';
import { shortId } from './requirements';

/** The game's limit on bank tabs. */
export const MAX_BANK_TABS = 50;
/** The layout-string version the game writes (BankConfigurationVersion.V2). */
export const BANK_CONFIG_VERSION = 1;
const MAX_STRING_LENGTH = 4_000_000;
const MAX_JSON_BYTES = 32_000_000;

export interface BankConfigTab {
  label: string;
  icon: string | null;
  affinities: { tag: string; products: boolean; ingredients: boolean }[];
}

export interface BankConfigItem {
  item: string;
  tab: number;
  placeholder: boolean;
  locked: boolean;
}

/** A bank layout, as the game's string holds it, with ids kept short like the rest of the planner. */
export interface BankConfig {
  version: number;
  name: string;
  autoSort: boolean;
  automaticPlaceholders: boolean;
  sorting: number;
  tabs: BankConfigTab[];
  items: BankConfigItem[];
}

const text = (max: number) => z.string().max(max).nullish();
const rawConfigSchema = z.object({
  Version: z.number().int().optional(),
  DisplayName: text(1000),
  AutoSort: z.boolean().optional(),
  AutomaticItemPlaceholder: z.boolean().optional(),
  ItemSortingType: z.number().int().optional(),
  BankTabsInOrder: z.array(z.object({
    Label: text(1000),
    Affinities: z.array(z.object({ TagId: text(300), Products: z.boolean().optional(), Ingredients: z.boolean().optional() })).max(500).nullish(),
    IconItemId: text(300),
  })).max(1000).nullish(),
  ItemsInOrder: z.array(z.object({
    Id: text(300),
    BankTabIndex: z.number().int().optional(),
    IsPlaceholder: z.boolean().optional(),
    IsLocked: z.boolean().optional(),
  })).max(200_000).nullish(),
});

export class BankStringError extends Error {}

async function readAll(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new BankStringError('This string unpacks to more data than any bank layout needs.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const through = (bytes: Uint8Array, stream: CompressionStream | DecompressionStream, limit: number) =>
  readAll(new Blob([bytes as BlobPart]).stream().pipeThrough(stream), limit);

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Reads a layout string copied from the game. Throws BankStringError with a reason a player can act on. */
export async function readBankString(input: string): Promise<BankConfig> {
  const value = input.replace(/\s+/g, '');
  if (!value) throw new BankStringError('Paste a bank layout string first.');
  if (value.length > MAX_STRING_LENGTH) throw new BankStringError('This is far longer than any bank layout string.');
  if (value.length === 6) {
    throw new BankStringError('That is a cloud share code, which only the game can look up. Paste the full layout string instead.');
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new BankStringError('This is not a bank layout string: it has characters the game never writes in one.');
  let json: string;
  try {
    const bytes = await through(fromBase64(value), new DecompressionStream('deflate'), MAX_JSON_BYTES);
    json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    if (error instanceof BankStringError) throw error;
    throw new BankStringError('This string did not unpack. Check that the whole string was copied.');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new BankStringError('This string unpacked, but what is inside is not a bank layout.');
  }
  const parsed = rawConfigSchema.safeParse(raw);
  if (!parsed.success || raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BankStringError('This string unpacked, but it does not have the shape of a bank layout.');
  }
  const config = parsed.data;
  return {
    version: config.Version ?? BANK_CONFIG_VERSION,
    name: config.DisplayName ?? '',
    autoSort: config.AutoSort ?? false,
    automaticPlaceholders: config.AutomaticItemPlaceholder ?? false,
    sorting: config.ItemSortingType ?? 0,
    tabs: (config.BankTabsInOrder ?? []).map((tab) => ({
      label: tab.Label ?? '',
      icon: tab.IconItemId ? shortId(tab.IconItemId) : null,
      affinities: (tab.Affinities ?? []).filter((affinity) => affinity.TagId)
        .map((affinity) => ({ tag: shortId(affinity.TagId!), products: affinity.Products ?? false, ingredients: affinity.Ingredients ?? false })),
    })),
    items: (config.ItemsInOrder ?? []).filter((item) => item.Id).map((item) => ({
      item: shortId(item.Id!), tab: item.BankTabIndex ?? 0, placeholder: item.IsPlaceholder ?? false, locked: item.IsLocked ?? false,
    })),
  };
}

const fullId = (id: string, namespace: string) => (id.includes(':') ? id : `${namespace}:${id}`);

/** Writes a layout as the string the game imports. */
export async function writeBankString(config: BankConfig, namespace = 'MelvorBase'): Promise<string> {
  // Same property order as the game's own export.
  const json = JSON.stringify({
    Version: config.version,
    DisplayName: config.name,
    AutoSort: config.autoSort,
    AutomaticItemPlaceholder: config.automaticPlaceholders,
    ItemSortingType: config.sorting,
    BankTabsInOrder: config.tabs.map((tab) => ({
      Label: tab.label,
      Affinities: tab.affinities.map((affinity) => ({ TagId: fullId(affinity.tag, namespace), Products: affinity.products, Ingredients: affinity.ingredients })),
      IconItemId: tab.icon ? fullId(tab.icon, namespace) : null,
    })),
    ItemsInOrder: config.items.map((item) => ({
      Id: fullId(item.item, namespace), BankTabIndex: item.tab, IsPlaceholder: item.placeholder, IsLocked: item.locked,
    })),
  });
  return toBase64(await through(new TextEncoder().encode(json), new CompressionStream('deflate'), MAX_JSON_BYTES));
}

export interface BankStack {
  item: string;
  quantity: number;
  tab: number;
  placeholder: boolean;
  locked: boolean;
}

/** Every stack in the bank, tab by tab; without a saved layout, one per item in the first tab. */
export function bankStacks(save: DecodedSave): BankStack[] {
  const layout = save.bank.layout;
  if (!layout) return Object.entries(save.bank.items).map(([item, quantity]) => ({ item, quantity, tab: 0, placeholder: false, locked: false }));
  return layout.tabs.flatMap((tab, index) => tab.stacks.map((stack) => ({ ...stack, tab: index })));
}

/** The bank's layout as the game would export it. Null when the save has no layout. */
export function configFromSave(save: DecodedSave, name: string): BankConfig | null {
  const layout = save.bank.layout;
  if (!layout) return null;
  const tabOf = new Map<string, number>();
  layout.tabs.forEach((tab, index) => tab.stacks.forEach((stack) => {
    if (!tabOf.has(stack.item)) tabOf.set(stack.item, index);
  }));
  return {
    version: BANK_CONFIG_VERSION,
    name,
    autoSort: layout.settings?.autoSort ?? false,
    automaticPlaceholders: layout.settings?.automaticPlaceholders ?? false,
    sorting: layout.settings?.sorting ?? 0,
    tabs: layout.tabs.map((tab) => ({ label: tab.label, icon: tab.icon, affinities: tab.affinities.map((affinity) => ({ ...affinity })) })),
    items: layout.tabs.flatMap((tab) => tab.stacks.map((stack) => ({
      item: stack.item, tab: tabOf.get(stack.item) ?? 0, placeholder: stack.placeholder, locked: stack.locked,
    }))),
  };
}

interface ItemTag { BankTag?: string; IsProduct?: boolean; IsIngredient?: boolean }

/** The skills the bank can collect: the game's bank tags. Null when the game data doesn't list them. */
export function bankSkills(data: GameDataPackage): string[] | null {
  const tags = (data.EntityConfig?.[`${data.Namespace}:Bank`] as { BankTags?: { Id?: string }[] } | undefined)?.BankTags;
  return Array.isArray(tags) ? tags.map((tag) => shortId(tag.Id ?? '')).filter(Boolean) : null;
}

/** An item's bank tags, limited to the skills the bank knows. */
export function itemSkills(item: GameObject | undefined, known: Set<string> | null): { skill: string; product: boolean; ingredient: boolean }[] {
  const tags = Array.isArray(item?.BankTags) ? item.BankTags as ItemTag[] : [];
  return tags.map((tag) => ({ skill: shortId(tag.BankTag ?? ''), product: tag.IsProduct ?? false, ingredient: tag.IsIngredient ?? false }))
    .filter((tag) => tag.skill && (!known || known.has(tag.skill)));
}

/** Where the game sends an item that has no stack: the first tab collecting one of its skills, or null. */
export function routeItem(tabs: BankConfigTab[], tags: { skill: string; product: boolean; ingredient: boolean }[]): number | null {
  for (let index = 0; index < tabs.length; index++) {
    const collects = tabs[index].affinities;
    if (tags.some((tag) => collects.some((affinity) => affinity.tag === tag.skill
      && ((tag.product && affinity.products) || (tag.ingredient && affinity.ingredients))))) return index;
  }
  return null;
}

export interface ConfigTabEffect {
  label: string;
  icon: string | null;
  collects: BankConfigTab['affinities'];
  /** Items the layout puts here, in its order. */
  items: string[];
  /** Stacks from your bank that will sit here: holding items, and empty placeholders that stay. */
  holding: number;
  empty: number;
  /** Empty placeholders listed here that importing removes. */
  freed: number;
  /** Listed items you have no stack of yet. */
  toCome: number;
}

export interface ConfigEffect {
  tabs: ConfigTabEffect[];
  /** More tabs than the game allows: the extra ones are not made. */
  tooManyTabs: boolean;
  /** Item ids the game doesn't know; it skips them. */
  unknownItems: string[];
  /** Skills the bank doesn't know; the game drops them from their tabs. */
  unknownSkills: string[];
  /** Items pointing at a tab that doesn't exist; they go to the first tab. */
  badTabs: number;
  /** Items listed more than once; only the first counts. */
  duplicates: number;
  /** Stacks in your bank the layout doesn't list; they stay in the first tab. */
  notListed: string[];
  /** Listed items you have no stack of; the game only remembers their tab. */
  notHeld: number;
  /** Empty placeholders whose flag goes off: the game removes them. */
  freed: string[];
  /** Stacks holding items whose placeholder flag goes off: their slot goes when they run out. */
  placeholdersOff: number;
  /** Items without a placeholder that would come back to another tab after running out:
   * the game sends a returning item to the first tab collecting one of its skills. */
  rerouted: { item: string; tab: number; route: number }[];
  /** Stacks in use after importing. */
  usedAfter: number;
  /** The layout is the bank as it stands: same tabs, items, order and flags. */
  sameAsBank: boolean;
}

/** What importing a layout would do to the bank in this save. */
export function configEffect(config: BankConfig, data: GameDataPackage, save: DecodedSave): ConfigEffect {
  const index = itemIndex(data);
  const knownSkills = bankSkills(data);
  const known = knownSkills ? new Set(knownSkills) : null;
  const stacks = bankStacks(save);
  const stackOf = new Map<string, BankStack>();
  for (const stack of stacks) if (!stackOf.has(stack.item)) stackOf.set(stack.item, stack);

  const tabCount = Math.min(Math.max(config.tabs.length, 1), MAX_BANK_TABS);
  const tabs: ConfigTabEffect[] = Array.from({ length: tabCount }, (_, i) => {
    const tab = config.tabs[i] ?? { label: '', icon: null, affinities: [] };
    return {
      label: tab.label, icon: tab.icon,
      collects: tab.affinities.filter((affinity) => !known || known.has(affinity.tag)),
      items: [], holding: 0, empty: 0, freed: 0, toCome: 0,
    };
  });
  const unknownSkills = [...new Set(config.tabs.flatMap((tab) => tab.affinities.map((affinity) => affinity.tag)).filter((tag) => known && !known.has(tag)))];
  const routingTabs = tabs.map((tab) => ({ label: tab.label, icon: tab.icon, affinities: tab.collects }));

  const unknownItems: string[] = [];
  const freed: string[] = [];
  const rerouted: ConfigEffect['rerouted'] = [];
  const seen = new Set<string>();
  let badTabs = 0;
  let duplicates = 0;
  let notHeld = 0;
  let placeholdersOff = 0;
  for (const entry of config.items) {
    const item = index.item(entry.item);
    if (!item) {
      unknownItems.push(entry.item);
      continue;
    }
    if (seen.has(entry.item)) {
      duplicates++;
      continue;
    }
    seen.add(entry.item);
    const tab = entry.tab >= 0 && entry.tab < tabCount ? entry.tab : 0;
    if (tab !== entry.tab) badTabs++;
    tabs[tab].items.push(entry.item);
    if (!entry.placeholder) {
      const route = routeItem(routingTabs, itemSkills(item, known));
      if (route !== null && route !== tab) rerouted.push({ item: entry.item, tab, route });
    }
    const stack = stackOf.get(entry.item);
    if (!stack) {
      notHeld++;
      tabs[tab].toCome++;
      continue;
    }
    if (stack.quantity <= 0 && !entry.placeholder) {
      freed.push(entry.item);
      tabs[tab].freed++;
      continue;
    }
    if (stack.quantity > 0 && stack.placeholder && !entry.placeholder) placeholdersOff++;
    if (stack.quantity > 0) tabs[tab].holding++;
    else tabs[tab].empty++;
  }
  const notListed: string[] = [];
  for (const stack of stackOf.values()) {
    if (seen.has(stack.item) || !index.item(stack.item)) continue;
    notListed.push(stack.item);
    if (stack.quantity > 0) tabs[0].holding++;
    else tabs[0].empty++;
  }

  const current = configFromSave(save, config.name);
  const sameAsBank = current !== null && sameLayout(current, config);
  return {
    tabs, tooManyTabs: config.tabs.length > MAX_BANK_TABS, unknownItems, unknownSkills, badTabs, duplicates, notListed, notHeld,
    freed, placeholdersOff, rerouted, usedAfter: stacks.length - freed.length, sameAsBank,
  };
}

function sameLayout(a: BankConfig, b: BankConfig): boolean {
  if (a.tabs.length !== b.tabs.length || a.items.length !== b.items.length) return false;
  if (a.autoSort !== b.autoSort || a.automaticPlaceholders !== b.automaticPlaceholders || a.sorting !== b.sorting) return false;
  const tabKey = (tab: BankConfigTab) => JSON.stringify([tab.label, tab.icon, tab.affinities.map((x) => [x.tag, x.products, x.ingredients])]);
  if (a.tabs.some((tab, i) => tabKey(tab) !== tabKey(b.tabs[i]))) return false;
  return a.items.every((item, i) => {
    const other = b.items[i];
    return item.item === other.item && item.tab === other.tab && item.placeholder === other.placeholder && item.locked === other.locked;
  });
}
