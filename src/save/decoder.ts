// Read-only Melvor Idle 2 save decoder that runs in the browser.
//
// Ported from the original Rust decoder (src-tauri/src/save_decoder.rs), which
// adapted Idlewatch's documented layout (MIT, see THIRD_PARTY_NOTICES.md). The
// decompressed save is little-endian .NET BinaryWriter data: a header followed
// by a table of entities, each holding a table of named components.
//
// Unlike the Rust version, component parsers are not gated on an exact save
// version. Every parser is strict (it must consume its payload exactly and
// produce plausible values), so a layout change makes that one component
// "unknown" instead of rejecting the save or waiting for a code update.

import type { DecodedSave } from '../schemas/save';
import { browserDecompressor, MAX_COMPRESSED_BYTES, type Decompressor } from './brotli';

/**
 * Save versions whose component layouts have been checked: 29 and 34 against
 * real saves in this port, 32 and 33 by the original desktop decoder.
 */
export const VERIFIED_SAVE_VERSIONS: readonly number[] = [29, 32, 33, 34];

/** Components the planner depends on; losing one is worth telling the user about. */
const CORE_COMPONENTS = new Set(['Bank.Inventory', 'Bank.Wallet']);

const MAX_ENTRIES = 100_000;
const MAX_STRING_BYTES = 1024 * 1024;
const MAX_BASE64_BYTES = Math.ceil(MAX_COMPRESSED_BYTES / 3) * 4;
const DOTNET_UNIX_EPOCH_TICKS = 621_355_968_000_000_000n;
const TICKS_PER_MILLISECOND = 10_000n;
const TICK_MASK = 0x3fff_ffff_ffff_ffffn;

const ASTROLOGY_CONSTELLATIONS = new Set([
  'Deedree', 'Terra', 'Ameria', 'Ceedyr', 'Iridan', 'Syllia', 'Arachi', 'Hyden', 'Vale', 'Ko', 'Tellus', 'Qimican',
]);
const AGILITY_TECHNIQUES = new Set(['Climbing', 'Jumping', 'Evading', 'Balancing', 'Rappelling']);
const TOOLBELT_SKILLS = {
  'MelvorBase:Woodcutting': 'woodcuttingToolbelt',
  'MelvorBase:Mining': 'miningToolbelt',
  'MelvorBase:Fishing': 'fishingToolbelt',
  'MelvorBase:Thieving': 'thievingToolbelt',
} as const;

const utf8 = new TextDecoder('utf-8', { fatal: true });

export class SaveFormatError extends Error {}

class Reader {
  private position = 0;
  private readonly view: DataView;

  constructor(private readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  take(size: number): Uint8Array {
    const end = this.position + size;
    if (size < 0 || end > this.data.length) {
      throw new SaveFormatError(`Save data is truncated at byte ${this.position} of ${this.data.length} while reading ${size} bytes.`);
    }
    const bytes = this.data.subarray(this.position, end);
    this.position = end;
    return bytes;
  }

  private advance(size: number): number {
    const start = this.position;
    this.take(size);
    return start;
  }

  i32(): number {
    return this.view.getInt32(this.advance(4), true);
  }

  i64(): bigint {
    return this.view.getBigInt64(this.advance(8), true);
  }

  f64(): number {
    return this.view.getFloat64(this.advance(8), true);
  }

  byte(): number {
    return this.take(1)[0];
  }

  flag(): boolean {
    return this.byte() !== 0;
  }

  strictFlag(label: string): boolean {
    const value = this.byte();
    if (value === 0) return false;
    if (value === 1) return true;
    throw new SaveFormatError(`${label} flag is invalid.`);
  }

  count(): number {
    const count = this.i32();
    if (count < 0 || count > MAX_ENTRIES || count > this.remaining()) {
      throw new SaveFormatError('Save contains an invalid entry count.');
    }
    return count;
  }

  string(): string {
    let length = 0;
    let shift = 0;
    for (let index = 0; index < 5; index++) {
      const byte = this.byte();
      if (index === 4 && byte > 0x0f) throw new SaveFormatError('Save string length is invalid.');
      length += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) {
        if (length > MAX_STRING_BYTES) throw new SaveFormatError('Save string exceeds the maximum allowed size.');
        try {
          return utf8.decode(this.take(length));
        } catch (error) {
          if (error instanceof SaveFormatError) throw error;
          throw new SaveFormatError('Save contains invalid UTF-8 text.');
        }
      }
      shift += 7;
    }
    throw new SaveFormatError('Save string length encoding is invalid.');
  }

  table(): [string, Uint8Array][] {
    const count = this.count();
    const entries: [string, Uint8Array][] = [];
    const names = new Set<string>();
    for (let index = 0; index < count; index++) {
      const name = this.string();
      const size = this.i32();
      if (size < 0) throw new SaveFormatError('Save component has a negative size.');
      if (names.has(name)) throw new SaveFormatError('Save contains duplicate component names.');
      names.add(name);
      entries.push([name, this.take(size)]);
    }
    return entries;
  }

  remaining(): number {
    return this.data.length - this.position;
  }

  isEmpty(): boolean {
    return this.position === this.data.length;
  }

  expectEmpty(label: string) {
    if (!this.isEmpty()) throw new SaveFormatError(`${label} has an unsupported layout.`);
  }
}

