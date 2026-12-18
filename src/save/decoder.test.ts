import { existsSync, readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodedSaveSchema } from '../schemas/save';
import { streamDecompress, type BrotliStreamApi } from './brotli';
import {
  base64ToBytes,
  datetimeFromBinary,
  decodeCompressedSave,
  parseDecompressedSave,
  saveCompatibility,
  SaveFormatError,
} from './decoder';

/** Node's zlib accepts the game's unterminated Brotli stream when told to flush. */
const nodeDecompress = async (bytes: Uint8Array) =>
  new Uint8Array(zlib.brotliDecompressSync(bytes, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH }));

class Writer {
  private chunks: number[] = [];

  bytes(values: ArrayLike<number>) {
    for (let index = 0; index < values.length; index++) this.chunks.push(values[index]);
    return this;
  }

  i32(value: number) {
    const view = new DataView(new ArrayBuffer(4));
    view.setInt32(0, value, true);
    return this.bytes(new Uint8Array(view.buffer));
  }

  i64(value: bigint) {
    const view = new DataView(new ArrayBuffer(8));
    view.setBigInt64(0, value, true);
    return this.bytes(new Uint8Array(view.buffer));
  }

  f64(value: number) {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, value, true);
    return this.bytes(new Uint8Array(view.buffer));
  }

  byte(value: number) {
    return this.bytes([value]);
  }

  string(value: string) {
    const encoded = new TextEncoder().encode(value);
    let length = encoded.length;
    do {
      let byte = length & 0x7f;
      length >>>= 7;
      if (length > 0) byte |= 0x80;
      this.chunks.push(byte);
    } while (length > 0);
    return this.bytes(encoded);
  }

  table(entries: [string, Uint8Array][]) {
    this.i32(entries.length);
    for (const [name, payload] of entries) this.string(name).i32(payload.length).bytes(payload);
    return this;
  }

  done() {
    return new Uint8Array(this.chunks);
  }
}

const w = () => new Writer();

// 2025-01-02T03:04:05Z in .NET ticks, with the DateTimeKind.Utc flag (bit 62) set.
const SAVED_TICKS = (BigInt(Date.UTC(2025, 0, 2, 3, 4, 5)) * 10_000n + 621_355_968_000_000_000n) | (1n << 62n);

function buildSave(entities: [string, [string, Uint8Array][]][], version = 34) {
  return w()
    .i32(version)
    .bytes([0x78, 0x56, 0x34, 0x12, 0x34, 0x12, 0x78, 0x46, 0x91, 2, 3, 4, 5, 6, 7, 8])
    .string('Tester')
    .string('Test')
    .i64(SAVED_TICKS)
    .string('Woodcutting')
    .string('icon')
    .string('Oak Tree')
    .string('icon')
    .i32(42)
    .i64(1234n)
    .i64(56n)
    .byte(0)
    .table(entities.map(([name, components]) => [name, w().table(components).done()]))
    .done();
}

const experience = (xp: number, level?: number) => {
  const writer = w().f64(xp);
  if (level !== undefined) writer.i32(level);
  return writer.done();
};

/** One bank tab; `icon` is the tab trailer: absent (v29), flag only (v32), or flag + item (v34). */
function inventory(icon: 'absent' | 'none' | string) {
  const writer = w().i32(0).i32(1).bytes(new Uint8Array(14)).i32(2);
  writer.i32(5).bytes([0, 0]).string('MelvorBase:Oak_Logs');
  writer.i32(3).bytes([0, 0]).string('MelvorBase:Oak_Logs');
  writer.string('Main').i32(1).bytes([0, 0]).string('tag');
  if (icon === 'none') writer.byte(0);
  else if (icon !== 'absent') writer.byte(1).string(icon);
  return writer.done();
}

