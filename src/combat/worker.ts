/// <reference lib="webworker" />
// Runs the combat engine off the page's main thread. The game data is read from this browser's own storage
// (IndexedDB) by id, so the large package never has to be copied across; the save comes with each request.

import type { GameDataPackage } from '../gamedata/game-data.ts';
import { gameDataStore } from '../gamedata/store.ts';
import type { CombatRates } from '../gamedata/combat-tasks.ts';
import { acquireTimes, analyze, catalog, CombatSession, detail, overview } from './engine.ts';
import { guildRates } from './guild-rates.ts';
import { adviceTimes } from './advice-times.ts';
import { questTimes } from './quest-times.ts';
import type { WorkerRequest, WorkerResponse } from './protocol.ts';

declare const self: DedicatedWorkerGlobalScope;

let pack: { id: string; data: GameDataPackage } | null = null;
let session: { key: string; value: CombatSession } | null = null;
let rates: { session: CombatSession; value: CombatRates } | null = null;
let queue: Promise<void> = Promise.resolve();

const post = (message: WorkerResponse) => self.postMessage(message);

/** The session's fight rates for guild tasks and combat levels, worked out once per session. */
function combatRates(current: CombatSession): CombatRates {
  if (rates?.session !== current) rates = { session: current, value: guildRates(current) };
  return rates.value;
}

async function handle(message: WorkerRequest) {
  const { id } = message;
  try {
    if (!pack || pack.id !== message.dataId) {
      const stored = await gameDataStore.get(message.dataId);
      if (!stored) throw new Error('The game data is not in this browser any more. Import it again in Settings.');
      pack = { id: stored.id, data: stored.data };
      session = null;
    }
    const key = `${message.dataId}|${message.saveId}`;
    if (!session || session.key !== key) session = { key, value: new CombatSession(pack.data, message.save) };
    const current = session.value;
    switch (message.type) {
      case 'catalog':
        post({ id, type: 'result', result: catalog(current) });
        break;
      case 'analyze':
        post({ id, type: 'result', result: analyze(current, message.target, message.options, (stage, fraction) => post({ id, type: 'progress', stage, fraction })) });
        break;
      case 'detail':
        post({ id, type: 'result', result: detail(current, message.target, message.options, message.key, message.setup, message.pool, message.change) });
        break;
      case 'overview':
        post({ id, type: 'result', result: overview(current, message.tab, message.options) });
        break;
      case 'questTimes':
        post({ id, type: 'result', result: questTimes(current) });
        break;
      case 'acquire':
        post({ id, type: 'result', result: acquireTimes(current, message.items, message.count) });
        break;
      case 'guildRates':
        post({ id, type: 'result', result: combatRates(current) });
        break;
      case 'adviceTimes':
        post({ id, type: 'result', result: adviceTimes(current, message.combat ? combatRates(current) : null) });
        break;
    }
  } catch (error) {
    post({ id, type: 'error', message: error instanceof Error ? error.message : 'The combat simulator stopped unexpectedly.' });
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  queue = queue.then(() => handle(event.data));
};
