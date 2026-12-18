// Shows the game's own picture for an item, monster or Hunting species, when the player has imported their install's
// pictures (see src/gamedata/icons.ts). Without them, or with icons turned off, it renders nothing, so every page
// reads the same with or without them.

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { GameDataPackage } from '../gamedata/game-data';
import { iconOf } from '../gamedata/icons';
import { shortId } from '../gamedata/requirements';
import type { IconUrls } from '../gamedata/store';

export type IconKind = 'Item' | 'Enemy' | 'HuntingAnimalSpecies';
const KINDS: IconKind[] = ['Item', 'Enemy', 'HuntingAnimalSpecies'];

export interface GameIcons {
  /** How many objects have a picture; 0 when there are none or icons are off. */
  count: number;
  url: (kind: IconKind, id: string | null | undefined) => string | null;
}

const noIcons: GameIcons = { count: 0, url: () => null };
export const GameIconsContext = createContext<GameIcons>(noIcons);

/** Matches each object in the game data to its picture's URL. */
export function useGameIconLookup(data: GameDataPackage | null | undefined, urls: IconUrls, enabled: boolean): GameIcons {
  return useMemo(() => {
    if (!enabled || !data || urls.size === 0) return noIcons;
    const byKey = new Map<string, string>();
    for (const kind of KINDS) {
      for (const object of data.Objects[kind] ?? []) {
        const path = iconOf(kind, object as Record<string, unknown>);
        const url = path ? urls.get(path) : undefined;
        if (url) byKey.set(`${kind}:${object.Id}`, url);
      }
    }
    return { count: byKey.size, url: (kind, id) => (id ? byKey.get(`${kind}:${shortId(id)}`) ?? null : null) };
  }, [data, urls, enabled]);
}

/** The picture beside a name. It is decorative: the name next to it says what it is. */
export function GameIcon({ id, kind = 'Item', size = 20, className }: { id: string | null | undefined; kind?: IconKind; size?: number; className?: string }) {
  const url = useContext(GameIconsContext).url(kind, id);
  if (!url) return null;
  return <img className={className ? `game-icon ${className}` : 'game-icon'} src={url} alt="" width={size} height={size}
    loading="lazy" decoding="async" draggable={false} />;
}

/** An icon with its name beside it, so a long name wraps next to the picture rather than under it. */
export function IconLabel({ id, kind = 'Item', size = 18, children }: { id: string | null | undefined; kind?: IconKind; size?: number; children: ReactNode }) {
  const url = useContext(GameIconsContext).url(kind, id);
  if (!url) return <>{children}</>;
  return <span className="icon-label"><GameIcon id={id} kind={kind} size={size} /><span>{children}</span></span>;
}