describe('save decoder', () => {
  it('converts .NET binary DateTime values to RFC 3339', () => {
    expect(datetimeFromBinary(SAVED_TICKS)).toBe('2025-01-02T03:04:05Z');
    expect(datetimeFromBinary(SAVED_TICKS + 1_234_567n)).toBe('2025-01-02T03:04:05.1234567Z');
  });

  it('parses the header, skills, bank and wallet of a synthetic save', () => {
    const save = parseDecompressedSave(
      buildSave([
        ['MelvorBase:Woodcutting', [['MelvorBase:Experience', experience(1500)]]],
        ['MelvorBase:Mining', [['MelvorBase:Experience', experience(20, 5)]]],
        [
          'MelvorBase:Bank',
          [
            ['MelvorBase:Inventory', inventory('none')],
            ['MelvorBase:Wallet', w().i32(1).i64(99n).string('MelvorBase:GP').done()],
          ],
        ],
      ]),
    );

    expect(decodedSaveSchema.parse(save)).toEqual(save);
    expect(save).toMatchObject({
      version: 34,
      uuid: '12345678-1234-4678-9102-030405060708',
      name: 'Tester',
      savedAt: '2025-01-02T03:04:05Z',
      totalLevel: 42,
      gp: '1234',
      slayerCoins: '56',
      activity: { kind: 'Woodcutting', target: 'Oak Tree' },
      skills: [
        { name: 'Woodcutting', level: null, xp: 1500 },
        { name: 'Mining', level: 5, xp: 20 },
      ],
      bank: { tabs: 1, stacks: 2, items: { Oak_Logs: 8 }, unknownTrailingBytes: 0 },
      wallet: { GP: '99' },
    });
  });

  it('reads bank tabs written by versions 29, 32 and 34', () => {
    for (const icon of ['absent', 'none', 'MelvorBase:NormalLog']) {
      const save = parseDecompressedSave(buildSave([['MelvorBase:Bank', [['MelvorBase:Inventory', inventory(icon)]]]]));
      expect(save.bank.items).toEqual({ Oak_Logs: 8 });
      expect(save.bank.unknownTrailingBytes).toBe(0);
    }
  });

  it('keeps the bank layout: tabs, skills, flags and the version 34 settings', () => {
    const tab = (label: string, icon: string | null, stacks: [number, number, number, string][], tags: [number, number, string][]) => {
      const writer = w().bytes(new Uint8Array(14)).i32(stacks.length);
      for (const [quantity, placeholder, locked, item] of stacks) writer.i32(quantity).bytes([placeholder, locked]).string(item);
      writer.string(label).i32(tags.length);
      for (const [products, ingredients, tag] of tags) writer.bytes([products, ingredients]).string(tag);
      return (icon ? writer.byte(1).string(icon) : writer.byte(0)).done();
    };
    const settings = w()
      .i32(1).string('MelvorBase:Rune_Sword')
      .i32(2).i32(0).string('MelvorBase:Oak_Logs').i32(1).string('MelvorBase:Rune_Sword')
      .i32(1).i32(7).string('MelvorBase:Oak_Logs')
      .i32(2).string('MelvorBase:Oak_Logs').string('MelvorBase:Shrimp')
      .bytes([0, 1, 1]).i32(3)
      .done();
    const tabs = w().i32(1).i32(2)
      .bytes(tab('Logs', 'MelvorBase:Oak_Logs', [[8, 1, 0, 'MelvorBase:Oak_Logs'], [0, 1, 0, 'MelvorBase:Shrimp']], [[1, 0, 'MelvorBase:Woodcutting']]))
      .bytes(tab('Gear', null, [[1, 0, 1, 'MelvorBase:Rune_Sword']], []))
      .done();
    const read = (payload: Uint8Array) => parseDecompressedSave(buildSave([['MelvorBase:Bank', [['MelvorBase:Inventory', payload]]]])).bank;

    const bank = read(new Uint8Array([...tabs, ...settings]));
    expect(bank).toMatchObject({ tabs: 2, stacks: 3, items: { Oak_Logs: 8, Rune_Sword: 1 }, unknownTrailingBytes: 0 });
    expect(bank.layout).toEqual({
      newItemTab: 1,
      tabs: [
        { label: 'Logs', icon: 'Oak_Logs', affinities: [{ tag: 'Woodcutting', products: true, ingredients: false }], stacks: [
          { item: 'Oak_Logs', quantity: 8, placeholder: true, locked: false },
          { item: 'Shrimp', quantity: 0, placeholder: true, locked: false },
        ] },
        { label: 'Gear', icon: null, affinities: [], stacks: [{ item: 'Rune_Sword', quantity: 1, placeholder: false, locked: true }] },
      ],
      settings: {
        lockedItems: ['Rune_Sword'],
        itemTabs: { Oak_Logs: 0, Rune_Sword: 1 },
        customOrder: { Oak_Logs: 7 },
        placeholderItems: ['Oak_Logs', 'Shrimp'],
        configurationLocked: false,
        autoSort: true,
        automaticPlaceholders: true,
        sorting: 3,
      },
    });
    expect(decodedSaveSchema.shape.bank.parse(bank)).toEqual(bank);

    // Settings in a layout this decoder does not know: the tabs still count, the bytes are reported.
    const odd = read(new Uint8Array([...tabs, 9, 9, 9]));
    expect(odd.items).toEqual({ Oak_Logs: 8, Rune_Sword: 1 });
    expect(odd.layout?.tabs).toHaveLength(2);
    expect(odd.layout?.settings).toBeNull();
    expect(odd.unknownTrailingBytes).toBe(3);
  });

  it('records a component whose layout changed instead of rejecting the save', () => {
    const save = parseDecompressedSave(
      buildSave(
        [
          ['MelvorBase:Shop', [['MelvorBase:Shop', new Uint8Array([1, 2, 3])]]],
          ['MelvorBase:Bank', [['MelvorBase:Inventory', new Uint8Array([9, 9])]]],
        ],
        99,
      ),
    );
    expect(save.shopPurchases).toBeNull();
    expect(save.bank.items).toEqual({});
    expect(save.unknownComponents).toContainEqual({ entity: 'Shop', component: 'Shop', sizeBytes: 3 });
    const compatibility = saveCompatibility(save);
    expect(compatibility.verified).toBe(false);
    expect(compatibility.unreadCore).toEqual(['Bank.Inventory']);
  });

  it('parses toolbelts, shop purchases and Woody without a version gate', () => {
    const toolbelt = w()
      .table([
        ['Axe', w().i32(1).byte(1).string('MelvorBase:Iron_Axe').done()],
        ['Empty', w().i32(0).byte(0).done()],
      ])
      .i32(0)
      .done();
    const shop = w().bytes(new Uint8Array(11)).i32(1).i32(2).string('MelvorBase:Extra_Bank_Slot').done();
    const pets = w().table([['MelvorBase:Woody', new Uint8Array([1, 0])]]).done();

    const save = parseDecompressedSave(
      buildSave(
        [
          ['MelvorBase:Woodcutting', [['MelvorBase:Toolbelt', toolbelt], ['MelvorBase:Pets', pets]]],
          ['MelvorBase:Shop', [['MelvorBase:Shop', shop]]],
        ],
        40,
      ),
    );

    expect(save.woodcuttingToolbelt).toEqual({ Axe: 'MelvorBase:Iron_Axe' });
    expect(save.toolbelts).toEqual({ 'MelvorBase:Woodcutting': { Axe: { item: 'MelvorBase:Iron_Axe', quantity: 1 } } });
    expect(save.shopPurchases).toEqual({ 'MelvorBase:Extra_Bank_Slot': 2 });
    expect(save.woodyUnlocked).toBe(true);
    expect(save.unknownComponents).toEqual([]);
  });

  it('parses quests, statistics, guilds, pets, equipment and the Hunting journal', () => {
    const goal = (progress: number, complete: boolean) => w().f64(progress).byte(complete ? 1 : 0).byte(0).done();
    const task = (state: number, goals: [string, Uint8Array][]) => w().table(goals).bytes([0, 0, 0]).i32(state).done();
    const step = (state: number, tasks: [string, Uint8Array][]) => w().table(tasks).byte(0).i32(state).done();
    const quests = w()
      .table([
        ['MelvorBase:MQ1', w().i32(3).table([['0', step(2, [['0', task(2, [['0', goal(5, true)]])]])]]).done()],
        ['MelvorBase:MQ2', w().i32(1).table([
          ['0', step(2, [['0', task(2, [['0', goal(1, true)]])]])],
          ['1', step(1, [['0', task(1, [['0', goal(3, false)], ['1', goal(0, false)]])]])],
        ]).done()],
      ])
      // Tracked quest and NPC names follow the table.
      .bytes([0, 0, 1]).string('MelvorBase:MQ2').i32(0)
      .done();
    const statistics = w()
      .table([['MelvorBase:WoodcuttingActions', w().f64(1200).done()]])
      .table([['MelvorBase:BankItemFound', w().i32(2).f64(7).string('MelvorBase:BirdNest').f64(1).string('MelvorBase:Ruby').done()]])
      .done();
    const guild = w()
      .byte(1).string('MelvorBase:Novice')
      .table([
        ['MelvorBase:HerbloreTask1', w().byte(1).string('0').i32(10).f64(40).byte(1).byte(0).byte(1).done()],
        ['MelvorBase:HerbloreTask2', w().byte(0).byte(1).done()],
      ])
      .done();
    const equipment = w()
      .table([
        ['MelvorBase:Weapon', w().i32(1).byte(0).byte(1).string('MelvorBase:RuneSword').done()],
        ['MelvorBase:Ammo', w().i32(-1).byte(0).byte(0).done()],
      ])
      .done();
    const journal = w()
      .table([
        ['MelvorBase:WildChicken', w().byte(1).f64(120).byte(1).f64(1).f64(2).f64(3).f64(4).done()],
        ['MelvorBase:Raptor', w().byte(0).f64(0).byte(0).f64(0).f64(0).done()],
      ])
      .i32(3).i32(1)
      .done();

    const save = parseDecompressedSave(
      buildSave([
        ['MelvorBase:Quests', [['MelvorBase:Quests', quests], ['MelvorBase:Statistics', w().table([['MelvorBase:QuestsCompleted', w().f64(1).done()]]).done()]]],
        ['MelvorBase:Herblore', [['MelvorBase:MasteryGuild', guild], ['MelvorBase:Pets', w().table([['MelvorBase:Herby', new Uint8Array([1, 0, 0])]]).done()]]],
        ['MelvorBase:Woodcutting', [['MelvorBase:Statistics', statistics]]],
        ['MelvorBase:Combat', [['MelvorBase:Equipment', equipment]]],
        ['MelvorBase:Hunting', [['MelvorBase:Journal', journal]]],
      ]),
    );

    expect(decodedSaveSchema.parse(save)).toEqual(save);
    expect(save.unknownComponents).toEqual([]);
    expect(save.quests?.['MelvorBase:MQ1']).toEqual({
      state: 3,
      steps: { 0: { state: 2, tasks: { 0: { state: 2, goals: { 0: { progress: 5, complete: true } } } } } },
    });
    expect(save.quests?.['MelvorBase:MQ2'].steps['1'].tasks['0'].goals).toEqual({
      0: { progress: 3, complete: false },
      1: { progress: 0, complete: false },
    });
    expect(save.statistics).toEqual({
      'MelvorBase:QuestsCompleted': 1,
      'MelvorBase:WoodcuttingActions': 1200,
      'MelvorBase:BankItemFound': { 'MelvorBase:BirdNest': 7, 'MelvorBase:Ruby': 1 },
    });
    expect(save.masteryGuilds?.['MelvorBase:Herblore']).toEqual({
      'MelvorBase:HerbloreTask1': { goalComplete: true, progress: 40, triggerMet: true },
      'MelvorBase:HerbloreTask2': { goalComplete: null, progress: null, triggerMet: true },
    });
    expect(save.pets).toEqual({ 'MelvorBase:Herby': true });
    expect(save.equipment).toEqual({ 'MelvorBase:Weapon': { item: 'MelvorBase:RuneSword', quantity: 1 } });
    expect(save.huntingJournal).toEqual({
      animals: { 'MelvorBase:WildChicken': { discovered: true, xp: 120 }, 'MelvorBase:Raptor': { discovered: false, xp: 0 } },
      uniqueRareSpecies: 3,
      uniqueCollectables: 1,
    });
  });

  it('keeps the rest of the save when a quest record has an unknown layout', () => {
    const quests = w().table([['MelvorBase:MQ1', w().i32(99).done()]]).done();
    const save = parseDecompressedSave(buildSave([['MelvorBase:Quests', [['MelvorBase:Quests', quests]]]]));
    expect(save.quests).toBeNull();
    expect(save.unknownComponents).toContainEqual({ entity: 'Quests', component: 'Quests', sizeBytes: quests.length });
  });

  it('rejects truncated data and invalid Base64', () => {
    expect(() => parseDecompressedSave(new Uint8Array([34, 0, 0]))).toThrow(SaveFormatError);
    expect(() => base64ToBytes('not base64!')).toThrow(SaveFormatError);
  });

  it('decompresses an unterminated Brotli stream through the streaming wrapper', async () => {
    const raw = buildSave([['MelvorBase:Mining', [['MelvorBase:Experience', experience(10)]]]]);
    // Flush without finishing, so the stream has no end marker, like the game's saves.
    const unterminated = new Uint8Array(
      zlib.brotliCompressSync(raw, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH }),
    );
    expect(() => zlib.brotliDecompressSync(unterminated)).toThrow();
    const save = await decodeCompressedSave(unterminated, nodeDecompress);
    expect(save.skills).toEqual([{ name: 'Mining', level: null, xp: 10 }]);

    const { createRequire } = await import('node:module');
    const wasm = createRequire(import.meta.url)('brotli-wasm') as BrotliStreamApi;
    expect(streamDecompress(wasm, unterminated)).toEqual(raw);
  });
});

