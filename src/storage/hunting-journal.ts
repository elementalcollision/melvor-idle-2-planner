// Stores the Hunting journal in this browser: the first snapshot per character,
// the latest one, and every change in between.

import Dexie, { type Table } from 'dexie';
import { applyDeltas, huntingDelta, huntingSnapshot, type HuntingDelta, type HuntingSnapshot } from '../gamedata/hunting';
import type { DecodedSave } from '../schemas/save';

interface SnapshotRow {
  uuid: string;
  snapshot: HuntingSnapshot;
}

interface DeltaRow extends HuntingDelta {
  id?: number;
  uuid: string;
}

/** Keeps the history bounded: about a month of continuous hunting at one change per autosave. */
const MAX_DELTAS_PER_CHARACTER = 250_000;

class HuntingJournalDatabase extends Dexie {
  baselines!: Table<SnapshotRow, string>;
  latest!: Table<SnapshotRow, string>;
  deltas!: Table<DeltaRow, number>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({ baselines: '&uuid', latest: '&uuid', deltas: '++id, uuid, [uuid+at]' });
  }
}

export interface StoredJournal {
  baseline: HuntingSnapshot;
  latest: HuntingSnapshot;
  deltas: HuntingDelta[];
}

export type RecordResult = 'started' | 'recorded' | 'unchanged' | 'restarted' | 'skipped';

export class HuntingJournalStore {
  private readonly db: HuntingJournalDatabase;
  private queue: Promise<unknown> = Promise.resolve();

  /** maxDeltas: how many changes to keep per character before the oldest are folded into the starting point. */
  constructor(name = 'melvor-planner-hunting-journal', private readonly maxDeltas = MAX_DELTAS_PER_CHARACTER) {
    this.db = new HuntingJournalDatabase(name);
  }

  /** Compares a newly loaded save with the last one seen for the character and stores what changed. */
  record(save: DecodedSave): Promise<RecordResult> {
    // Saves can arrive close together; handle them one at a time.
    const run = this.queue.then(() => this.recordNow(save));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async recordNow(save: DecodedSave): Promise<RecordResult> {
    const snapshot = huntingSnapshot(save);
    if (!snapshot || save.demo) return 'skipped';
    const { uuid } = save;
    return this.db.transaction('rw', this.db.baselines, this.db.latest, this.db.deltas, async () => {
      const latest = await this.db.latest.get(uuid);
      if (!latest) {
        await this.db.baselines.put({ uuid, snapshot });
        await this.db.latest.put({ uuid, snapshot });
        return 'started';
      }
      if (Date.parse(snapshot.savedAt) <= Date.parse(latest.snapshot.savedAt)) return 'unchanged';
      const delta = huntingDelta(latest.snapshot, snapshot);
      if (delta === 'unrelated') {
        // A save that cannot follow the last one (an older backup, a reset): start the journal again.
        await this.db.deltas.where('uuid').equals(uuid).delete();
        await this.db.baselines.put({ uuid, snapshot });
        await this.db.latest.put({ uuid, snapshot });
        return 'restarted';
      }
      await this.db.latest.put({ uuid, snapshot });
      if (!delta) return 'unchanged';
      await this.db.deltas.add({ ...delta, uuid });
      const count = await this.db.deltas.where('uuid').equals(uuid).count();
      if (count > this.maxDeltas) {
        // Fold the oldest changes into the starting point, so the journal keeps its totals.
        const oldest = await this.db.deltas.where('[uuid+at]').between([uuid, Dexie.minKey], [uuid, Dexie.maxKey]).limit(count - this.maxDeltas).toArray();
        const baseline = await this.db.baselines.get(uuid);
        if (baseline) await this.db.baselines.put({ uuid, snapshot: applyDeltas(baseline.snapshot, oldest) });
        await this.db.deltas.bulkDelete(oldest.map((entry) => entry.id!));
      }
      return 'recorded';
    });
  }

  async load(uuid: string): Promise<StoredJournal | null> {
    const [baseline, latest, deltas] = await Promise.all([
      this.db.baselines.get(uuid),
      this.db.latest.get(uuid),
      this.db.deltas.where('[uuid+at]').between([uuid, Dexie.minKey], [uuid, Dexie.maxKey]).toArray(),
    ]);
    if (!baseline || !latest) return null;
    return { baseline: baseline.snapshot, latest: latest.snapshot, deltas: deltas.map(({ id: _id, uuid: _uuid, ...delta }) => delta) };
  }

  async clear(uuid: string): Promise<void> {
    await this.db.transaction('rw', this.db.baselines, this.db.latest, this.db.deltas, async () => {
      await this.db.deltas.where('uuid').equals(uuid).delete();
      await this.db.baselines.delete(uuid);
      await this.db.latest.delete(uuid);
    });
  }
}

let shared: HuntingJournalStore | null = null;

export function huntingJournalStore(): HuntingJournalStore {
  shared ??= new HuntingJournalStore();
  return shared;
}
