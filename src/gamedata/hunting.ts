// Hunting analysis: lifetime totals from the save, and a journal of finds
// built from successive autosaves.
//
// The save keeps only running totals (traps per animal, rare species caught,
// items gained, time spent hunting). Nothing records when a rare species or a
// collectable turned up. So the planner keeps snapshots: each new autosave is
// compared with the previous one, and what changed is stored with the save's
// time. From that history the journal works out when each find happened and
// how many traps and how much hunting time it took since the previous one.

import type { DecodedSave } from '../schemas/save';
import type { GameDataPackage, GameObject } from './game-data.ts';
import { shortId } from './requirements.ts';

const STAT = {
  time: 'MelvorBase:HuntingTotalTimeSpent',
  trapped: 'MelvorBase:HuntingAnimalTrapped',
  escaped: 'MelvorBase:HuntingAnimalEscaped',
  species: 'MelvorBase:HuntingAnimalSpeciesTrapped',
  items: 'MelvorBase:HuntingItemGained',
} as const;

/** Running totals at one save. Keys are short ids. */
export interface HuntingSnapshot {
  savedAt: string;
  huntingMs: number;
  trapped: Record<string, number>;
  escaped: Record<string, number>;
  species: Record<string, number>;
  items: Record<string, number>;
}

/** What changed between two saves; only positive changes are kept. */
export interface HuntingDelta {
  at: string;
  previousAt: string;
  huntingMs: number;
  trapped: Record<string, number>;
  species: Record<string, number>;
  items: Record<string, number>;
}

function keyed(save: DecodedSave, name: string): Record<string, number> {
  const value = save.statistics?.[name];
  if (!value || typeof value === 'number') return {};
  return Object.fromEntries(Object.entries(value).map(([key, count]) => [shortId(key), count]));
}

export function huntingSnapshot(save: DecodedSave): HuntingSnapshot | null {
  if (!save.statistics) return null;
  const time = save.statistics[STAT.time];
  return {
    savedAt: save.savedAt,
    huntingMs: typeof time === 'number' ? time : 0,
    trapped: keyed(save, STAT.trapped),
    escaped: keyed(save, STAT.escaped),
    species: keyed(save, STAT.species),
    items: keyed(save, STAT.items),
  };
}

function increases(before: Record<string, number>, after: Record<string, number>): Record<string, number> | null {
  const changes: Record<string, number> = {};
  for (const [key, count] of Object.entries(after)) {
    const change = count - (before[key] ?? 0);
    if (change > 0) changes[key] = change;
  }
  for (const [key, count] of Object.entries(before)) {
    if ((after[key] ?? 0) < count) return null; // A total went down: not the same character's later save.
  }
  return changes;
}

/**
 * The change from one snapshot to the next. Returns 'unrelated' when the newer save cannot follow the older
 * one (a total went down, or it is older), and null when nothing in Hunting changed.
 */
export function huntingDelta(before: HuntingSnapshot, after: HuntingSnapshot): HuntingDelta | null | 'unrelated' {
  if (Date.parse(after.savedAt) < Date.parse(before.savedAt) || after.huntingMs < before.huntingMs) return 'unrelated';
  const trapped = increases(before.trapped, after.trapped);
  const species = increases(before.species, after.species);
  const items = increases(before.items, after.items);
  if (!trapped || !species || !items) return 'unrelated';
  const huntingMs = after.huntingMs - before.huntingMs;
  if (huntingMs === 0 && !Object.keys(trapped).length && !Object.keys(species).length && !Object.keys(items).length) return null;
  return { at: after.savedAt, previousAt: before.savedAt, huntingMs, trapped, species, items };
}

/** Folds changes into a snapshot, so the oldest changes can be dropped without losing the totals they carried. */
export function applyDeltas(snapshot: HuntingSnapshot, deltas: HuntingDelta[]): HuntingSnapshot {
  const add = (into: Record<string, number>, changes: Record<string, number>) => {
    const sum = { ...into };
    for (const [key, count] of Object.entries(changes)) sum[key] = (sum[key] ?? 0) + count;
    return sum;
  };
  return deltas.reduce<HuntingSnapshot>((current, delta) => ({
    savedAt: Date.parse(delta.at) > Date.parse(current.savedAt) ? delta.at : current.savedAt,
    huntingMs: current.huntingMs + delta.huntingMs,
    trapped: add(current.trapped, delta.trapped),
    escaped: current.escaped,
    species: add(current.species, delta.species),
    items: add(current.items, delta.items),
  }), snapshot);
}

// ---------------------------------------------------------------------------
// Game data: animals, their rare species and collectables.

export interface SpeciesInfo {
  id: string;
  name: string;
  animal: string;
  /** Base chance per successful trap: the animal's rare chance times this species' share of the weights. */
  baseChance: number;
  collectables: { item: string; name: string; chance: number }[];
}

export interface AnimalInfo {
  id: string;
  name: string;
  location: string;
  locationName: string;
  products: { item: string; name: string; quantity: number; chance: number }[];
  species: SpeciesInfo[];
}

