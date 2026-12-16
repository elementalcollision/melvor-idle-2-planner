// Serves the game's newest save to the planner while it runs on this computer
// (`npm run dev` or `npm run preview`), so it can follow the game's autosaves
// without the browser asking for folder access. Works in every browser.
//
// Routes, under <base>__local-save/:
//   status                 the save folder and its saves, newest first
//   latest?path=&since=    the newest save (or the one at `path`), or 204 when
//                          it has not changed since `since` (ms since epoch)
//
// Only requests from this computer are answered. Only save_*.sav files are
// read, and folders that never hold character saves are skipped; `data` also
// holds the account token.

import type { Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';

export const LOCAL_SAVE_ROUTE = '__local-save';

const SAVE_FILE = /^save_[^/\\]+\.sav$/;
const SKIPPED_FOLDERS = new Set(['data', 'logs', 'save_backups', 'shader_cache', 'vulkan']);
const MAX_DEPTH = 4;
const MAX_ENTRIES_SCANNED = 5_000;
const MAX_SAVE_BYTES = 16 * 1024 * 1024;
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface LocalSaveEntry {
  /** Path relative to the save folder, with forward slashes. */
  path: string;
  sizeBytes: number;
  /** Milliseconds since the epoch, whole. */
  lastModified: number;
}

/** Where the game keeps its saves: verified on macOS; Windows and Linux follow Godot's user-data layout. */
export function defaultSaveFolder(): string {
  const home = homedir();
  const folder = path.join('Games By Malcs', 'Melvor Idle 2');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', folder);
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), folder);
  return path.join(process.env.XDG_DATA_HOME ?? path.join(home, '.local', 'share'), folder);
}

export async function listLocalSaves(root: string): Promise<LocalSaveEntry[]> {
  const saves: LocalSaveEntry[] = [];
  let scanned = 0;

  async function walk(folder: string, relative: string, depth: number): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (++scanned > MAX_ENTRIES_SCANNED) return;
      // Links could lead outside the save folder.
      if (entry.isSymbolicLink()) continue;
      const entryPath = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH && !SKIPPED_FOLDERS.has(entry.name.toLowerCase())) await walk(path.join(folder, entry.name), entryPath, depth + 1);
      } else if (entry.isFile() && SAVE_FILE.test(entry.name)) {
        try {
          const info = await stat(path.join(folder, entry.name));
          saves.push({ path: entryPath, sizeBytes: info.size, lastModified: Math.floor(info.mtimeMs) });
        } catch {
          // Removed while listing.
        }
      }
    }
  }

  await walk(root, '', 0);
  return saves.sort((a, b) => b.lastModified - a.lastModified || a.path.localeCompare(b.path));
}

/**
 * Reads a save, retrying if the game was writing it at the time: the size and
 * modification time must be the same before and after the read.
 */
async function readSettledSave(file: string): Promise<{ bytes: Buffer; lastModified: number }> {
  for (let attempt = 0; ; attempt++) {
    const before = await stat(file);
    if (before.size > MAX_SAVE_BYTES) throw new Error('The save file is larger than any Melvor Idle 2 save.');
    const bytes = await readFile(file);
    const after = await stat(file);
    if ((before.mtimeMs === after.mtimeMs && before.size === after.size && bytes.length === after.size) || attempt >= 4) {
      return { bytes, lastModified: Math.floor(after.mtimeMs) };
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

function isLocalRequest(request: IncomingMessage): boolean {
  if (!LOOPBACK_ADDRESSES.has(request.socket.remoteAddress ?? '')) return false;
  // A loopback address alone does not rule out DNS rebinding from a web page; the Host must be local too.
  const host = request.headers.host ?? '';
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  return LOCAL_HOSTNAMES.has(hostname.toLowerCase()) || hostname.toLowerCase().endsWith('.localhost');
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(body));
}

function displayFolder(folder: string): string {
  const home = homedir();
  return folder === home || folder.startsWith(home + path.sep) ? `~${folder.slice(home.length)}` : folder;
}

export function createLocalSaveHandler(root: string) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!isLocalRequest(request)) return sendJson(response, 403, { error: 'Saves are only served to this computer.' });
    if (request.method !== 'GET' && request.method !== 'HEAD') return sendJson(response, 405, { error: 'Only GET is supported.' });
    const url = new URL(request.url ?? '/', 'http://localhost');
    const route = url.pathname.replace(/^\/+/, '');

    try {
      if (route === 'status') {
        const exists = await stat(root).then((info) => info.isDirectory(), () => false);
        return sendJson(response, 200, { folder: displayFolder(root), exists, saves: exists ? await listLocalSaves(root) : [] });
      }
      if (route !== 'latest') return sendJson(response, 404, { error: 'Unknown local save route.' });

      const saves = await listLocalSaves(root);
      const wanted = url.searchParams.get('path');
      const save = wanted ? saves.find((entry) => entry.path === wanted) : saves[0];
      if (!save) {
        return sendJson(response, 404, { error: wanted ? `${wanted} is no longer in the save folder.` : `No saves found in ${displayFolder(root)}.` });
      }
      const since = Number(url.searchParams.get('since'));
      if (Number.isFinite(since) && since > 0 && save.lastModified <= since) {
        response.statusCode = 204;
        response.setHeader('Cache-Control', 'no-store');
        return void response.end();
      }
      // The listing only holds save_*.sav files inside the save folder, so this path is safe to read.
      const { bytes, lastModified } = await readSettledSave(path.join(root, ...save.path.split('/')));
      response.statusCode = 200;
      response.setHeader('Content-Type', 'application/octet-stream');
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Save-Path', encodeURIComponent(save.path));
      response.setHeader('X-Save-Modified', String(lastModified));
      response.end(request.method === 'HEAD' ? undefined : bytes);
    } catch (error) {
      sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  };
}

/** Adds the local save routes to the dev and preview servers. MELVOR_SAVE_DIR overrides the folder. */
export function localSavePlugin(folder = process.env.MELVOR_SAVE_DIR || defaultSaveFolder()): Plugin {
  const handler = createLocalSaveHandler(path.resolve(folder));
  let mount = `/${LOCAL_SAVE_ROUTE}`;
  const install = (middlewares: { use(route: string, fn: (request: IncomingMessage, response: ServerResponse) => void): unknown }) => {
    middlewares.use(mount, (request, response) => void handler(request, response));
  };
  return {
    name: 'melvor-local-save',
    configResolved(config) {
      mount = `${config.base.replace(/\/?$/, '/')}${LOCAL_SAVE_ROUTE}`;
    },
    configureServer(server) {
      install(server.middlewares);
    },
    configurePreviewServer(server) {
      install(server.middlewares);
    },
  };
}
