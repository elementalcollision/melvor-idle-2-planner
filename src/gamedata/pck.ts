// Reader for Godot resource packs (.pck), used to pull the game's data package
// out of the player's own installation. Works on any Blob, so the same code
// runs on a File in the browser and on `fs.openAsBlob` in the Node CLI.
//
// Layout (little-endian): "GDPC", u32 format, u32 major/minor/patch, then for
// format >= 2 u32 flags and u64 file base, for format >= 3 u64 directory
// offset. The directory is u32 count followed by entries of u32 path length,
// path (NUL padded), u64 offset, u64 size, 16-byte MD5, and (format >= 2) u32
// flags. Godot 4 adds the file base to every entry offset.

const MAGIC = 0x43504447; // "GDPC"
const FLAG_ENCRYPTED_DIRECTORY = 1;
const FLAG_RELATIVE_FILE_BASE = 2;
const FLAG_ENCRYPTED_FILE = 1;
const MAX_ENTRIES = 1_000_000;
const MAX_PATH_BYTES = 4096;

export interface PckEntry {
  path: string;
  offset: number;
  size: number;
  encrypted: boolean;
}

export interface PckIndex {
  formatVersion: number;
  godotVersion: string;
  entries: PckEntry[];
}

export class PckFormatError extends Error {}

/** Reads a region of a Blob on demand, so a 500 MB pack is never loaded whole. */
class BlobCursor {
  private readonly blob: Blob;
  private buffer = new Uint8Array(0);
  private bufferStart = 0;
  position: number;

  constructor(blob: Blob, position: number) {
    this.blob = blob;
    this.position = position;
  }

  private async ensure(size: number) {
    const end = this.position + size;
    if (end > this.blob.size) throw new PckFormatError('The pack file is truncated.');
    if (this.position >= this.bufferStart && end <= this.bufferStart + this.buffer.length) return;
    const chunk = Math.max(size, 4 * 1024 * 1024);
    this.bufferStart = this.position;
    this.buffer = new Uint8Array(await this.blob.slice(this.position, Math.min(this.blob.size, this.position + chunk)).arrayBuffer());
  }

  async bytes(size: number): Promise<Uint8Array> {
    await this.ensure(size);
    const start = this.position - this.bufferStart;
    this.position += size;
    return this.buffer.subarray(start, start + size);
  }

  async u32(): Promise<number> {
    const bytes = await this.bytes(4);
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  }

  async u64(): Promise<number> {
    const bytes = await this.bytes(8);
    const value = new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new PckFormatError('The pack file has an invalid offset.');
    return Number(value);
  }
}

/** Finds where the pack starts: a standalone .pck, or one appended to the game executable. */
async function packStart(blob: Blob): Promise<number> {
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  if (head.length === 4 && new DataView(head.buffer).getUint32(0, true) === MAGIC) return 0;
  if (blob.size < 12) throw new PckFormatError('This is not a Godot pack file.');
  const tail = new DataView(await blob.slice(blob.size - 12).arrayBuffer());
  if (tail.getUint32(8, true) !== MAGIC) throw new PckFormatError('This is not a Godot pack file.');
  const size = Number(tail.getBigUint64(0, true));
  const start = blob.size - 12 - size;
  if (start < 0) throw new PckFormatError('The embedded pack has an invalid size.');
  return start;
}

export async function readPckIndex(blob: Blob): Promise<PckIndex> {
  const start = await packStart(blob);
  const cursor = new BlobCursor(blob, start);
  if ((await cursor.u32()) !== MAGIC) throw new PckFormatError('This is not a Godot pack file.');
  const formatVersion = await cursor.u32();
  if (formatVersion < 1 || formatVersion > 16) throw new PckFormatError(`Pack format ${formatVersion} is not supported.`);
  const godotVersion = [await cursor.u32(), await cursor.u32(), await cursor.u32()].join('.');

  let flags = 0;
  let fileBase = 0;
  if (formatVersion >= 2) {
    flags = await cursor.u32();
    fileBase = await cursor.u64();
  }
  if (flags & FLAG_ENCRYPTED_DIRECTORY) throw new PckFormatError('This pack is encrypted and cannot be read.');
  if (formatVersion >= 3) {
    cursor.position = start + (await cursor.u64());
  } else {
    await cursor.bytes(16 * 4); // Reserved.
  }
  // Godot 3 stores absolute offsets; Godot 4 offsets are relative to the file base.
  const base = formatVersion >= 2 ? fileBase + (flags & FLAG_RELATIVE_FILE_BASE ? start : 0) : start;

  const count = await cursor.u32();
  if (count > MAX_ENTRIES) throw new PckFormatError('The pack directory is too large.');
  const decoder = new TextDecoder();
  const entries: PckEntry[] = [];
  for (let index = 0; index < count; index++) {
    const pathLength = await cursor.u32();
    if (pathLength > MAX_PATH_BYTES) throw new PckFormatError('The pack directory is corrupt.');
    const path = decoder.decode(await cursor.bytes(pathLength)).replace(/\0+$/, '').replace(/^res:\/\//, '');
    const offset = base + (await cursor.u64());
    const size = await cursor.u64();
    await cursor.bytes(16); // MD5.
    const fileFlags = formatVersion >= 2 ? await cursor.u32() : 0;
    if (offset + size > blob.size) throw new PckFormatError(`The pack entry ${path} lies outside the file.`);
    entries.push({ path, offset, size, encrypted: (fileFlags & FLAG_ENCRYPTED_FILE) !== 0 });
  }
  return { formatVersion, godotVersion, entries };
}

export async function readPckEntry(blob: Blob, entry: PckEntry): Promise<Uint8Array> {
  if (entry.encrypted) throw new PckFormatError(`${entry.path} is encrypted and cannot be read.`);
  return new Uint8Array(await blob.slice(entry.offset, entry.offset + entry.size).arrayBuffer());
}