export interface HuntingCatalog {
  animals: AnimalInfo[];
  animal: Map<string, AnimalInfo>;
  species: Map<string, SpeciesInfo>;
  /** Collectable item → the species that drops it. */
  collectable: Map<string, SpeciesInfo>;
  itemName: (id: string) => string;
}

function nameOf(object: GameObject | undefined, fallback: string): string {
  const name = object?.DisplayName;
  if (typeof name === 'string') return name;
  if (name && typeof name === 'object' && typeof (name as { Singular?: unknown }).Singular === 'string') return (name as { Singular: string }).Singular;
  return fallback;
}

const catalogs = new WeakMap<GameDataPackage, HuntingCatalog>();

export function huntingCatalog(data: GameDataPackage): HuntingCatalog {
  const cached = catalogs.get(data);
  if (cached) return cached;
  const byId = (type: string) => new Map((data.Objects[type] ?? []).map((object) => [object.Id, object]));
  const items = byId('Item');
  const locations = byId('HuntingLocation');
  const speciesObjects = byId('HuntingAnimalSpecies');
  const itemName = (id: string) => nameOf(items.get(shortId(id)), shortId(id));

  const catalog: HuntingCatalog = { animals: [], animal: new Map(), species: new Map(), collectable: new Map(), itemName };
  for (const object of data.Objects.HuntingAnimal ?? []) {
    if (object.LogToJournal === false) continue;
    const location = shortId(String(object.Location ?? ''));
    const rare = Array.isArray(object.RareSpecies) ? object.RareSpecies as { Species?: string; Weight?: number }[] : [];
    const totalWeight = rare.reduce((sum, entry) => sum + (entry.Weight ?? 0), 0);
    const rareChance = typeof object.BaseRareSpeciesChance === 'number' ? object.BaseRareSpeciesChance : 0;
    const animal: AnimalInfo = {
      id: object.Id,
      name: nameOf(object, object.Id),
      location,
      locationName: nameOf(locations.get(location), location),
      products: (Array.isArray(object.Products) ? object.Products as { Item?: string; Quantity?: number; Chance?: number }[] : [])
        .map((product) => ({ item: shortId(product.Item ?? ''), name: itemName(product.Item ?? ''), quantity: product.Quantity ?? 1, chance: product.Chance ?? 1 })),
      species: [],
    };
    for (const entry of rare) {
      const id = shortId(entry.Species ?? '');
      const speciesObject = speciesObjects.get(id);
      const extras = Array.isArray(speciesObject?.ExtraProducts) ? speciesObject.ExtraProducts as { Item?: string; Chance?: number; IsCollectable?: boolean }[] : [];
      const species: SpeciesInfo = {
        id,
        name: nameOf(speciesObject, id),
        animal: animal.id,
        baseChance: totalWeight > 0 ? rareChance * (entry.Weight ?? 0) / totalWeight : 0,
        collectables: extras.filter((extra) => extra.IsCollectable)
          .map((extra) => ({ item: shortId(extra.Item ?? ''), name: itemName(extra.Item ?? ''), chance: extra.Chance ?? 0 })),
      };
      animal.species.push(species);
      catalog.species.set(id, species);
      for (const collectable of species.collectables) catalog.collectable.set(collectable.item, species);
    }
    catalog.animals.push(animal);
    catalog.animal.set(animal.id, animal);
  }
  catalogs.set(data, catalog);
  return catalog;
}

// ---------------------------------------------------------------------------
// Lifetime view, from one save.

export interface SpeciesLifetime extends SpeciesInfo {
  caught: number;
  /** Successful traps per catch so far, or null before the first. */
  trapsPerCatch: number | null;
  collectablesFound: { item: string; name: string; chance: number; found: number }[];
}

export interface AnimalLifetime extends AnimalInfo {
  discovered: boolean;
  trapped: number;
  escaped: number;
  journalXp: number;
  speciesFound: SpeciesLifetime[];
}

export function huntingLifetime(save: DecodedSave, catalog: HuntingCatalog): AnimalLifetime[] {
  const snapshot = huntingSnapshot(save);
  const found = keyed(save, 'MelvorBase:BankItemFound');
  return catalog.animals.map((animal) => {
    const trapped = snapshot?.trapped[animal.id] ?? 0;
    const journal = save.huntingJournal?.animals[`MelvorBase:${animal.id}`] ?? save.huntingJournal?.animals[animal.id];
    return {
      ...animal,
      discovered: journal?.discovered ?? trapped > 0,
      trapped,
      escaped: snapshot?.escaped[animal.id] ?? 0,
      journalXp: journal?.xp ?? 0,
      speciesFound: animal.species.map((species) => {
        const caught = snapshot?.species[species.id] ?? 0;
        return {
          ...species,
          caught,
          trapsPerCatch: caught > 0 ? trapped / caught : null,
          collectablesFound: species.collectables.map((collectable) => ({
            ...collectable, found: Math.max(snapshot?.items[collectable.item] ?? 0, found[collectable.item] ?? 0),
          })),
        };
      }),
    };
  });
}

