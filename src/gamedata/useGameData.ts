import { useCallback, useEffect, useState } from 'react';
import { describeChanges, type GameDataTypeChange } from './game-data.ts';
import { gameDataStore, type GameDataInfo, type IconUrls, type StoredGameData } from './store.ts';

export interface GameDataState {
  active: StoredGameData | null;
  packs: GameDataInfo[];
  busy: boolean;
  error: string | null;
  /** Result of the last import: what it was, what changed, and how many icons came with it. */
  lastImport: { label: string; changes: string[] | null; alreadyKnown: boolean; icons?: number | null } | null;
  /** The game's pictures, from your own install; empty when none have been imported. */
  icons: IconUrls;
  importFile: (file: File) => Promise<void>;
  activate: (id: string | null) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

export function gameDataLabel(info: Pick<GameDataInfo, 'id' | 'source'>): string {
  return info.source.steamBuildId ? `Steam build ${info.source.steamBuildId}` : `Data ${info.id.slice(0, 8)}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'The game data could not be read.';
}

export function useGameData(): GameDataState {
  const [active, setActive] = useState<StoredGameData | null>(null);
  const [packs, setPacks] = useState<GameDataInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastImport, setLastImport] = useState<GameDataState['lastImport']>(null);
  const [icons, setIcons] = useState<IconUrls>(() => new Map());
  const loadIcons = useCallback(async () => {
    try {
      const urls = await gameDataStore.iconUrls();
      setIcons((previous) => {
        for (const url of previous.values()) if (url.startsWith('blob:')) URL.revokeObjectURL(url);
        return urls;
      });
    } catch {
      // Icons are a nicety: the planner works without them.
    }
  }, []);

  const reload = useCallback(async () => {
    const [list, current] = await Promise.all([gameDataStore.list(), gameDataStore.active()]);
    setPacks(list);
    setActive(current);
  }, []);

  const report = (pack: StoredGameData, changes: GameDataTypeChange[] | null, alreadyKnown: boolean, icons?: number | null) =>
    setLastImport({ label: gameDataLabel(pack), changes: changes ? describeChanges(changes) : null, alreadyKnown, icons });

  useEffect(() => {
    void (async () => {
      try {
        const synced = await gameDataStore.syncFromIngestFolder();
        if (synced) report(synced.pack, synced.changes, synced.alreadyKnown);
      } catch (reason) {
        setError(errorText(reason));
      }
      try {
        await reload();
      } catch (reason) {
        setError(errorText(reason));
      }
      await loadIcons();
    })();
  }, [reload, loadIcons]);

  async function guarded(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await task();
      await reload();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return {
    active,
    packs,
    busy,
    error,
    lastImport,
    icons,
    importFile: (file) => guarded(async () => {
      const result = await gameDataStore.importFile(file);
      report(result.pack, result.changes, result.alreadyKnown, result.icons);
      if (result.icons) await loadIcons();
    }),
    activate: (id) => guarded(() => gameDataStore.activate(id)),
    remove: (id) => guarded(() => gameDataStore.remove(id)),
  };
}
