// Copies the game's data package from the installed game into
// public/game-data/, where the planner picks it up on the next page load.
//
//   npm run ingest                       # find the Steam install automatically
//   npm run ingest -- --game "/path/to/Melvor2.pck"
//   npm run ingest -- --out ./elsewhere
//
// Needs Node 22.18 or newer (runs TypeScript directly). The data stays on this
// machine: public/game-data/ is git-ignored and must never be committed.

import { existsSync, openAsBlob, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { basename, join, resolve } from 'node:path';
import {
  describeChanges,
  diffGameData,
  extractGameDataBytes,
  parseGameData,
  summarizeGameData,
  type GameDataSource,
  type GameDataSummary,
} from '../src/gamedata/game-data.ts';

const STEAM_APP_ID = '3218350';
const GAME_FOLDER = 'Melvor Idle 2';

interface IndexEntry {
  summary: GameDataSummary;
  source: GameDataSource;
  importedAt: string;
}

interface IngestIndex {
  latest: string | null;
  builds: IndexEntry[];
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function steamRoots(): string[] {
  const home = homedir();
  switch (platform()) {
    case 'darwin':
      return [join(home, 'Library/Application Support/Steam')];
    case 'win32':
      return ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam'];
    default:
      return [join(home, '.steam/steam'), join(home, '.local/share/Steam'), join(home, '.var/app/com.valvesoftware.Steam/data/Steam')];
  }
}

/** Every Steam library folder, including extra drives listed in libraryfolders.vdf. */
function steamLibraries(): string[] {
  const libraries = new Set<string>();
  for (const root of steamRoots()) {
    if (!existsSync(root)) continue;
    libraries.add(root);
    const vdf = join(root, 'steamapps', 'libraryfolders.vdf');
    if (!existsSync(vdf)) continue;
    for (const match of readFileSync(vdf, 'utf8').matchAll(/"path"\s+"([^"]+)"/g)) {
      libraries.add(match[1].replace(/\\\\/g, '\\'));
    }
  }
  return [...libraries];
}

function findPack(folder: string): string | null {
  const macPack = join(folder, 'Melvor2.app', 'Contents', 'Resources', 'Melvor2.pck');
  if (existsSync(macPack)) return macPack;
  const packs = readdirSync(folder).filter((name) => name.toLowerCase().endsWith('.pck'));
  if (packs.length > 0) return join(folder, packs[0]);
  // Some exports append the pack to the executable instead.
  const executables = readdirSync(folder).filter((name) => /^melvor.*\.(exe|x86_64)$/i.test(name));
  return executables.length > 0 ? join(folder, executables[0]) : null;
}

function locateGame(explicit?: string): { pack: string; library: string | null } {
  if (explicit) {
    const path = resolve(explicit);
    if (!existsSync(path)) throw new Error(`Not found: ${path}`);
    if (statSync(path).isFile()) return { pack: path, library: null };
    const pack = findPack(path.endsWith('.app') ? resolve(path, '..') : path);
    if (!pack) throw new Error(`No Melvor2.pck under ${path}`);
    return { pack, library: null };
  }
  for (const library of steamLibraries()) {
    const folder = join(library, 'steamapps', 'common', GAME_FOLDER);
    if (!existsSync(folder)) continue;
    const pack = findPack(folder);
    if (pack) return { pack, library };
  }
  throw new Error('Could not find the Steam install of Melvor Idle 2. Pass --game with the path to Melvor2.pck.');
}

function steamBuildId(library: string | null): string | undefined {
  if (!library) return undefined;
  const manifest = join(library, 'steamapps', `appmanifest_${STEAM_APP_ID}.acf`);
  if (!existsSync(manifest)) return undefined;
  return readFileSync(manifest, 'utf8').match(/"buildid"\s+"(\d+)"/)?.[1];
}

async function readIndex(out: string): Promise<IngestIndex> {
  const path = join(out, 'index.json');
  if (!existsSync(path)) return { latest: null, builds: [] };
  return JSON.parse(readFileSync(path, 'utf8')) as IngestIndex;
}

async function main() {
  const out = resolve(argument('out') ?? 'public/game-data');
  const { pack, library } = locateGame(argument('game'));
  console.log(`Reading ${pack}`);

  const { bytes, kind, godotVersion } = await extractGameDataBytes(await openAsBlob(pack));
  const data = parseGameData(bytes);
  const summary = await summarizeGameData(data, bytes);
  const source: GameDataSource = { kind, fileName: basename(pack), godotVersion, steamBuildId: steamBuildId(library) };

  const index = await readIndex(out);
  const previous = index.builds.find((entry) => entry.summary.id === index.latest);
  if (previous?.summary.id === summary.id) {
    console.log(`Game data is unchanged (${summary.id}, Steam build ${source.steamBuildId ?? 'unknown'}).`);
    return;
  }

  await mkdir(join(out, summary.id), { recursive: true });
  await writeFile(join(out, summary.id, 'MelvorBase.json'), bytes);
  const entry: IndexEntry = { summary, source, importedAt: new Date().toISOString() };
  index.builds = [...index.builds.filter((existing) => existing.summary.id !== summary.id), entry];
  index.latest = summary.id;
  await writeFile(join(out, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);

  console.log(`Saved game data ${summary.id}: ${summary.totalObjects.toLocaleString()} objects in ${Object.keys(summary.objectCounts).length} types.`);
  console.log(`Steam build ${source.steamBuildId ?? 'unknown'}, Godot ${godotVersion ?? 'n/a'}.`);
  if (previous) {
    const before = parseGameData(readFileSync(join(out, previous.summary.id, 'MelvorBase.json')));
    console.log(`Changes since ${previous.source.steamBuildId ?? previous.summary.id}:`);
    for (const line of describeChanges(diffGameData(before, data), 40)) console.log(`  ${line}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
