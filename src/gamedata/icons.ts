// Pictures from the player's own install of the game: item icons, monster sprites and Hunting species. They are the
// game developer's artwork, so, like the game data, they are only ever read from the player's own Melvor2.pck and kept
// on their machine (public/game-data/ is git-ignored; the browser keeps its copy in its own storage).
//
// Godot imports a PNG as a CompressedTexture2D (.ctex) under .godot/imported/, named by a "<file>.import" remap next
// to the original path. A .ctex starts "GST2", u32 version, u32 width, u32 height, u32 flags, u32 limit, three reserved
// u32, then u32 data format (1 PNG, 2 WebP), u16 width, u16 height, u32 mipmap count, u32 image format, and each
// image as u32 size plus the encoded bytes: the full-size picture, then each mipmap at half the size of the one
// before. Each is a WebP or PNG file as it stands, which any browser shows without decoding it here. The planner keeps
// the smallest one still at least ICON_SIZE pixels across, which stays sharp at the sizes it shows and is a fraction of
// the full picture's bytes.

import type { GameDataPackage } from './game-data.ts';
import { readPckEntry, type PckEntry, type PckIndex } from './pck.ts';

export interface GameIcon {
  /** The picture's path in the game, without "res://", e.g. "Assets/Items/OakBow.png". */
  path: string;
  type: 'image/webp' | 'image/png';
  bytes: Uint8Array;
}

/** The object types whose pictures the planner shows, and the field that names each one's picture. */
export const ICON_FIELDS: Record<string, string> = {
  Item: 'Icon',
  Enemy: 'Sprite',
  HuntingAnimalSpecies: 'Icon',
};

/** The smallest picture kept, in pixels: twice the biggest the planner shows, for sharp high-density screens. */
export const ICON_SIZE = 64;
const CTEX_MAGIC = 'GST2';
const FORMAT_PNG = 1;
const FORMAT_WEBP = 2;

/** "res://Assets/Items/OakBow.png" → "Assets/Items/OakBow.png". */
export function iconKey(path: string): string {
  return path.replace(/^res:\/\//, '');
}

/** Where a game object's picture is, if it has one the planner shows. */
export function iconOf(type: string, object: Record<string, unknown> | undefined): string | null {
  const field = ICON_FIELDS[type];
  const value = field && object ? object[field] : undefined;
  if (typeof value !== 'string' || !value.startsWith('res://') || /missing_artwork/i.test(value)) return null;
  return iconKey(value);
}

/** Every picture the game data names for the object types the planner shows. */
export function iconPaths(data: GameDataPackage): string[] {
  const paths = new Set<string>();
  for (const type of Object.keys(ICON_FIELDS)) {
    for (const object of data.Objects[type] ?? []) {
      const path = iconOf(type, object as Record<string, unknown>);
      if (path) paths.add(path);
    }
  }
  return [...paths].sort();
}

/**
 * The picture inside a Godot .ctex: the smallest of its sizes still at least `minSize` pixels across, or the full one.
 * Null when it holds no PNG or WebP (GPU-compressed textures).
 */
export function ctexImage(bytes: Uint8Array, minSize = ICON_SIZE): { type: GameIcon['type']; bytes: Uint8Array; size: number } | null {
  if (bytes.length < 56 || new TextDecoder().decode(bytes.subarray(0, 4)) !== CTEX_MAGIC) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = view.getUint32(36, true);
  if (format !== FORMAT_PNG && format !== FORMAT_WEBP) return null;
  const width = view.getUint16(40, true);
  const height = view.getUint16(42, true);
  const levels = 1 + view.getUint32(44, true);
  const valid = (image: Uint8Array) => {
    const head = new TextDecoder('latin1').decode(image.subarray(0, 12));
    return format === FORMAT_WEBP ? head.startsWith('RIFF') && head.endsWith('WEBP') : head.startsWith('\x89PNG');
  };
  let best: { bytes: Uint8Array; size: number } | null = null;
  let offset = 52;
  for (let level = 0; level < levels && offset + 4 <= bytes.length; level++) {
    const length = view.getUint32(offset, true);
    if (length <= 0 || offset + 4 + length > bytes.length) break;
    const image = bytes.subarray(offset + 4, offset + 4 + length);
    if (!valid(image)) break;
    const across = Math.max(width, height) >> level;
    if (best && across < minSize) break;
    best = { bytes: image, size: across };
    offset += 4 + length;
  }
  return best ? { type: format === FORMAT_WEBP ? 'image/webp' : 'image/png', bytes: best.bytes.slice(), size: best.size } : null;
}

/** Where Godot put the imported texture for a picture, read from its ".import" remap. */
function importedPath(remap: string): string | null {
  const match = remap.match(/^path(?:\.[a-z0-9]+)?="res:\/\/([^"]+\.ctex)"/m);
  return match ? match[1] : null;
}

/**
 * Reads the named pictures out of the pack. Pictures that are missing, encrypted or not PNG/WebP are skipped.
 * `onIcon` gets each one as it is read, so a caller can write them out without holding them all.
 */
export async function extractIcons(blob: Blob, index: PckIndex, paths: string[], onIcon: (icon: GameIcon) => void | Promise<void>): Promise<{ found: number; skipped: number }> {
  const byPath = new Map<string, PckEntry>(index.entries.map((entry) => [entry.path, entry]));
  let found = 0;
  let skipped = 0;
  for (const path of paths) {
    const remap = byPath.get(`${path}.import`);
    const target = remap && !remap.encrypted ? importedPath(new TextDecoder().decode(await readPckEntry(blob, remap))) : null;
    const texture = target ? byPath.get(target) : undefined;
    const image = texture && !texture.encrypted ? ctexImage(await readPckEntry(blob, texture)) : null;
    if (!image) { skipped++; continue; }
    await onIcon({ path, type: image.type, bytes: image.bytes });
    found++;
  }
  return { found, skipped };
}

/** What `npm run ingest` writes to public/game-data/icons/index.json: the game data it is for and each picture's file. */
export interface IconManifest {
  gameData: string;
  /** Game path → file under icons/, e.g. "Assets/Items/OakBow.png" → "Assets/Items/OakBow.webp". */
  files: Record<string, string>;
}

/** The file an icon is kept as on disk or served from: its game path with the image's own extension. */
export function iconFileName(path: string, type: GameIcon['type']): string {
  return path.replace(/\.[a-z]+$/i, type === 'image/webp' ? '.webp' : '.png');
}
