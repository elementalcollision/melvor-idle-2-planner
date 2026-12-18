// Test fixtures: a game data package and a Godot pack built in memory, so the readers can be tested without the game.

const encoder = new TextEncoder();

export function gameJson(objects: Record<string, { Id: string; [field: string]: unknown }[]>) {
  // The game writes a byte order mark before the JSON.
  return encoder.encode(`﻿${JSON.stringify({ Namespace: 'MelvorBase', Objects: objects })}`);
}

/** Builds a Godot pack in the layout of the given format version. */
export function buildPck(files: Record<string, Uint8Array>, format: 2 | 3, relativeBase = true): Uint8Array {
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
