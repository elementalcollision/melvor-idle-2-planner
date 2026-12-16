import 'fake-indexeddb/auto';
import { existsSync, openAsBlob } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { describeChanges, diffGameData, extractGameDataBytes, GAME_DATA_PATH, GameDataError, parseGameData } from './game-data';
import { PckFormatError, readPckIndex } from './pck';
import { GameDataStore } from './store';

const encoder = new TextEncoder();

function gameJson(objects: Record<string, { Id: string; [field: string]: unknown }[]>) {
  // The game writes a byte order mark before the JSON.
  return encoder.encode(`﻿${JSON.stringify({ Namespace: 'MelvorBase', Objects: objects })}`);
}

/** Builds a Godot pack in the layout of the given format version. */
function buildPck(files: Record<string, Uint8Array>, format: 2 | 3, relativeBase = true): Uint8Array {
  const parts: number[] = [];
  const u32 = (value: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, value, true); parts.push(...b); };
  const u64 = (value: number) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(value), true); parts.push(...b); };

  const header = format === 3 ? 4 + 16 + 12 + 8 + 64 : 4 + 16 + 12 + 64;
  const fileBase = header + 8; // A little padding before the file data.
  const names = Object.keys(files);
  const offsets: number[] = [];
  let dataLength = 0;
  for (const name of names) { offsets.push(dataLength); dataLength += files[name].length; }

  const directory: number[] = [];
  const dir32 = (value: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, value, true); directory.push(...b); };
  const dir64 = (value: number) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(value), true); directory.push(...b); };
  dir32(names.length);
  names.forEach((name, index) => {
    const path = encoder.encode(format === 2 ? `res://${name}` : name);
    const padded = Math.ceil((path.length + 1) / 4) * 4;
    dir32(padded);
    directory.push(...path, ...new Uint8Array(padded - path.length));
    dir64(offsets[index]);
    dir64(files[name].length);
    directory.push(...new Uint8Array(16));
    dir32(0);
  });

  parts.push(0x47, 0x44, 0x50, 0x43); // GDPC
  u32(format); u32(4); u32(8); u32(0);
  u32(relativeBase ? 2 : 0);
  if (format === 3) {
    u64(fileBase);
    u64(fileBase + dataLength);
    parts.push(...new Uint8Array(64));
    parts.push(...new Uint8Array(fileBase - parts.length));
    for (const name of names) parts.push(...files[name]);
    parts.push(...directory);
  } else {
    // Format 2 keeps the directory right after the header, before the files.
    const base = header + directory.length;
    u64(base);
    parts.push(...new Uint8Array(64));
    parts.push(...directory);
    for (const name of names) parts.push(...files[name]);
  }
  return new Uint8Array(parts);
}

describe('game data import', () => {
  const v1 = gameJson({
    Item: [{ Id: 'Oak_Logs', SellsFor: 5 }, { Id: 'Willow_Logs', SellsFor: 9 }],
    Quest: [{ Id: 'SeedsofSustenance' }],
  });
  const v2 = gameJson({
    Item: [{ Id: 'Oak_Logs', SellsFor: 6 }, { Id: 'Maple_Logs', SellsFor: 20 }],
    Quest: [{ Id: 'SeedsofSustenance' }],
  });

  it('reads the data package from format 3 and format 2 packs', async () => {
    for (const format of [3, 2] as const) {
      const pack = buildPck({ 'Assets/icon.png': new Uint8Array([1, 2, 3]), [GAME_DATA_PATH]: v1 }, format);
      const index = await readPckIndex(new Blob([pack]));
      expect(index.godotVersion).toBe('4.8.0');
      expect(index.entries.map((entry) => entry.path)).toEqual(['Assets/icon.png', GAME_DATA_PATH]);
      const extracted = await extractGameDataBytes(new Blob([pack]));
      expect(extracted.kind).toBe('pck');
      expect(extracted.bytes).toEqual(v1);
    }
  });

  it('finds a pack appended to the game executable', async () => {
    const pack = buildPck({ [GAME_DATA_PATH]: v1 }, 3);
    const executable = new Uint8Array(1000).fill(0x90);
    const trailer = new Uint8Array(12);
    new DataView(trailer.buffer).setBigUint64(0, BigInt(pack.length), true);
    trailer.set([0x47, 0x44, 0x50, 0x43], 8);
    const extracted = await extractGameDataBytes(new Blob([executable, pack, trailer]));
    expect(parseGameData(extracted.bytes).Objects.Item).toHaveLength(2);
  });

  it('accepts the JSON itself and rejects other files', async () => {
    expect((await extractGameDataBytes(new Blob([v1]))).kind).toBe('json');
    await expect(extractGameDataBytes(new Blob(['not a pack at all']))).rejects.toThrow(PckFormatError);
    expect(() => parseGameData(encoder.encode('{"Objects": {}}'))).toThrow(GameDataError);
  });

  it('lists what an update added, removed and changed', () => {
    const changes = diffGameData(parseGameData(v1), parseGameData(v2));
    expect(changes).toEqual([{ type: 'Item', added: ['Maple_Logs'], removed: ['Willow_Logs'], changed: ['Oak_Logs'] }]);
    expect(describeChanges(changes)[0]).toBe('Item: +1 new, −1 removed, 1 changed (e.g. Maple_Logs)');
  });

  it('keeps each build once, activates the newest import and reports changes', async () => {
    const store = new GameDataStore(`test-${Math.random()}`);
    const first = await store.add(v1, { kind: 'json', fileName: 'MelvorBase.json' });
    expect(first.changes).toBeNull();
    const second = await store.add(v2, { kind: 'pck', fileName: 'Melvor2.pck' });
    expect(second.changes?.[0]?.added).toEqual(['Maple_Logs']);
    expect((await store.active())?.id).toBe(second.pack.id);

    const again = await store.add(v1, { kind: 'json', fileName: 'MelvorBase.json' });
    expect(again.alreadyKnown).toBe(true);
    expect(await store.list()).toHaveLength(2);
    await store.remove(again.pack.id);
    expect(await store.activeId()).toBeNull();
  });
});

const localPack = process.env.MELVOR_PLANNER_TEST_PCK;
describe.runIf(localPack && existsSync(localPack))('installed game pack', () => {
  it('extracts MelvorBase.json from the installed game', async () => {
    const { bytes, godotVersion } = await extractGameDataBytes(await openAsBlob(localPack!));
    const data = parseGameData(bytes);
    expect(godotVersion).toMatch(/^4\./);
    expect(data.Namespace).toBe('MelvorBase');
    expect(data.Objects.Item.length).toBeGreaterThan(1000);
  });
});
