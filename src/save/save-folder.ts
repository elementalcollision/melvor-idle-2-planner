// Read-only access to the game's save folder from the browser.
//
// Chromium browsers (Chrome, Edge, Brave, Arc) expose the File System Access
// API: the user picks or drops the folder once, the handle is kept in
// IndexedDB, and the planner can re-read the save whenever the game writes it.
// Safari and Firefox lack that API; they can still import a single .sav file.

import Dexie, { type Table } from 'dexie';
import type { DecodedSave, SaveFileEntry } from '../schemas/save';
import { MAX_COMPRESSED_BYTES } from './brotli';
import { decodeCompressedSave, isSaveFileName, SaveFormatError } from './decoder';

/** Where the macOS build of the game keeps its saves. */
export const MAC_SAVE_FOLDER = '~/Library/Application Support/Games By Malcs/Melvor Idle 2';

/** Folders that never hold character saves; `data` also holds the account token. */
const SKIPPED_FOLDERS = new Set(['data', 'logs', 'save_backups', 'shader_cache', 'vulkan']);
const MAX_DEPTH = 4;
const MAX_ENTRIES_SCANNED = 5_000;

type PermissionMode = { mode: 'read' };

interface FileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
}

export interface FolderHandle {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<FileHandle | FolderHandle>;
  getDirectoryHandle(name: string): Promise<FolderHandle>;
  getFileHandle(name: string): Promise<FileHandle>;
  queryPermission?(descriptor: PermissionMode): Promise<PermissionState>;
  requestPermission?(descriptor: PermissionMode): Promise<PermissionState>;
}

type DirectoryPicker = (options?: { id?: string; mode?: 'read'; startIn?: string }) => Promise<FolderHandle>;

export interface SaveFolderFile extends SaveFileEntry {
  /** Path relative to the chosen folder, using `/`. */
  name: string;
  lastModified: number;
}

export interface FolderSaveResult {
  save: DecodedSave;
  file: SaveFolderFile;
}

class HandleDatabase extends Dexie {
  handles!: Table<{ key: string; handle: FolderHandle }, string>;

  constructor() {
    super('melvor-idle-2-planner-handles');
    this.version(1).stores({ handles: '&key' });
  }
}

const SAVE_FOLDER_KEY = 'save-folder';
let database: HandleDatabase | null = null;
const handles = () => (database ??= new HandleDatabase()).handles;

export function supportsFolderAccess(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export async function pickSaveFolder(): Promise<FolderHandle> {
  const picker = (window as unknown as { showDirectoryPicker: DirectoryPicker }).showDirectoryPicker;
  return picker({ id: 'melvor-idle-2-saves', mode: 'read' });
}

/** Returns the folder handle from a drag-and-drop item, when the browser supports it. */
export async function folderFromDrop(item: DataTransferItem): Promise<FolderHandle | null> {
  const getHandle = (item as unknown as { getAsFileSystemHandle?: () => Promise<FolderHandle | FileHandle | null> })
    .getAsFileSystemHandle;
  if (typeof getHandle !== 'function') return null;
  const handle = await getHandle.call(item);
  return handle?.kind === 'directory' ? handle : null;
}

export async function rememberSaveFolder(folder: FolderHandle): Promise<void> {
  await handles().put({ key: SAVE_FOLDER_KEY, handle: folder });
}

export async function rememberedSaveFolder(): Promise<FolderHandle | null> {
  if (!supportsFolderAccess()) return null;
  return (await handles().get(SAVE_FOLDER_KEY))?.handle ?? null;
}

export async function forgetSaveFolder(): Promise<void> {
  await handles().delete(SAVE_FOLDER_KEY);
}

/**
 * Checks read access. Browsers forget the grant between visits; asking again
 * needs a click, so pass `interactive` only from a user action.
 */
export async function hasFolderPermission(folder: FolderHandle, interactive: boolean): Promise<boolean> {
  const descriptor: PermissionMode = { mode: 'read' };
  if (!folder.queryPermission) return true;
  if ((await folder.queryPermission(descriptor)) === 'granted') return true;
  if (!interactive || !folder.requestPermission) return false;
  return (await folder.requestPermission(descriptor)) === 'granted';
}

/** Finds every save file under the folder, newest first. Accepts the game folder or any folder inside it. */
export async function listSaveFiles(folder: FolderHandle): Promise<SaveFolderFile[]> {
  const found: SaveFolderFile[] = [];
  let scanned = 0;

  async function walk(directory: FolderHandle, prefix: string, depth: number) {
    for await (const entry of directory.values()) {
      if (++scanned > MAX_ENTRIES_SCANNED) return;
      if (entry.kind === 'directory') {
        if (depth < MAX_DEPTH && !SKIPPED_FOLDERS.has(entry.name.toLowerCase())) {
          await walk(entry, `${prefix}${entry.name}/`, depth + 1);
        }
      } else if (isSaveFileName(entry.name)) {
        const file = await entry.getFile();
        found.push({ name: `${prefix}${entry.name}`, sizeBytes: file.size, lastModified: file.lastModified });
      }
    }
  }

  await walk(folder, '', 0);
  return found.sort((a, b) => b.lastModified - a.lastModified || a.name.localeCompare(b.name));
}

async function fileAt(folder: FolderHandle, path: string): Promise<File> {
  const parts = path.split('/').filter(Boolean);
  const fileName = parts.pop();
  if (!fileName || !isSaveFileName(fileName) || parts.some((part) => part === '..' || part === '.')) {
    throw new SaveFormatError('The selected save path is not a save file.');
  }
  let directory = folder;
  for (const part of parts) directory = await directory.getDirectoryHandle(part);
  return (await directory.getFileHandle(fileName)).getFile();
}

export async function readSaveBytes(file: File): Promise<Uint8Array> {
  if (file.size > MAX_COMPRESSED_BYTES) throw new SaveFormatError('The save file exceeds the 16 MiB limit.');
  return new Uint8Array(await file.arrayBuffer());
}

/**
 * Reads and decodes one save from the folder. When `unlessModifiedAt` matches
 * the file's timestamp the file is not decoded again and `null` is returned.
 */
export async function loadSaveFromFolder(
  folder: FolderHandle,
  path: string,
  unlessModifiedAt?: number,
): Promise<FolderSaveResult | null> {
  const file = await fileAt(folder, path);
  if (unlessModifiedAt !== undefined && file.lastModified === unlessModifiedAt) return null;
  const save = await decodeCompressedSave(await readSaveBytes(file));
  return { save, file: { name: path, sizeBytes: file.size, lastModified: file.lastModified } };
}

export function describeFolderError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'AbortError') return 'No folder was chosen.';
    if (error.name === 'NotFoundError') return 'The save file is no longer in that folder. Choose it again.';
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return 'The browser did not allow access to that folder. Choose it again, or pick the save file directly.';
    }
  }
  if (error instanceof Error) return error.message;
  return 'The save could not be read.';
}