// ---------------------------------------------------------------------------
// Journal view, from the stored history.

export type FindKind = 'rare' | 'collectable' | 'first-item';

export interface JournalFind {
  kind: FindKind;
  at: string;
  /** The previous save the planner saw: the find happened between the two. */
  previousAt: string;
  /** True when the planner was not watching closely (saves far apart), so the time is a range. */
  approximate: boolean;
  animal: string | null;
  animalName: string;
  ref: string;
  name: string;
  quantity: number;
  /** Successful traps of this animal since its previous find of the same kind (or since the journal began). */
  trapsSince: number | null;
  /** Hunting time (ms) since that point. */
  huntingMsSince: number | null;
  since: 'previous' | 'journal start';
}

export interface JournalAnimal {
  id: string;
  name: string;
  traps: number;
  huntingMs: number;
  items: Record<string, number>;
  rares: number;
  collectables: number;
}

export interface JournalSummary {
  startedAt: string;
  lastAt: string;
  huntingMs: number;
  finds: JournalFind[];
  animals: JournalAnimal[];
}

/** Saves further apart than this mean the planner was not watching, so a find's time is only a range. */
const WATCH_GAP_MS = 5 * 60_000;

/**
 * Builds the journal from the first snapshot and the changes since. Hunting time in an interval is credited to
 * the animals trapped in it, split by their traps.
 */
export function analyzeJournal(baseline: HuntingSnapshot, deltas: HuntingDelta[], catalog: HuntingCatalog): JournalSummary {
  const animals = new Map<string, JournalAnimal>();
  const animalEntry = (id: string) => {
    let entry = animals.get(id);
    if (!entry) {
      entry = { id, name: catalog.animal.get(id)?.name ?? id, traps: 0, huntingMs: 0, items: {}, rares: 0, collectables: 0 };
      animals.set(id, entry);
    }
    return entry;
  };
  // Per animal and kind: traps and hunting time at the last find, counted from the journal start.
  const marks = new Map<string, { traps: number; huntingMs: number; since: 'previous' | 'journal start' }>();
  const seenItems = new Set(Object.entries(baseline.items).filter(([, count]) => count > 0).map(([item]) => item));
  const finds: JournalFind[] = [];
  let huntingMs = 0;

  const ordered = [...deltas].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const delta of ordered) {
    const trapTotal = Object.values(delta.trapped).reduce((sum, count) => sum + count, 0);
    huntingMs += delta.huntingMs;
    for (const [animal, traps] of Object.entries(delta.trapped)) {
      const entry = animalEntry(animal);
      entry.traps += traps;
      entry.huntingMs += trapTotal > 0 ? delta.huntingMs * traps / trapTotal : 0;
    }
    // Items go to the animal trapped in the interval when there is just one; otherwise they are not split.
    const trappedAnimals = Object.keys(delta.trapped);
    const soleAnimal = trappedAnimals.length === 1 ? trappedAnimals[0] : null;
    const approximate = Date.parse(delta.at) - Date.parse(delta.previousAt) > WATCH_GAP_MS;

    const record = (kind: FindKind, animal: string | null, ref: string, name: string, quantity: number) => {
      let trapsSince: number | null = null;
      let msSince: number | null = null;
      let since: 'previous' | 'journal start' = 'journal start';
      if (animal) {
        const entry = animalEntry(animal);
        const key = `${animal}/${kind}`;
        const mark = marks.get(key) ?? { traps: 0, huntingMs: 0, since: 'journal start' as const };
        trapsSince = entry.traps - mark.traps;
        msSince = entry.huntingMs - mark.huntingMs;
        since = mark.since;
        marks.set(key, { traps: entry.traps, huntingMs: entry.huntingMs, since: 'previous' });
        if (kind === 'rare') entry.rares += quantity;
        if (kind === 'collectable') entry.collectables += quantity;
      }
      finds.push({
        kind, at: delta.at, previousAt: delta.previousAt, approximate, animal,
        animalName: animal ? catalog.animal.get(animal)?.name ?? animal : 'several animals',
        ref, name, quantity, trapsSince, huntingMsSince: msSince, since,
      });
    };

    for (const [species, count] of Object.entries(delta.species)) {
      const info = catalog.species.get(species);
      record('rare', info?.animal ?? soleAnimal, species, info?.name ?? species, count);
    }
    for (const [item, count] of Object.entries(delta.items)) {
      const collectableOf = catalog.collectable.get(item);
      if (collectableOf) record('collectable', collectableOf.animal, item, catalog.itemName(item), count);
      else if (!seenItems.has(item)) record('first-item', soleAnimal, item, catalog.itemName(item), count);
      seenItems.add(item);
      if (soleAnimal) {
        const entry = animalEntry(soleAnimal);
        entry.items[item] = (entry.items[item] ?? 0) + count;
      }
    }
  }
  return {
    startedAt: baseline.savedAt,
    lastAt: ordered.at(-1)?.at ?? baseline.savedAt,
    huntingMs,
    finds: finds.reverse(),
    animals: [...animals.values()].sort((a, b) => b.traps - a.traps),
  };
}
