// The game's own data package, read from the player's installation.
//
// The planner ships hand-checked datasets, but every game update can add
// items, recipes and requirements. Importing `Data/Packages/MelvorBase.json`
// from the installed game (inside Melvor2.pck) lets the planner follow the
// game the day it updates. This file has no browser or Node dependencies so
// the CLI can share it.
//
// The game data belongs to the game's developer. It is read from the user's
// own copy and kept on their device; it is never bundled with the planner.

import { readPckEntry, readPckIndex } from './pck.ts';

export const GAME_DATA_PATH = 'Data/Packages/MelvorBase.json';
const MAX_GAME_DATA_BYTES = 256 * 1024 * 1024;

export interface GameObject {
  Id: string;
  [field: string]: unknown;
}

export interface GameDataPackage {
  Namespace: string;
  Objects: Record<string, GameObject[]>;
  EntityConfig?: Record<string, unknown>;
  GlobalModifierDescriptions?: unknown[];
  ComponentModifierDescriptions?: unknown[];
}

export interface GameDataSource {
  kind: 'pck' | 'json';
  fileName: string;
  godotVersion?: string;
  /** Steam build id, when the CLI could read it from the Steam manifest. */
  steamBuildId?: string;
}

export interface GameDataSummary {
  /** First 16 hex digits of the SHA-256 of the package bytes; identical data gives the same id. */
  id: string;
  namespace: string;
  sizeBytes: number;
  objectCounts: Record<string, number>;
  totalObjects: number;
}

export interface GameDataTypeChange {
  type: string;
  added: string[];
  removed: string[];
  changed: string[];
}

export class GameDataError extends Error {}

export function parseGameData(bytes: Uint8Array): GameDataPackage {
  if (bytes.length > MAX_GAME_DATA_BYTES) throw new GameDataError('The game data package is too large.');
  let value: unknown;
  try {
    // The game writes a UTF-8 byte order mark; TextDecoder strips it.
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new GameDataError('The game data package is not valid JSON.');
  }
  if (typeof value !== 'object' || value === null) throw new GameDataError('The game data package has an unknown layout.');
  const data = value as Partial<GameDataPackage>;
  if (typeof data.Namespace !== 'string' || typeof data.Objects !== 'object' || data.Objects === null) {
    throw new GameDataError('This is not a Melvor Idle 2 data package (Namespace and Objects are missing).');
  }
  for (const [type, objects] of Object.entries(data.Objects)) {
    if (!Array.isArray(objects) || objects.some((object) => typeof object?.Id !== 'string')) {
      throw new GameDataError(`Game data type ${type} has an unknown layout.`);
    }
  }
  return data as GameDataPackage;
}

export async function contentId(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest.subarray(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function summarizeGameData(data: GameDataPackage, bytes: Uint8Array): Promise<GameDataSummary> {
  const objectCounts = Object.fromEntries(
    Object.entries(data.Objects)
      .map(([type, objects]) => [type, objects.length] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  return {
    id: await contentId(bytes),
    namespace: data.Namespace,
    sizeBytes: bytes.length,
    objectCounts,
    totalObjects: Object.values(objectCounts).reduce((sum, count) => sum + count, 0),
  };
}

/**
 * Pulls the data package out of whatever the user picked: the game's
 * Melvor2.pck (or an executable with the pack appended) or the JSON itself.
 */
export async function extractGameDataBytes(blob: Blob): Promise<{ bytes: Uint8Array; kind: 'pck' | 'json'; godotVersion?: string }> {
  const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const text = new TextDecoder().decode(head).replace(/^﻿/, '').trimStart();
  if (text.startsWith('{')) return { bytes: new Uint8Array(await blob.arrayBuffer()), kind: 'json' };

  const index = await readPckIndex(blob);
  const entry = index.entries.find((candidate) => candidate.path === GAME_DATA_PATH);
  if (!entry) throw new GameDataError(`The pack does not contain ${GAME_DATA_PATH}. Choose Melvor2.pck from the game folder.`);
  return { bytes: await readPckEntry(blob, entry), kind: 'pck', godotVersion: index.godotVersion };
}

/** Lists what a game update added, removed or changed, per object type. */
export function diffGameData(previous: GameDataPackage, next: GameDataPackage): GameDataTypeChange[] {
  const types = new Set([...Object.keys(previous.Objects), ...Object.keys(next.Objects)]);
  const changes: GameDataTypeChange[] = [];
  for (const type of [...types].sort()) {
    const before = new Map((previous.Objects[type] ?? []).map((object) => [object.Id, object]));
    const after = new Map((next.Objects[type] ?? []).map((object) => [object.Id, object]));
    const added = [...after.keys()].filter((id) => !before.has(id));
    const removed = [...before.keys()].filter((id) => !after.has(id));
    const changed = [...after.keys()].filter(
      (id) => before.has(id) && JSON.stringify(before.get(id)) !== JSON.stringify(after.get(id)),
    );
    if (added.length || removed.length || changed.length) changes.push({ type, added, removed, changed });
  }
  return changes;
}

export function describeChanges(changes: GameDataTypeChange[], limit = 12): string[] {
  if (changes.length === 0) return ['No differences from the previous data.'];
  return changes.slice(0, limit).map(({ type, added, removed, changed }) => {
    const parts = [
      added.length && `+${added.length} new`,
      removed.length && `−${removed.length} removed`,
      changed.length && `${changed.length} changed`,
    ].filter(Boolean);
    const examples = added.slice(0, 3).join(', ');
    return `${type}: ${parts.join(', ')}${examples ? ` (e.g. ${examples})` : ''}`;
  }).concat(changes.length > limit ? [`…and ${changes.length - limit} more types`] : []);
}