// Real saves are personal data and are never committed. Point this at local
// files to check a new game version:
//   MELVOR_PLANNER_TEST_SAVES=/path/a.sav:/path/b.sav npx vitest run src/save
const localSaves = (process.env.MELVOR_PLANNER_TEST_SAVES ?? '')
  .split(':')
  .filter((path) => path && existsSync(path));

describe.runIf(localSaves.length > 0)('local game saves', () => {
  it.each(localSaves)('decodes %s with the Node and WebAssembly decompressors', async (path) => {
    const compressed = new Uint8Array(readFileSync(path));
    const save = await decodeCompressedSave(compressed, nodeDecompress);
    expect(decodedSaveSchema.parse(save)).toEqual(save);
    expect(save.skills.length).toBeGreaterThan(20);
    expect(Object.keys(save.bank.items).length).toBeGreaterThan(0);
    // The whole bank layout is read: every tab and stack, and from version 34 the settings after them.
    const layout = save.bank.layout!;
    expect(layout.tabs).toHaveLength(save.bank.tabs);
    expect(layout.tabs.reduce((sum, tab) => sum + tab.stacks.length, 0)).toBe(save.bank.stacks);
    if (save.version >= 34) {
      expect(save.bank.unknownTrailingBytes).toBe(0);
      expect(layout.settings).not.toBeNull();
      for (const tab of Object.values(layout.settings!.itemTabs)) expect(tab).toBeLessThan(layout.tabs.length);
    }

    // The browser path uses brotli-wasm's streaming API; its Node build is CommonJS.
    const { createRequire } = await import('node:module');
    const wasm = createRequire(import.meta.url)('brotli-wasm') as BrotliStreamApi;
    const raw = streamDecompress(wasm, compressed);
    expect(raw).toEqual(await nodeDecompress(compressed));

    console.info(
      JSON.stringify({
        path,
        version: save.version,
        totalLevel: save.totalLevel,
        skills: save.skills.length,
        bankItems: Object.keys(save.bank.items).length,
        bankTrailing: save.bank.unknownTrailingBytes,
        walletKeys: Object.keys(save.wallet),
        toolbelts: save.toolbelts ? Object.keys(save.toolbelts).length : null,
        agility: save.agilityTechniqueXp,
        constellations: save.astrologyConstellations ? Object.keys(save.astrologyConstellations).length : null,
        shopPurchases: save.shopPurchases ? Object.keys(save.shopPurchases).length : null,
        masteryTasks: save.woodcuttingMasteryTasks ? Object.keys(save.woodcuttingMasteryTasks).length : null,
        woody: save.woodyUnlocked,
        quests: save.quests ? Object.fromEntries(Object.entries(save.quests).map(([id, quest]) => [id.slice(11), quest.state])) : null,
        statistics: save.statistics ? Object.keys(save.statistics).length : null,
        guilds: save.masteryGuilds ? Object.keys(save.masteryGuilds).length : null,
        pets: save.pets ? Object.values(save.pets).filter(Boolean).length : null,
        equipment: save.equipment ? Object.keys(save.equipment).length : null,
        journal: save.huntingJournal ? { animals: Object.keys(save.huntingJournal.animals).length, rare: save.huntingJournal.uniqueRareSpecies, collectables: save.huntingJournal.uniqueCollectables } : null,
        parsedAs: saveCompatibility(save),
        unparsed: save.unknownComponents
          .filter((entry) =>
            ['Inventory', 'Wallet', 'Toolbelt', 'Techniques', 'Shop', 'MasteryGuild', 'Pets', 'Action', 'Quests', 'Statistics', 'Equipment', 'Journal'].includes(entry.component),
          )
          .map((entry) => `${entry.entity}.${entry.component}`),
      }),
    );
  });
});
