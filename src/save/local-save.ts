/// <reference types="vite/client" />
// Talks to the planner's own server (scripts/local-save-plugin.ts), which reads
// the game's saves from this computer. Only available when the planner runs
// locally with `npm run dev` or `npm run preview`.

import { z } from 'zod';
import type { DecodedSave } from '../schemas/save';
import { decodeCompressedSave } from './decoder';

const route = `${import.meta.env.BASE_URL}__local-save`;

const statusSchema = z.object({
  folder: z.string(),
  exists: z.boolean(),
  saves: z.array(z.object({ path: z.string(), sizeBytes: z.number(), lastModified: z.number() })),
});

export type LocalSaveStatus = z.infer<typeof statusSchema>;
export type LocalSaveEntry = LocalSaveStatus['saves'][number];

export interface LocalSave {
  save: DecodedSave;
  path: string;
  lastModified: number;
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === 'string') return body.error;
  } catch {
    // Not JSON.
  }
  return `The planner's server answered ${response.status}.`;
}

/** The save folder as the planner's server sees it, or null when the planner is not served locally. */
export async function localSaveStatus(): Promise<LocalSaveStatus | null> {
  let response: Response;
  try {
    response = await fetch(`${route}/status`, { cache: 'no-store' });
  } catch {
    return null;
  }
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return null;
  const parsed = statusSchema.safeParse(await response.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}

/**
 * Loads the newest save, or the one at `path`. Resolves to null when it has not
 * changed since `since`, so polling costs almost nothing.
 */
export async function fetchLocalSave(options: { path?: string | null; since?: number } = {}): Promise<LocalSave | null> {
  const query = new URLSearchParams();
  if (options.path) query.set('path', options.path);
  if (options.since) query.set('since', String(options.since));
  const response = await fetch(`${route}/latest${query.size ? `?${query}` : ''}`, { cache: 'no-store' });
  if (response.status === 204) return null;
  if (!response.ok) throw new Error(await errorMessage(response));
  const path = decodeURIComponent(response.headers.get('x-save-path') ?? '');
  const lastModified = Number(response.headers.get('x-save-modified'));
  const save = await decodeCompressedSave(new Uint8Array(await response.arrayBuffer()));
  return { save, path, lastModified: Number.isFinite(lastModified) ? lastModified : Date.now() };
}
