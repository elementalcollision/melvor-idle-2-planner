import 'fake-indexeddb/auto';
import { existsSync, openAsBlob, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GAME_DATA_PATH, parseGameData, type GameDataPackage } from './game-data';
import { ctexImage, extractIcons, iconFileName, iconOf, iconPaths, type GameIcon } from './icons';
import { readPckIndex } from './pck';
import { buildPck, gameJson } from './pck-fixtures';
import { GameDataStore } from './store';

const encoder = new TextEncoder();

/** A stand-in WebP file: the RIFF/WEBP header the reader checks, then a marker so each size can be told apart. */
function webp(marker: number, length = 24): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set(encoder.encode('RIFF'), 0);
  new DataView(bytes.buffer).setUint32(4, length - 8, true);
  bytes.set(encoder.encode('WEBP'), 8);
  bytes[12] = marker;
  return bytes;
}

/** A Godot CompressedTexture2D holding the given images, the first `size` pixels across and each next one half that. */
function ctex(images: Uint8Array[], size: number, dataFormat = 2): Uint8Array {
  const head = new Uint8Array(52);
  const view = new DataView(head.buffer);
  head.set(encoder.encode('GST2'), 0);
  view.setUint32(4, 1, true);
  view.setUint32(8, size, true);
  view.setUint32(12, size, true);
  view.setUint32(36, dataFormat, true);
  view.setUint16(40, size, true);
  view.setUint16(42, size, true);
  view.setUint32(44, images.length - 1, true);
  view.setUint32(48, 5, true);
  const parts = [head];
  for (const image of images) {
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, image.length, true);
    parts.push(length, image);
  }
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

const remap = (target: string) => encoder.encode(`[remap]\n\nimporter="texture"\ntype="CompressedTexture2D"\npath="res://${target}"\n`);

describe('game icons', () => {
  it('keeps the smallest size still at least 64 pixels across', () => {
    const texture = ctex([webp(1), webp(2), webp(3), webp(4)], 128);
    expect(ctexImage(texture)?.bytes[12]).toBe(2);
    expect(ctexImage(texture)?.size).toBe(64);
    expect(ctexImage(texture, 128)?.bytes[12]).toBe(1);
    expect(ctexImage(texture)?.type).toBe('image/webp');
  });

  it('keeps the only size of a texture without smaller ones', () => {
    const picture = ctexImage(ctex([webp(9)], 512));
    expect(picture?.bytes[12]).toBe(9);
    expect(picture?.size).toBe(512);
  });

  it('skips textures that are not PNG or WebP files', () => {
    expect(ctexImage(ctex([webp(1)], 128, 0))).toBeNull();
    expect(ctexImage(ctex([encoder.encode('not a picture at all')], 128))).toBeNull();
    expect(ctexImage(encoder.encode('GDPC and nothing else, nothing at all here'))).toBeNull();
    const cut = ctex([webp(1)], 128);
    expect(ctexImage(cut.subarray(0, cut.length - 4))).toBeNull();
  });

  it('names the pictures the planner shows, without placeholders', () => {
    const data: GameDataPackage = {
      Namespace: 'MelvorBase',
      Objects: {
        Item: [
          { Id: 'OakBow', Icon: 'res://Assets/Items/OakBow.png' },
          { Id: 'OakBowCopy', Icon: 'res://Assets/Items/OakBow.png' },
          { Id: 'Mystery', Icon: 'res://Assets/Icons/missing_artwork.png' },
          { Id: 'NoIcon' },
        ],
        Enemy: [{ Id: 'Golbin', Sprite: 'res://Assets/Monsters/Golbin.png' }],
        Dungeon: [{ Id: 'Camp', Icon: 'res://Assets/Dungeons/Camp.png' }],
      },
    } as GameDataPackage;
    expect(iconPaths(data)).toEqual(['Assets/Items/OakBow.png', 'Assets/Monsters/Golbin.png']);
    expect(iconOf('Item', { Icon: 'res://Assets/Icons/missing_artwork.png' })).toBeNull();
    expect(iconOf('Dungeon', { Icon: 'res://Assets/Dungeons/Camp.png' })).toBeNull();
    expect(iconFileName('Assets/Items/OakBow.png', 'image/webp')).toBe('Assets/Items/OakBow.webp');
  });

  const files = {
    [GAME_DATA_PATH]: gameJson({
      Item: [{ Id: 'OakBow', Icon: 'res://Assets/Items/OakBow.png' }, { Id: 'LostBow', Icon: 'res://Assets/Items/LostBow.png' }],
    }),
    'Assets/Items/OakBow.png.import': remap('.godot/imported/OakBow.png-0123.ctex'),
    '.godot/imported/OakBow.png-0123.ctex': ctex([webp(1), webp(2)], 128),
  };

  it('reads each picture through its import remap, skipping those not in the pack', async () => {
    const blob = new Blob([buildPck(files, 3) as BlobPart]);
    const icons: GameIcon[] = [];
    const result = await extractIcons(blob, await readPckIndex(blob), ['Assets/Items/LostBow.png', 'Assets/Items/OakBow.png'], (icon) => { icons.push(icon); });
    expect(result).toEqual({ found: 1, skipped: 1 });
    expect(icons[0].path).toBe('Assets/Items/OakBow.png');
    expect(icons[0].bytes[12]).toBe(2);
  });

  it('keeps the pictures from an imported pack in the browser', async () => {
    const store = new GameDataStore(`test-${Math.random()}`);
    const pack = Object.assign(new Blob([buildPck(files, 3) as BlobPart]), { name: 'Melvor2.pck' });
    const result = await store.importFile(pack);
    expect(result.icons).toBe(1);
    const urls = await store.iconUrls('http://planner.invalid/game-data/');
    expect([...urls.keys()]).toEqual(['Assets/Items/OakBow.png']);
    expect(urls.get('Assets/Items/OakBow.png')).toMatch(/^blob:/);
    for (const url of urls.values()) URL.revokeObjectURL(url);
  });

  it('reads no pictures from a bare MelvorBase.json', async () => {
    const store = new GameDataStore(`test-${Math.random()}`);
    const json = Object.assign(new Blob([files[GAME_DATA_PATH] as BlobPart]), { name: 'MelvorBase.json' });
    expect((await store.importFile(json)).icons).toBeNull();
    expect((await store.iconUrls('http://planner.invalid/game-data/')).size).toBe(0);
  });
});

const localPack = process.env.MELVOR_PLANNER_TEST_PCK;
const localData = process.env.MELVOR_PLANNER_TEST_GAME_DATA;
describe.runIf(localPack && existsSync(localPack) && localData && existsSync(localData))('icons in the installed game', () => {
  it('finds a small WebP for nearly every item, monster and species the data names', async () => {
    const blob = await openAsBlob(localPack!);
    const paths = iconPaths(parseGameData(readFileSync(localData!)));
    const sizes: number[] = [];
    const result = await extractIcons(blob, await readPckIndex(blob), paths, (icon) => {
      expect(icon.type).toBe('image/webp');
      sizes.push(icon.bytes.length);
    });
    expect(paths.length).toBeGreaterThan(1500);
    expect(result.found / paths.length).toBeGreaterThan(0.98);
    // Item icons are kept at 64 pixels, a few kilobytes each.
    expect(sizes.sort((a, b) => a - b)[Math.floor(sizes.length / 2)]).toBeLessThan(20_000);
  });
});