function shortId(value: string): string {
  const index = value.lastIndexOf(':');
  return index === -1 ? value : value.slice(index + 1);
}

function validId(value: string): boolean {
  return value.length > 0 && value.length <= 256;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function formatUuid(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const first = view.getUint32(0, true).toString(16).padStart(8, '0');
  const second = view.getUint16(4, true).toString(16).padStart(4, '0');
  const third = view.getUint16(6, true).toString(16).padStart(4, '0');
  return `${first}-${second}-${third}-${hex(bytes.subarray(8, 10))}-${hex(bytes.subarray(10, 16))}`;
}

/** Converts a .NET DateTime.ToBinary value to an RFC 3339 UTC timestamp. */
export function datetimeFromBinary(binary: bigint): string {
  const ticks = BigInt.asUintN(64, binary) & TICK_MASK;
  const unixTicks = ticks - DOTNET_UNIX_EPOCH_TICKS;
  const milliseconds = unixTicks / TICKS_PER_MILLISECOND;
  const remainderTicks = ((unixTicks % TICKS_PER_MILLISECOND) + TICKS_PER_MILLISECOND) % TICKS_PER_MILLISECOND;
  const date = new Date(Number(milliseconds - (unixTicks < 0n && remainderTicks !== 0n ? 1n : 0n)));
  if (Number.isNaN(date.getTime())) throw new SaveFormatError('Save timestamp is outside the supported range.');
  const iso = date.toISOString();
  const fractionTicks = BigInt(date.getUTCMilliseconds()) * TICKS_PER_MILLISECOND + remainderTicks;
  const fraction = fractionTicks.toString().padStart(7, '0').replace(/0+$/, '');
  return `${iso.slice(0, 19)}${fraction ? `.${fraction}` : ''}Z`;
}

type SkillRecord = DecodedSave['skills'][number];

function parseSkill(name: string, payload: Uint8Array): SkillRecord {
  const reader = new Reader(payload);
  const xp = reader.f64();
  if (!Number.isFinite(xp) || xp < 0) throw new SaveFormatError('Skill XP is invalid.');
  let level: number | null = null;
  if (payload.length === 12) {
    level = reader.i32();
    if (level < 1 || level > 200) throw new SaveFormatError('Stored skill level is outside the supported range.');
  } else if (payload.length !== 8) {
    throw new SaveFormatError('Skill experience component has an unsupported layout.');
  }
  reader.expectEmpty('Skill experience component');
  return { name, level, xp };
}

function parseWallet(payload: Uint8Array): Record<string, string> {
  const reader = new Reader(payload);
  const wallet: Record<string, string> = {};
  for (let index = reader.count(); index > 0; index--) {
    const amount = reader.i64().toString();
    const item = shortId(reader.string());
    if (item in wallet) throw new SaveFormatError('Wallet contains duplicate currency identifiers.');
    wallet[item] = amount;
  }
  return wallet;
}

type Bank = DecodedSave['bank'];
type BankLayout = NonNullable<Bank['layout']>;
type BankTab = BankLayout['tabs'][number];

/**
 * How each bank tab ends, after its tags:
 * - `none`: nothing (save version 29 and earlier).
 * - `icon`: a presence flag, then the icon item's id when the flag is set
 *   (version 32 wrote only the flag; version 34 saves carry real icons).
 */
type TabTrailer = 'none' | 'icon';

/** An item id written in full ("MelvorBase:Oak_Logs"), kept short like the rest of the planner. */
function itemId(reader: Reader, label: string): string {
  const id = reader.string();
  if (!validId(id)) throw new SaveFormatError(`${label} has an invalid item id.`);
  return shortId(id);
}

/**
 * Each tab is the game's stack inventory (stack limits, then each stack's quantity, placeholder and lock flags and
 * item), followed by the tab's label, the skills it collects (products flag, ingredients flag, tag) and its icon.
 */
function readBankTab(reader: Reader, trailer: TabTrailer): BankTab {
  reader.take(14); // Stack limits: max stacks, min and max quantity, two combining flags.
  const stacks: BankTab['stacks'] = [];
  for (let index = reader.count(); index > 0; index--) {
    const quantity = reader.i32();
    const placeholder = reader.strictFlag('Bank placeholder');
    const locked = reader.strictFlag('Bank lock');
    stacks.push({ item: itemId(reader, 'A bank stack'), quantity: Math.max(0, quantity), placeholder, locked });
  }
  const label = reader.string().slice(0, 256);
  const affinities: BankTab['affinities'] = [];
  for (let index = reader.count(); index > 0; index--) {
    const products = reader.strictFlag('Bank tab products');
    const ingredients = reader.strictFlag('Bank tab ingredients');
    const tag = reader.string();
    if (!validId(tag)) throw new SaveFormatError('Bank tab skill is invalid.');
    affinities.push({ tag: shortId(tag), products, ingredients });
  }
  let icon: string | null = null;
  if (trailer === 'icon' && reader.strictFlag('Bank tab icon')) icon = itemId(reader, 'Bank tab icon');
  return { label, icon, affinities, stacks };
}

/**
 * Bank-wide settings that save version 34 writes after the tabs: locked items, each item's home tab, the custom
 * order, items kept as placeholders, then the configuration-locked, auto-sort and automatic-placeholder switches
 * and the sort order. The section must be read exactly or it is ignored.
 */
function readBankSettings(reader: Reader): BankLayout['settings'] {
  const lockedItems: string[] = [];
  for (let index = reader.count(); index > 0; index--) lockedItems.push(itemId(reader, 'A locked bank item'));
  const itemTabs: Record<string, number> = {};
  for (let index = reader.count(); index > 0; index--) {
    const tab = reader.i32();
    const item = itemId(reader, 'A bank item tab');
    if (tab < 0 || tab > 255) throw new SaveFormatError('A bank item tab is out of range.');
    itemTabs[item] = tab;
  }
  const customOrder: Record<string, number> = {};
  for (let index = reader.count(); index > 0; index--) {
    const order = reader.i32();
    customOrder[itemId(reader, 'A bank sort entry')] = order;
  }
  const placeholderItems: string[] = [];
  for (let index = reader.count(); index > 0; index--) placeholderItems.push(itemId(reader, 'A bank placeholder'));
  const configurationLocked = reader.strictFlag('Bank configuration lock');
  const autoSort = reader.strictFlag('Bank auto-sort');
  const automaticPlaceholders = reader.strictFlag('Bank automatic placeholders');
  const sorting = reader.i32();
  if (sorting < -1 || sorting > 64) throw new SaveFormatError('Bank sort order is out of range.');
  reader.expectEmpty('Bank settings');
  return { lockedItems, itemTabs, customOrder, placeholderItems, configurationLocked, autoSort, automaticPlaceholders, sorting };
}

function parseInventoryLayout(payload: Uint8Array, trailer: TabTrailer): Bank {
  const reader = new Reader(payload);
  const newItemTab = reader.i32();
  const tabCount = reader.count();
  const tabs: BankTab[] = [];
  for (let tab = 0; tab < tabCount; tab++) tabs.push(readBankTab(reader, trailer));

  const bank: Bank = { stacks: 0, tabs: tabCount, items: {}, unknownTrailingBytes: 0 };
  for (const tab of tabs) {
    bank.stacks += tab.stacks.length;
    for (const stack of tab.stacks) {
      if (stack.quantity > 0) bank.items[stack.item] = (bank.items[stack.item] ?? 0) + stack.quantity;
    }
  }
  let settings: BankLayout['settings'] = null;
  const settingsStart = payload.length - reader.remaining();
  if (reader.remaining() > 0) {
    try {
      settings = readBankSettings(new Reader(payload.subarray(settingsStart)));
    } catch {
      // A settings layout this decoder does not know yet: keep the tabs and report the bytes.
    }
  }
  bank.unknownTrailingBytes = settings ? 0 : reader.remaining();
  bank.layout = { newItemTab, tabs, settings };
  return bank;
}

function parseInventory(payload: Uint8Array): Bank {
  let fallback: Bank | null = null;
  // Prefer the layout that consumes the payload exactly.
  for (const trailer of ['none', 'icon'] as const) {
    try {
      const bank = parseInventoryLayout(payload, trailer);
      if (bank.unknownTrailingBytes === 0) return bank;
      fallback ??= bank;
    } catch {
      // Try the next layout.
    }
  }
  if (fallback) return fallback;
  throw new SaveFormatError('Bank inventory layout is not recognized.');
}

function parseAgilityTechniques(payload: Uint8Array): Record<string, number> {
  const reader = new Reader(payload);
  const techniques: Record<string, number> = {};
  for (const [id, bytes] of reader.table()) {
    const name = shortId(id);
    if (!AGILITY_TECHNIQUES.has(name)) continue;
    if (bytes.length !== 8) throw new SaveFormatError('Agility technique experience has an unsupported layout.');
    if (name in techniques) throw new SaveFormatError('Duplicate Agility technique experience.');
    techniques[name] = parseSkill(name, bytes).xp;
  }
  reader.expectEmpty('Agility techniques');
  return techniques;
}

function parseAstrologyNodes(reader: Reader): string[] {
  const count = reader.count();
  if (count > 64) throw new SaveFormatError('Astrology node list is too long.');
  const nodes = new Set<string>();
  for (let index = 0; index < count; index++) {
    const id = reader.string();
    if (!validId(id) || nodes.has(id)) throw new SaveFormatError('Astrology node list is invalid.');
    nodes.add(id);
  }
  return [...nodes].sort();
}

type Constellations = NonNullable<DecodedSave['astrologyConstellations']>;

function parseAstrologyConstellations(payload: Uint8Array): Constellations {
  const reader = new Reader(payload);
  reader.take(16); // Started flag, action timer, and two view flags.
  const constellations: Constellations = {};
  for (const [id, bytes] of reader.table()) {
    if (!id.startsWith('MelvorBase:')) continue;
    const name = shortId(id);
    if (!ASTROLOGY_CONSTELLATIONS.has(name)) continue;
    const entry = new Reader(bytes);
    const knowledge = entry.f64();
    if (!Number.isFinite(knowledge) || knowledge < 0) throw new SaveFormatError('Astrology knowledge is invalid.');
    const minorNodes = parseAstrologyNodes(entry);
    const majorNodes = parseAstrologyNodes(entry);
    entry.expectEmpty('Astrology constellation');
    if (minorNodes.some((node) => majorNodes.includes(node))) {
      throw new SaveFormatError('Astrology constellation has an unsupported layout.');
    }
    constellations[name] = { knowledge, minorNodes, majorNodes };
  }
  // The Action component continues with UI and action-selection state.
  return constellations;
}

function parseShopPurchases(payload: Uint8Array): Record<string, number> {
  const reader = new Reader(payload);
  reader.take(11); // Shop display settings.
  const purchases: Record<string, number> = {};
  for (let index = reader.count(); index > 0; index--) {
    const quantity = reader.i32();
    const id = reader.string();
    if (quantity < 0 || !validId(id) || id in purchases) throw new SaveFormatError('Shop purchase entry is invalid.');
    purchases[id] = quantity;
  }
  reader.expectEmpty('Shop purchases');
  return purchases;
}


type MasteryGuild = NonNullable<DecodedSave['masteryGuilds']>[string];

function parseMasteryTasks(payload: Uint8Array): MasteryGuild {
  const reader = new Reader(payload);
  if (reader.strictFlag('Mastery')) reader.string(); // Selected category.
  const tasks: MasteryGuild = {};
  for (const [id, bytes] of reader.table()) {
    const task = new Reader(bytes);
    let goalComplete: boolean | null = null;
    let progress: number | null = null;
    if (task.strictFlag('Mastery')) {
      task.string(); // Goal identifier.
      const length = task.i32();
      const goal = new Reader(task.take(length));
      progress = finite(goal.f64(), 'Mastery goal progress');
      goalComplete = goal.strictFlag('Mastery');
      goal.strictFlag('Mastery'); // Additional goal flag.
      goal.expectEmpty('Mastery goal');
    }
    const triggerMet = task.strictFlag('Mastery');
    if (!validId(id)) throw new SaveFormatError('Mastery task has an unsupported layout.');
    task.expectEmpty('Mastery task');
    tasks[id] = { goalComplete, progress, triggerMet };
  }
  reader.expectEmpty('Mastery Guild');
  return tasks;
}

/** Pets by id. The unlock flag comes first; later versions append more flags (2 bytes in v29, 3 in v34). */
function parsePets(payload: Uint8Array): Record<string, boolean> {
  const reader = new Reader(payload);
  const pets: Record<string, boolean> = {};
  for (const [id, record] of reader.table()) {
    if (!validId(id) || record.length < 1 || record.length > 8) throw new SaveFormatError('A pet record has an unsupported layout.');
    const pet = new Reader(record);
    pets[id] = pet.strictFlag('Pet');
    while (!pet.isEmpty()) pet.strictFlag('Pet');
  }
  reader.expectEmpty('Pets');
  return pets;
}

function finite(value: number, label: string): number {
  if (!Number.isFinite(value)) throw new SaveFormatError(`${label} is not a finite number.`);
  return value;
}

type Quests = NonNullable<DecodedSave['quests']>;

function progressState(reader: Reader, label: string): number {
  const state = reader.i32();
  if (state < 0 || state > 15) throw new SaveFormatError(`${label} has an unknown state.`);
  return state;
}

/** Quest → steps → tasks → goals. The table is followed by the tracked quest and NPC names, which the planner does not need. */
function parseQuests(payload: Uint8Array): Quests {
  const reader = new Reader(payload);
  const quests: Quests = {};
  for (const [questId, questBytes] of reader.table()) {
    if (!validId(questId)) throw new SaveFormatError('A quest id is not valid.');
    const quest = new Reader(questBytes);
    const state = progressState(quest, 'Quest');
    const steps: Quests[string]['steps'] = {};
    for (const [stepId, stepBytes] of quest.table()) {
      const step = new Reader(stepBytes);
      const tasks: Quests[string]['steps'][string]['tasks'] = {};
      for (const [taskId, taskBytes] of step.table()) {
        const task = new Reader(taskBytes);
        const goals: Quests[string]['steps'][string]['tasks'][string]['goals'] = {};
        for (const [goalId, goalBytes] of task.table()) {
          const goal = new Reader(goalBytes);
          const progress = finite(goal.f64(), 'Quest goal progress');
          const complete = goal.strictFlag('Quest goal');
          goal.strictFlag('Quest goal');
          goal.expectEmpty('Quest goal');
          goals[goalId] = { progress, complete };
        }
        for (let flag = 0; flag < 3; flag++) task.strictFlag('Quest task');
        tasks[taskId] = { state: progressState(task, 'Quest task'), goals };
        task.expectEmpty('Quest task');
      }
      step.strictFlag('Quest step');
      steps[stepId] = { state: progressState(step, 'Quest step'), tasks };
      step.expectEmpty('Quest step');
    }
    quest.expectEmpty('Quest');
    quests[questId] = { state, steps };
  }
  return quests;
}

type Statistics = NonNullable<DecodedSave['statistics']>;

/**
 * A Statistics component is a run of tables: the first holds plain numbers (8 bytes each), the later ones
 * counts keyed by object id, one table per kind of key (items, currencies, enemies, animals…).
 */
function parseStatistics(payload: Uint8Array, into: Statistics) {
  const reader = new Reader(payload);
  const found: Statistics = {};
  while (!reader.isEmpty()) {
    for (const [name, bytes] of reader.table()) {
      if (!validId(name)) throw new SaveFormatError('A statistic id is not valid.');
      const value = new Reader(bytes);
      if (bytes.length === 8) {
        found[name] = finite(value.f64(), name);
        continue;
      }
      const counts: Record<string, number> = {};
      for (let index = value.count(); index > 0; index--) {
        const count = finite(value.f64(), name);
        const key = value.string();
        if (!validId(key)) throw new SaveFormatError(`${name} has an invalid key.`);
        counts[key] = count;
      }
      value.expectEmpty(name);
      found[name] = counts;
    }
  }
  Object.assign(into, found);
}

type Equipment = NonNullable<DecodedSave['equipment']>;

/**
 * One set of equipped gear by slot. A slot filled by another slot's item (the off-hand of a two-handed weapon)
 * is left out, so each item appears once.
 */
function readEquipmentTable(reader: Reader): Equipment {
  const equipment: Equipment = {};
  for (const [slot, bytes] of reader.table()) {
    const entry = new Reader(bytes);
    const quantity = entry.i32();
    const occupiedByOtherSlot = entry.strictFlag('Equipment');
    if (entry.strictFlag('Equipment')) {
      const item = entry.string();
      if (!validId(item) || !validId(slot)) throw new SaveFormatError('An equipped item id is not valid.');
      if (!occupiedByOtherSlot) equipment[slot] = { item, quantity };
    }
    entry.expectEmpty('Equipment slot');
  }
  return equipment;
}

/** Equipped combat gear: the active set, then the gear saved in each other loadout. */
function parseEquipment(payload: Uint8Array): { active: Equipment; loadouts: Record<string, Equipment> } {
  const reader = new Reader(payload);
  const active = readEquipmentTable(reader);
  // Older saves stop after the active set; newer ones list each loadout's gear after it.
  const loadouts = reader.isEmpty() ? {} : readSizedLoadouts(reader, readEquipmentTable);
  reader.expectEmpty('Equipment');
  return { active, loadouts };
}

type CombatSave = NonNullable<DecodedSave['combat']>;
type CombatSetup = CombatSave['current'];
type ToolbeltSlots = NonNullable<CombatSetup['toolbelt']>;

/** Loadouts stored after a component's active values: a count, then id, byte size and payload for each. */
function readSizedLoadouts<T>(reader: Reader, parse: (entry: Reader) => T): Record<string, T> {
  const loadouts: Record<string, T> = {};
  const count = reader.count();
  for (let index = 0; index < count; index++) {
    const id = reader.string();
    const size = reader.i32();
    if (!validId(id) || size < 0) throw new SaveFormatError('A combat loadout entry is invalid.');
    const entry = new Reader(reader.take(size));
    loadouts[id] = parse(entry);
    entry.expectEmpty('Combat loadout');
  }
  return loadouts;
}

/** Loadouts stored as plain id pairs: a count, then the loadout id and one value id for each. */
function readIdPairs(reader: Reader): Record<string, string> {
  const pairs: Record<string, string> = {};
  const count = reader.count();
  for (let index = 0; index < count; index++) {
    const key = reader.string();
    const value = reader.string();
    if (!validId(key) || !validId(value)) throw new SaveFormatError('A combat setting id is invalid.');
    pairs[key] = value;
  }
  return pairs;
}

function readOptionalId(reader: Reader, label: string): string | null {
  if (!reader.strictFlag(label)) return null;
  const id = reader.string();
  if (!validId(id)) throw new SaveFormatError(`${label} id is invalid.`);
  return id;
}

/** Combat toolbelt slots (potion, utilities) with the quantity loaded in each. */
function readToolbeltSlots(reader: Reader): ToolbeltSlots {
  const slots: ToolbeltSlots = {};
  for (const [slot, bytes] of reader.table()) {
    const entry = new Reader(bytes);
    const quantity = entry.i32();
    const item = readOptionalId(entry, 'Toolbelt');
    if (!validId(slot)) throw new SaveFormatError('Toolbelt slot id is invalid.');
    if (item && quantity > 0) slots[slot] = { item, quantity };
    entry.expectEmpty('Combat toolbelt slot');
  }
  return slots;
}

function parseCombatToolbelt(payload: Uint8Array): { active: ToolbeltSlots; loadouts: Record<string, ToolbeltSlots> } {
  const reader = new Reader(payload);
  const active = readToolbeltSlots(reader);
  const loadouts = readSizedLoadouts(reader, readToolbeltSlots);
  reader.expectEmpty('Combat toolbelt');
  return { active, loadouts };
}

/** The selected food. Ten bytes of settings follow that the planner does not use, then each loadout's food. */
function parseCombatFood(payload: Uint8Array): { active: string | null; loadouts: Record<string, string> } {
  const reader = new Reader(payload);
  const active = readOptionalId(reader, 'Food');
  reader.take(10);
  reader.i32();
  const loadouts = readIdPairs(reader);
  reader.expectEmpty('Food');
  return { active, loadouts };
}

/** Active prayers by prayer slot, then each loadout's prayers. */
function parseCombatPrayers(payload: Uint8Array): { active: Record<string, string>; loadouts: Record<string, Record<string, string>> } {
  const reader = new Reader(payload);
  const active: Record<string, string> = {};
  for (const [slot, bytes] of reader.table()) {
    const entry = new Reader(bytes);
    const prayer = readOptionalId(entry, 'Prayer');
    const enabled = entry.strictFlag('Prayer');
    const history = entry.count();
    for (let index = 0; index < history; index++) entry.string();
    entry.expectEmpty('Prayer slot');
    if (prayer && enabled && validId(slot)) active[slot] = prayer;
  }
  readOptionalId(reader, 'Prayer book');
  reader.take(10);
  const loadouts = readSizedLoadouts(reader, readIdPairs);
  reader.expectEmpty('Prayer');
  return { active, loadouts };
}

/** Selected spell and imbuement, then each loadout's. The spell book and per-element choices between are skipped. */
function parseCombatSpells(payload: Uint8Array): { active: { spell: string | null; imbuement: string | null }; loadouts: Record<string, { spell: string | null; imbuement: string | null }> } {
  const reader = new Reader(payload);
  const readChoice = (entry: Reader) => ({ spell: readOptionalId(entry, 'Spell'), imbuement: readOptionalId(entry, 'Imbuement') });
  const active = readChoice(reader);
  readOptionalId(reader, 'Spell book');
  reader.take(2);
  readIdPairs(reader);
  const loadouts = readSizedLoadouts(reader, readChoice);
  reader.expectEmpty('Magic spells');
  return { active, loadouts };
}

/**
 * The stance chosen for each weapon type, and each loadout's stance. They sit at the end of the player record,
 * after hitpoints and timers whose layout the planner does not need, so the list of known stances is found by
 * reading forward until the rest parses exactly.
 */
function parseCombatStances(payload: Uint8Array): { weaponStances: Record<string, string>; loadouts: Record<string, string> } {
  for (let start = 0; start + 4 < payload.length; start++) {
    const count = payload[start] | (payload[start + 1] << 8) | (payload[start + 2] << 16) | (payload[start + 3] << 24);
    if (count <= 0 || count > 64) continue;
    try {
      const reader = new Reader(payload.subarray(start));
      const known = reader.count();
      for (let index = 0; index < known; index++) {
        if (!reader.string().startsWith('MelvorBase:')) throw new SaveFormatError('Not a stance list.');
      }
      reader.strictFlag('Stances');
      const weaponStances = readIdPairs(reader);
      const loadouts = readIdPairs(reader);
      reader.expectEmpty('Combat player');
      if (Object.keys(weaponStances).length === 0) continue;
      return { weaponStances, loadouts };
    } catch (error) {
      if (!(error instanceof SaveFormatError) && !(error instanceof RangeError)) throw error;
    }
  }
  throw new SaveFormatError('Combat stances were not found.');
}

/** Loadout names, with the active loadout first. */
function parseLoadouts(payload: Uint8Array): { active: string | null; names: Record<string, string> } {
  const reader = new Reader(payload);
  const active = reader.string();
  const names: Record<string, string> = {};
  for (const [id, bytes] of reader.table()) {
    const entry = new Reader(bytes);
    const name = entry.string();
    entry.strictFlag('Loadout');
    entry.expectEmpty('Loadout');
    if (validId(id)) names[id] = name.slice(0, 256);
  }
  const order = reader.count();
  for (let index = 0; index < order; index++) reader.string();
  reader.expectEmpty('Loadouts');
  return { active: validId(active) ? active : null, names };
}

type SlayerTasks = NonNullable<DecodedSave['slayerTasks']>;

/** Each Slayer master's current task: the enemy, the task length and kills so far. */
function parseSlayerTasks(payload: Uint8Array): SlayerTasks {
  const reader = new Reader(payload);
  const tasks: SlayerTasks = {};
  for (const [master, bytes] of reader.table()) {
    const entry = new Reader(bytes);
    const enemy = readOptionalId(entry, 'Slayer task');
    const total = entry.i32();
    const done = entry.i32();
    entry.take(2);
    entry.table();
    entry.expectEmpty('Slayer master');
    if (enemy && validId(master) && total > 0 && done >= 0) tasks[master] = { enemy, total, done: Math.min(done, total) };
  }
  return tasks;
}

function emptyCombat(): CombatSave {
  return { activeLoadout: null, loadoutNames: {}, current: {}, weaponStances: {}, loadouts: {} };
}

/** Puts one component's per-loadout values into each saved loadout. */
function mergeLoadouts<T>(combat: CombatSave, loadouts: Record<string, T>, assign: (setup: CombatSetup, value: T) => void) {
  for (const [id, value] of Object.entries(loadouts)) assign(combat.loadouts[id] ??= {}, value);
}

type HuntingJournal = NonNullable<DecodedSave['huntingJournal']>;

/** Per-animal journal records, then two counters: unique rare species and unique collectables found. */
function parseHuntingJournal(payload: Uint8Array): HuntingJournal {
  const reader = new Reader(payload);
  const animals: HuntingJournal['animals'] = {};
  for (const [id, bytes] of reader.table()) {
    const record = new Reader(bytes);
    const discovered = record.strictFlag('Journal');
    const xp = finite(record.f64(), 'Journal XP');
    // Size and weight records: four numbers when a record catch exists, otherwise two.
    const records = record.strictFlag('Journal') ? 4 : 2;
    for (let index = 0; index < records; index++) record.f64();
    record.expectEmpty('Journal entry');
    if (!validId(id) || xp < 0) throw new SaveFormatError('A journal entry is not valid.');
    animals[id] = { discovered, xp };
  }
  let uniqueRareSpecies: number | null = null;
  let uniqueCollectables: number | null = null;
  if (reader.remaining() === 8) {
    uniqueRareSpecies = reader.i32();
    uniqueCollectables = reader.i32();
    if (uniqueRareSpecies < 0 || uniqueCollectables < 0) throw new SaveFormatError('Journal counters are not valid.');
  }
  return { animals, uniqueRareSpecies, uniqueCollectables };
}

/** Parses a decompressed save. Throws SaveFormatError when the header or core tables are unreadable. */
export function parseDecompressedSave(data: Uint8Array): DecodedSave {
  const reader = new Reader(data);
  const version = reader.i32();
  if (version <= 0) throw new SaveFormatError('Save version is invalid.');

  const uuid = formatUuid(reader.take(16));
  const name = reader.string();
  const mode = reader.string();
  const savedAt = datetimeFromBinary(reader.i64());
  const activityKind = reader.string();
  reader.string(); // Activity kind icon.
  const activityTarget = reader.string();
  reader.string(); // Activity target icon.
  const totalLevel = reader.i32();
  const gp = reader.i64().toString();
  const slayerCoins = reader.i64().toString();
  const demo = reader.flag();

  let entities: [string, Uint8Array][];
  try {
    entities = reader.table();
  } catch (error) {
    throw new SaveFormatError(`Entity table: ${(error as Error).message}`);
  }

  const save: DecodedSave = {
    version,
    uuid,
    name,
    mode,
    savedAt,
    demo,
    totalLevel,
    gp,
    slayerCoins,
    activity: { kind: activityKind || null, target: activityTarget || null },
    skills: [],
    bank: { stacks: 0, tabs: 0, items: {}, unknownTrailingBytes: 0 },
    wallet: {},
    woodcuttingToolbelt: null,
    miningToolbelt: null,
    fishingToolbelt: null,
    thievingToolbelt: null,
    agilityTechniqueXp: null,
    deedreeNodes: null,
    astrologyConstellations: null,
    shopPurchases: null,
    woodcuttingMasteryTasks: null,
    woodyUnlocked: null,
    quests: null,
    statistics: null,
    masteryGuilds: null,
    pets: null,
    equipment: null,
    huntingJournal: null,
    unknownComponents: [],
  };
  const skillNames = new Set<string>();

  for (const [entityName, entityPayload] of entities) {
    const entity = shortId(entityName);
    let components: [string, Uint8Array][];
    try {
      components = new Reader(entityPayload).table();
    } catch (error) {
      throw new SaveFormatError(`Components for ${entity}: ${(error as Error).message}`);
    }

    for (const [componentName, payload] of components) {
      const component = shortId(componentName);
      const unknown = () => save.unknownComponents.push({ entity, component, sizeBytes: payload.length });
      const attempt = (parse: () => void) => {
        try {
          parse();
        } catch (error) {
          if (!(error instanceof SaveFormatError) && !(error instanceof RangeError)) throw error;
          unknown();
        }
      };
      // Demo saves use other layouts for these components; leave them unparsed.
      const optional = (parse: () => void) => (demo ? unknown() : attempt(parse));

      if (component === 'Experience') {
        if (skillNames.has(entity)) throw new SaveFormatError('Save contains duplicate skill records.');
        skillNames.add(entity);
        save.skills.push(parseSkill(entity, payload));
      } else if (entityName === 'MelvorBase:Bank' && component === 'Inventory') {
        attempt(() => { save.bank = parseInventory(payload); });
      } else if (entityName === 'MelvorBase:Bank' && component === 'Wallet') {
        attempt(() => { save.wallet = parseWallet(payload); });
      } else if (entityName === 'MelvorBase:Agility' && component === 'Techniques') {
        optional(() => { save.agilityTechniqueXp = parseAgilityTechniques(payload); });
      } else if (component === 'MasteryGuild') {
        optional(() => {
          const tasks = parseMasteryTasks(payload);
          (save.masteryGuilds ??= {})[entityName] = tasks;
          if (entityName === 'MelvorBase:Woodcutting') {
            save.woodcuttingMasteryTasks = Object.fromEntries(Object.entries(tasks).map(([id, { goalComplete, triggerMet }]) => [id, { goalComplete, triggerMet }]));
          }
        });
      } else if (component === 'Pets') {
        optional(() => {
          const pets = parsePets(payload);
          Object.assign(save.pets ??= {}, pets);
          if (entityName === 'MelvorBase:Woodcutting') save.woodyUnlocked = pets['MelvorBase:Woody'] ?? false;
        });
      } else if (entityName === 'MelvorBase:Quests' && component === 'Quests') {
        optional(() => { save.quests = parseQuests(payload); });
      } else if (component === 'Statistics') {
        optional(() => { parseStatistics(payload, save.statistics ??= {}); });
      } else if (entityName === 'MelvorBase:Combat' && component === 'Equipment') {
        optional(() => {
          const { active, loadouts } = parseEquipment(payload);
          save.equipment = active;
          const combat = save.combat ??= emptyCombat();
          combat.current.equipment = active;
          mergeLoadouts(combat, loadouts, (setup, value) => { setup.equipment = value; });
        });
      } else if (entityName === 'MelvorBase:Combat' && component === 'Toolbelt') {
        optional(() => {
          const { active, loadouts } = parseCombatToolbelt(payload);
          const combat = save.combat ??= emptyCombat();
          combat.current.toolbelt = active;
          mergeLoadouts(combat, loadouts, (setup, value) => { setup.toolbelt = value; });
        });
      } else if (entityName === 'MelvorBase:Combat' && component === 'Food') {
        optional(() => {
          const { active, loadouts } = parseCombatFood(payload);
          const combat = save.combat ??= emptyCombat();
          combat.current.food = active;
          mergeLoadouts(combat, loadouts, (setup, value) => { setup.food = value; });
        });
      } else if (entityName === 'MelvorBase:Combat' && component === 'Prayer') {
        optional(() => {
          const { active, loadouts } = parseCombatPrayers(payload);
          const combat = save.combat ??= emptyCombat();
          combat.current.prayers = active;
          mergeLoadouts(combat, loadouts, (setup, value) => { setup.prayers = value; });
        });
      } else if (entityName === 'MelvorBase:Combat' && component === 'MagicSpells') {
        optional(() => {
          const { active, loadouts } = parseCombatSpells(payload);
          const combat = save.combat ??= emptyCombat();
          Object.assign(combat.current, active);
          mergeLoadouts(combat, loadouts, (setup, value) => { Object.assign(setup, value); });
        });
      } else if (entityName === 'MelvorBase:Combat' && component === 'Player') {
        optional(() => {
          const { weaponStances, loadouts } = parseCombatStances(payload);
          const combat = save.combat ??= emptyCombat();
          combat.weaponStances = weaponStances;
          mergeLoadouts(combat, loadouts, (setup, value) => { setup.stance = value; });
        });
      } else if (entityName === 'MelvorBase:Combat' && component === 'Loadouts') {
        optional(() => {
          const { active, names } = parseLoadouts(payload);
          const combat = save.combat ??= emptyCombat();
          combat.activeLoadout = active;
          combat.loadoutNames = names;
        });
      } else if (entityName === 'MelvorBase:Slayer' && component === 'Tasks') {
        optional(() => { save.slayerTasks = parseSlayerTasks(payload); });
      } else if (entityName === 'MelvorBase:Hunting' && component === 'Journal') {
        optional(() => { save.huntingJournal = parseHuntingJournal(payload); });
      } else if (entityName === 'MelvorBase:Shop' && component === 'Shop') {
        optional(() => { save.shopPurchases = parseShopPurchases(payload); });
      } else if (entityName === 'MelvorBase:Astrology' && component === 'Action') {
        optional(() => {
          const constellations = parseAstrologyConstellations(payload);
          const deedree = constellations.Deedree;
          save.deedreeNodes = deedree ? [...new Set([...deedree.minorNodes, ...deedree.majorNodes])].sort() : [];
          save.astrologyConstellations = constellations;
        });
      } else if (component === 'Toolbelt' && entityName !== 'MelvorBase:Combat') {
        // Every skill's toolbelt shares the combat toolbelt's layout: active slots, then saved loadouts.
        optional(() => {
          const { active } = parseCombatToolbelt(payload);
          (save.toolbelts ??= {})[entityName] = active;
          // The older per-skill fields hold the same slots as plain item ids.
          if (entityName in TOOLBELT_SKILLS) {
            save[TOOLBELT_SKILLS[entityName as keyof typeof TOOLBELT_SKILLS]] = Object.fromEntries(
              Object.entries(active).map(([slot, { item }]) => [slot, item]));
          }
        });
      } else {
        unknown();
      }
    }
  }

  return save;
}

export async function decodeCompressedSave(
  compressed: Uint8Array,
  decompress: Decompressor = browserDecompressor,
): Promise<DecodedSave> {
  if (compressed.length === 0) throw new SaveFormatError('Save input is empty.');
  if (compressed.length > MAX_COMPRESSED_BYTES) throw new SaveFormatError('Save input exceeds the maximum compressed size.');
  return parseDecompressedSave(await decompress(compressed));
}

export function base64ToBytes(payload: string): Uint8Array {
  if (payload.length > MAX_BASE64_BYTES) throw new SaveFormatError('Save input exceeds the maximum encoded size.');
  const compact = payload.replace(/\s+/g, '');
  if (!compact) throw new SaveFormatError('Save input is empty.');
  let binary: string;
  try {
    binary = atob(compact);
  } catch {
    throw new SaveFormatError('Save string is not valid Base64.');
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function decodeSaveBase64(payload: string, decompress: Decompressor = browserDecompressor): Promise<DecodedSave> {
  return decodeCompressedSave(base64ToBytes(payload), decompress);
}

export function isSaveFileName(fileName: string): boolean {
  return /^save_[^/\\]+\.sav$/.test(fileName);
}

/** Describes how much of a decoded save the planner trusts. */
export function saveCompatibility(save: DecodedSave): { verified: boolean; message: string; unreadCore: string[] } {
  const unreadCore = save.unknownComponents
    .map((entry) => `${entry.entity}.${entry.component}`)
    .filter((name) => CORE_COMPONENTS.has(name));
  if (VERIFIED_SAVE_VERSIONS.includes(save.version) && unreadCore.length === 0) {
    return { verified: true, message: `Save version ${save.version} is a known layout.`, unreadCore };
  }
  const parts = [
    VERIFIED_SAVE_VERSIONS.includes(save.version)
      ? `Save version ${save.version} is a known layout.`
      : `Save version ${save.version} has not been checked yet (known: ${VERIFIED_SAVE_VERSIONS.join(', ')}). Everything that still matches a known layout was read.`,
  ];
  if (unreadCore.length > 0) {
    parts.push(`These parts changed layout and were skipped, so the planner treats them as empty: ${unreadCore.join(', ')}.`);
  }
  return { verified: false, message: parts.join(' '), unreadCore };
}
