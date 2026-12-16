/// <reference types="vite/client" />
// Keeps imported game data in IndexedDB, one entry per distinct game build,
// so the planner can switch back if a new game version breaks something.

import Dexie, { type Table } from 'dexie';
import {
  diffGameData,
  extractGameDataBytes,
  GameDataError,
  parseGameData,
  summarizeGameData,
  type GameDataPackage,
  type GameDataSource,
  type GameDataSummary,
  type GameDataTypeChange,
} from './game-data.ts';

export interface StoredGameData {
  id: string;
  summary: GameDataSummary;
  source: GameDataSource;
  importedAt: string;
  data: GameDataPackage;
}

export type GameDataInfo = Omit<StoredGameData, 'data'>;

class GameDataDatabase extends Dexie {
  packs!: Table<StoredGameData, string>;
  settings!: Table<{ key: string; value: string }, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({ packs: '&id, importedAt', settings: '&key' });
  }
}

const ACTIVE_KEY = 'active';

export class GameDataStore {
  private readonly db: GameDataDatabase;

  constructor(name = 'melvor-idle-2-planner-gamedata') {
    this.db = new GameDataDatabase(name);
  }

  async list(): Promise<GameDataInfo[]> {
    const packs: GameDataInfo[] = [];
    await this.db.packs.orderBy('importedAt').reverse().each(({ data: _data, ...info }) => { packs.push(info); });
    return packs;
  }

  async activeId(): Promise<string | null> {
    return (await this.db.settings.get(ACTIVE_KEY))?.value ?? null;
  }

  async active(): Promise<StoredGameData | null> {
    const id = await this.activeId();
    return id ? (await this.db.packs.get(id)) ?? null : null;
  }

  async get(id: string): Promise<StoredGameData | null> {
    return (await this.db.packs.get(id)) ?? null;
  }

  async activate(id: string | null): Promise<void> {
    if (id === null) await this.db.settings.delete(ACTIVE_KEY);
    else await this.db.settings.put({ key: ACTIVE_KEY, value: id });
  }

  async remove(id: string): Promise<void> {
    await this.db.packs.delete(id);
    if ((await this.activeId()) === id) await this.activate(null);
  }

  /** Stores the package (if new), makes it active, and reports what changed against the previously active one. */
  async add(bytes: Uint8Array, source: GameDataSource, importedAt = new Date().toISOString()): Promise<{ pack: StoredGameData; changes: GameDataTypeChange[] | null; alreadyKnown: boolean }> {
    const data = parseGameData(bytes);
    const summary = await summarizeGameData(data, bytes);
    const previous = await this.active();
    const existing = await this.db.packs.get(summary.id);
    const pack = existing ?? { id: summary.id, summary, source, importedAt, data };
    if (!existing) await this.db.packs.put(pack);
    await this.activate(pack.id);
    const changes = previous && previous.id !== pack.id ? diffGameData(previous.data, data) : null;
    return { pack, changes, alreadyKnown: Boolean(existing) };
  }

  async importFile(file: Blob & { name: string }) {
    const { bytes, kind, godotVersion } = await extractGameDataBytes(file);
    return this.add(bytes, { kind, fileName: file.name, godotVersion });
  }

  /**
   * Picks up data written by `npm run ingest` into public/game-data/. Returns
   * the stored pack when the folder has a build this browser has not seen.
   */
  async syncFromIngestFolder(baseUrl = `${import.meta.env.BASE_URL}game-data/`) {
    let index: { latest: string | null; builds: { summary: GameDataSummary; source: GameDataSource }[] };
    try {
      const response = await fetch(`${baseUrl}index.json`, { cache: 'no-store' });
      if (!response.ok || !response.headers.get('content-type')?.includes('json')) return null;
      index = await response.json();
    } catch {
      return null;
    }
    const latest = index.builds.find((build) => build.summary.id === index.latest);
    if (!latest || (await this.db.packs.get(latest.summary.id))) return null;
    const response = await fetch(`${baseUrl}${latest.summary.id}/MelvorBase.json`, { cache: 'no-store' });
    if (!response.ok) throw new GameDataError('The ingested game data could not be loaded.');
    return this.add(new Uint8Array(await response.arrayBuffer()), latest.source);
  }
}

export const gameDataStore = new GameDataStore();
