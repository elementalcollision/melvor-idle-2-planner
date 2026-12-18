// Messages between the page and the combat worker.

import type { CombatRates } from '../gamedata/combat-tasks.ts';
import type { DecodedSave } from '../schemas/save.ts';
import type { Analysis, Catalog, CombatOptions, Detail, ItemTiming, OverviewRow, PoolKind, Target } from './engine.ts';
import type { AdviceTimes } from './advice-times.ts';
import type { QuestTiming } from './quest-times.ts';
import type { Setup } from './fighter.ts';

interface Base { id: number; dataId: string; saveId: string; save: DecodedSave }

export type WorkerRequest =
  | Base & { type: 'catalog' }
  | Base & { type: 'analyze'; target: Target; options: CombatOptions }
  | Base & { type: 'detail'; target: Target; options: CombatOptions; key: string; setup: Setup; pool: PoolKind; change: { id: string; choice: string | null } | null }
  | Base & { type: 'overview'; tab: 'train' | 'dungeons' | 'slayer'; options: CombatOptions }
  | Base & { type: 'guildRates' }
  | Base & { type: 'acquire'; items: string[]; count?: number }
  | Base & { type: 'questTimes' }
  | Base & { type: 'adviceTimes'; combat: boolean };

export type WorkerResponse =
  | { id: number; type: 'progress'; stage: string; fraction: number }
  | { id: number; type: 'result'; result: Analysis | Detail | OverviewRow[] | Catalog | CombatRates | Record<string, ItemTiming> | Record<string, QuestTiming> | AdviceTimes }
  | { id: number; type: 'error'; message: string };

type Payload<T extends WorkerRequest['type']> = Omit<Extract<WorkerRequest, { type: T }>, keyof Base>;

export type ResultOf<T extends WorkerRequest['type']> = T extends 'analyze' ? Analysis : T extends 'detail' ? Detail : T extends 'catalog' ? Catalog
  : T extends 'guildRates' ? CombatRates : T extends 'acquire' ? Record<string, ItemTiming>
  : T extends 'questTimes' ? Record<string, QuestTiming> : T extends 'adviceTimes' ? AdviceTimes : OverviewRow[];

let saveIds = new WeakMap<DecodedSave, string>();
let nextSave = 1;

/** Runs requests in a worker, one heavy search at a time: a new search stops the one before it. */
export class CombatClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void; progress?: (stage: string, fraction: number) => void; heavy: boolean }>();

  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const message = event.data;
      const entry = this.pending.get(message.id);
      if (!entry) return;
      if (message.type === 'progress') { entry.progress?.(message.stage, message.fraction); return; }
      this.pending.delete(message.id);
      if (message.type === 'result') entry.resolve(message.result as never);
      else entry.reject(new Error(message.message));
    };
    worker.onerror = (event) => {
      for (const entry of this.pending.values()) entry.reject(new Error(event.message || 'The combat simulator stopped unexpectedly.'));
      this.pending.clear();
      this.worker?.terminate();
      this.worker = null;
    };
    this.worker = worker;
    return worker;
  }

  /** Stops whatever is running (a search you no longer need). */
  cancel() {
    if (!this.worker || this.pending.size === 0) return;
    this.worker.terminate();
    this.worker = null;
    for (const entry of this.pending.values()) entry.reject(new CancelledError());
    this.pending.clear();
  }

  request<T extends WorkerRequest['type']>(type: T, dataId: string, save: DecodedSave, payload: Omit<Payload<T>, 'type'>,
    progress?: (stage: string, fraction: number) => void): Promise<ResultOf<T>> {
    const heavy = type === 'analyze';
    if (heavy && [...this.pending.values()].some((entry) => entry.heavy)) this.cancel();
    let saveId = saveIds.get(save);
    if (!saveId) {
      saveId = String(nextSave++);
      saveIds.set(save, saveId);
    }
    const id = this.nextId++;
    const worker = this.start();
    return new Promise<ResultOf<T>>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: never) => void, reject, progress, heavy });
      worker.postMessage({ ...payload, type, id, dataId, saveId, save } as unknown as WorkerRequest);
    });
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
    saveIds = new WeakMap();
  }
}

export class CancelledError extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'CancelledError';
  }
}
