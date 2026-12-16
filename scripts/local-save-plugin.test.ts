import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalSaveHandler, listLocalSaves } from './local-save-plugin';

let root: string;
let server: Server;
let base: string;

async function file(relative: string, content: string, modified: Date) {
  const target = path.join(root, ...relative.split('/'));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
  await utimes(target, modified, modified);
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'melvor-saves-'));
  await file('standalone/saves/save_old.sav', 'old', new Date('2026-01-01T00:00:00Z'));
  await file('steam/123/saves/save_new.sav', 'new', new Date('2026-02-01T00:00:00Z'));
  await file('save_backups/save_backup.sav', 'backup', new Date('2026-03-01T00:00:00Z'));
  await file('data/jwt.dat', 'token', new Date('2026-03-01T00:00:00Z'));
  await file('steam/123/saves/notes.txt', 'text', new Date('2026-03-01T00:00:00Z'));
  const handler = createLocalSaveHandler(root);
  server = createServer((request, response) => void handler(request, response));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
});

describe('local save server', () => {
  it('lists only character saves, newest first', async () => {
    const saves = await listLocalSaves(root);
    expect(saves.map(({ path }) => path)).toEqual(['steam/123/saves/save_new.sav', 'standalone/saves/save_old.sav']);
    const status = await (await fetch(`${base}/status`)).json();
    expect(status).toMatchObject({ exists: true, saves: [{ path: 'steam/123/saves/save_new.sav', sizeBytes: 3 }, { path: 'standalone/saves/save_old.sav' }] });
  });

  it('serves the newest save, a chosen save, and nothing when unchanged', async () => {
    const newest = await fetch(`${base}/latest`);
    expect(newest.status).toBe(200);
    expect(await newest.text()).toBe('new');
    expect(decodeURIComponent(newest.headers.get('x-save-path')!)).toBe('steam/123/saves/save_new.sav');
    const modified = Number(newest.headers.get('x-save-modified'));
    expect(modified).toBe(Date.parse('2026-02-01T00:00:00Z'));

    expect((await fetch(`${base}/latest?since=${modified}`)).status).toBe(204);
    const chosen = await fetch(`${base}/latest?path=${encodeURIComponent('standalone/saves/save_old.sav')}`);
    expect(await chosen.text()).toBe('old');
  });

  it('never serves files outside the save listing', async () => {
    for (const wanted of ['data/jwt.dat', '../etc/passwd', 'save_backups/save_backup.sav', 'steam/123/saves/notes.txt']) {
      const response = await fetch(`${base}/latest?path=${encodeURIComponent(wanted)}`);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain('token');
    }
  });

  it('refuses requests that name another host', async () => {
    const { port } = server.address() as AddressInfo;
    const response = await new Promise<number>((resolve, reject) => {
      import('node:http').then(({ request }) => {
        const outgoing = request({ host: '127.0.0.1', port, path: '/status', headers: { Host: 'attacker.example' } }, (incoming) => resolve(incoming.statusCode ?? 0));
        outgoing.on('error', reject);
        outgoing.end();
      }, reject);
    });
    expect(response).toBe(403);
  });
});
