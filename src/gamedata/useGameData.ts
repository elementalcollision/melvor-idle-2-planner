import { useCallback, useEffect, useState } from 'react';
import { describeChanges, type GameDataTypeChange } from './game-data.ts';
import { gameDataStore, type GameDataInfo, type StoredGameData } from './store.ts';

export interface GameDataState {
  active: StoredGameData | null;
  packs: GameDataInfo[];
  busy: boolean;
  error: string | null;
  /** Result of the last import: what it was and what changed. */
  lastImport: { label: string; changes: string[] | null; alreadyKnown: boolean } | null;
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

  const reload = useCallback(async () => {
    const [list, current] = await Promise.all([gameDataStore.list(), gameDataStore.active()]);
    setPacks(list);
    setActive(current);
  }, []);

  const report = (pack: StoredGameData, changes: GameDataTypeChange[] | null, alreadyKnown: boolean) =>
    setLastImport({ label: gameDataLabel(pack), changes: changes ? describeChanges(changes) : null, alreadyKnown });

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
    })();
  }, [reload]);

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
    importFile: (file) => guarded(async () => {
      const result = await gameDataStore.importFile(file);
      report(result.pack, result.changes, result.alreadyKnown);
    }),
    activate: (id) => guarded(() => gameDataStore.activate(id)),
    remove: (id) => guarded(() => gameDataStore.remove(id)),
  };
}
