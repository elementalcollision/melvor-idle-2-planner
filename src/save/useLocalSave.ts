// Keeps the planner on the game's latest save while the planner runs locally:
// loads it on start, checks again on a timer and whenever the planner window
// regains focus, and only downloads a save the game has written since.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DecodedSave } from '../schemas/save';
import { fetchLocalSave, localSaveStatus, type LocalSaveStatus } from './local-save';
import { describeFolderError } from './save-folder';

const preferenceKey = 'melvor-planner.local-save';

interface Preference {
  /** Load the latest local save automatically. */
  follow: boolean;
  /** The save to follow, or null for whichever save the game wrote last. */
  path: string | null;
}

function readPreference(): Preference {
  try {
    const value = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null') as Partial<Preference> | null;
    return { follow: value?.follow !== false, path: typeof value?.path === 'string' ? value.path : null };
  } catch {
    return { follow: true, path: null };
  }
}

export interface LocalSaveState {
  /** undefined while checking, null when the planner is not served locally. */
  status: LocalSaveStatus | null | undefined;
  follow: boolean;
  path: string | null;
  /** Following stops while another save or a profile is loaded, until resumed. */
  paused: boolean;
  /** True when the planner is on the latest local save and will keep it current. */
  active: boolean;
  loading: boolean;
  error: string | null;
  lastLoaded: { path: string; lastModified: number; checkedAt: number } | null;
  setFollow(follow: boolean): void;
  setPath(path: string | null): void;
  pause(): void;
  /** Resumes following and loads the latest save now. */
  loadLatest(): Promise<void>;
  reloadStatus(): Promise<void>;
}

export function useLocalSave({ intervalSeconds, onLoaded }: {
  intervalSeconds: number;
  onLoaded: (save: DecodedSave, lastModified: number) => void;
}): LocalSaveState {
  const [status, setStatus] = useState<LocalSaveStatus | null | undefined>(undefined);
  const [preference, setPreference] = useState(readPreference);
  const [paused, setPaused] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastLoaded, setLastLoaded] = useState<LocalSaveState['lastLoaded']>(null);
  const inFlight = useRef(false);
  const loadedRef = useRef<{ path: string; lastModified: number } | null>(null);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  const active = !!status && preference.follow && !paused;

  const check = useCallback(async (force: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    try {
      const previous = loadedRef.current;
      const samePath = previous && (preference.path === null || previous.path === preference.path);
      const loaded = await fetchLocalSave({ path: preference.path, since: force || !samePath ? undefined : previous.lastModified });
      const checkedAt = Date.now();
      if (loaded) {
        loadedRef.current = { path: loaded.path, lastModified: loaded.lastModified };
        onLoadedRef.current(loaded.save, loaded.lastModified);
        setLastLoaded({ path: loaded.path, lastModified: loaded.lastModified, checkedAt });
      } else {
        setLastLoaded((current) => current && { ...current, checkedAt });
      }
      setError(null);
    } catch (caught) {
      setError(describeFolderError(caught));
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [preference.path]);

  const reloadStatus = useCallback(async () => {
    setStatus(await localSaveStatus());
  }, []);

  useEffect(() => {
    void reloadStatus();
  }, [reloadStatus]);

  // Load on start and when the followed save changes, then keep checking.
  useEffect(() => {
    if (!active) return undefined;
    void check(false);
    const timer = window.setInterval(() => void check(false), Math.max(1, intervalSeconds) * 1000);
    const onFocus = () => { if (document.visibilityState === 'visible') void check(false); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [active, check, intervalSeconds]);

  const store = (next: Preference) => {
    setPreference(next);
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(next));
    } catch {
      setError('The local save preference could not be stored in this browser.');
    }
  };

  return {
    status,
    follow: preference.follow,
    path: preference.path,
    paused,
    active,
    loading,
    error,
    lastLoaded,
    setFollow: (follow) => { store({ ...preference, follow }); if (follow) setPaused(false); },
    setPath: (path) => { loadedRef.current = null; store({ ...preference, path }); },
    pause: () => {
      // Forget the last load so resuming reloads the save even if the game has not written it since.
      loadedRef.current = null;
      setPaused(true);
    },
    loadLatest: async () => {
      setPaused(false);
      if (!preference.follow) store({ ...preference, follow: true });
      await check(true);
    },
    reloadStatus,
  };
}
