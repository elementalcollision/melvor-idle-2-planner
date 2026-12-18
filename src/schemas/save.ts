import { z } from 'zod';

const safeName = z.string().max(256);
const finiteXp = z.number().finite().nonnegative();
const integerCount = z.number().int().nonnegative().max(10_000_000);
const gameId = z.string().min(1).max(256);
const progressState = z.number().int().min(0).max(15);

/** One stack in a bank tab. A placeholder keeps its slot when the quantity reaches 0. */
export const bankStackSchema = z.object({
  item: gameId,
  quantity: integerCount.max(2_147_483_647),
  placeholder: z.boolean(),
  locked: z.boolean(),
});

/** A skill a bank tab collects: new items made (products) or used (ingredients) by it go to the tab. */
export const bankAffinitySchema = z.object({ tag: gameId, products: z.boolean(), ingredients: z.boolean() });

export const bankTabSchema = z.object({
  label: safeName,
  /** Item shown on the tab, when the player picked one. */
  icon: gameId.nullable(),
  affinities: z.array(bankAffinitySchema).max(64),
  stacks: z.array(bankStackSchema).max(100_000),
});

/** Bank-wide settings, written by save version 34 after the tabs. */
export const bankSettingsSchema = z.object({
  lockedItems: z.array(gameId).max(100_000),
  /** The tab each item returns to, by tab index. */
  itemTabs: z.record(gameId, z.number().int().min(0).max(255)),
  /** Position of each item when the bank uses the custom order. */
  customOrder: z.record(gameId, z.number().int()),
  /** Items that keep their slot when used up. */
  placeholderItems: z.array(gameId).max(100_000),
  configurationLocked: z.boolean(),
  autoSort: z.boolean(),
  automaticPlaceholders: z.boolean(),
  /** The game's sort order: 0 default, 1–6 by value or quantity, 7 custom. */
  sorting: z.number().int().min(-1).max(64),
});

export const bankLayoutSchema = z.object({
  /** Tab index new items go to when nothing else places them. */
  newItemTab: z.number().int(),
  tabs: z.array(bankTabSchema).max(256),
  settings: bankSettingsSchema.nullable(),
});

/** A quest as the save records it. States: 0 not started, 1 active, 2 step/task complete, 3 quest complete. */
export const questProgressSchema = z.object({
  state: progressState,
  steps: z.record(z.string().max(64), z.object({
    state: progressState,
    tasks: z.record(z.string().max(64), z.object({
      state: progressState,
      goals: z.record(z.string().max(64), z.object({ progress: z.number().finite(), complete: z.boolean() })),
    })),
  })),
});

const equippedItemSchema = z.object({ item: gameId, quantity: z.number().int() });

/** One combat loadout. A field the save could not be read for is left out; null means nothing is chosen. */
export const combatSetupSchema = z.object({
  equipment: z.record(gameId, equippedItemSchema).optional(),
  toolbelt: z.record(gameId, equippedItemSchema).optional(),
  food: gameId.nullable().optional(),
  prayers: z.record(gameId, gameId).optional(),
  spell: gameId.nullable().optional(),
  imbuement: gameId.nullable().optional(),
  stance: gameId.nullable().optional(),
});

export const decodedSkillSchema = z.object({
  name: z.string().min(1).max(128),
  level: z.number().int().min(1).max(200).nullable(),
  xp: finiteXp,
});

export const decodedSaveSchema = z.object({
  version: z.number().int().positive().max(10_000),
  uuid: z.uuid(),
  name: safeName,
  mode: safeName,
  savedAt: z.iso.datetime({ offset: true }),
  demo: z.boolean(),
  totalLevel: z.number().int().nonnegative().max(100_000),
  gp: z.string().regex(/^-?\d{1,20}$/),
  slayerCoins: z.string().regex(/^-?\d{1,20}$/),
  activity: z.object({
    kind: safeName.nullable(),
    target: safeName.nullable(),
  }),
  skills: z.array(decodedSkillSchema).max(512),
  bank: z.object({
    stacks: integerCount,
    tabs: integerCount,
    items: z.record(z.string().min(1).max(256), integerCount),
    unknownTrailingBytes: integerCount,
    /** Tabs, stacks and settings as the game lays them out; absent in profiles saved before 0.6.7. */
    layout: bankLayoutSchema.nullish(),
  }),
  wallet: z.record(z.string().min(1).max(256), z.string().regex(/^-?\d{1,20}$/)),
  woodcuttingToolbelt: z.record(z.string().min(1).max(256), z.string().min(1).max(256)).nullish(),
  miningToolbelt: z.record(z.string().min(1).max(256), z.string().min(1).max(256)).nullish(),
  fishingToolbelt: z.record(z.string().min(1).max(256), z.string().min(1).max(256)).nullish(),
  thievingToolbelt: z.record(z.string().min(1).max(256), z.string().min(1).max(256)).nullish(),
  agilityTechniqueXp: z.object({
    Climbing: finiteXp.optional(),
    Jumping: finiteXp.optional(),
    Evading: finiteXp.optional(),
    Balancing: finiteXp.optional(),
    Rappelling: finiteXp.optional(),
  }).nullish(),
  deedreeNodes: z.array(z.string().min(1).max(256)).max(64).nullish(),
  astrologyConstellations: z.record(z.string().min(1).max(256), z.object({
    knowledge: finiteXp,
    minorNodes: z.array(z.string().min(1).max(256)).max(64),
    majorNodes: z.array(z.string().min(1).max(256)).max(64),
  })).nullish(),
  shopPurchases: z.record(z.string().min(1).max(256), z.number().int().nonnegative().max(2_147_483_647)).nullish(),
  woodcuttingMasteryTasks: z.record(z.string().min(1).max(256), z.object({
    goalComplete: z.boolean().nullable(),
    triggerMet: z.boolean(),
  })).nullish(),
  woodyUnlocked: z.boolean().nullish(),
  /** Quest progress by quest id; quests never started may be absent. */
  quests: z.record(gameId, questProgressSchema).nullish(),
  /** Lifetime statistics by statistic id: a number, or counts by object id (item, enemy, animal…). */
  statistics: z.record(gameId, z.union([z.number().finite(), z.record(gameId, z.number().finite())])).nullish(),
  /** Mastery Guild task progress by skill and task id. */
  masteryGuilds: z.record(gameId, z.record(gameId, z.object({
    goalComplete: z.boolean().nullable(),
    progress: z.number().finite().nullable(),
    triggerMet: z.boolean(),
  }))).nullish(),
  /** Pets by id: true once unlocked. */
  pets: z.record(gameId, z.boolean()).nullish(),
  /** Each skill's toolbelt (gear, tool, potion and utilities) by slot id, for every skill but combat. */
  toolbelts: z.record(gameId, z.record(gameId, equippedItemSchema)).nullish(),
  /** Combat equipment by slot id. */
  equipment: z.record(gameId, equippedItemSchema).nullish(),
  /** Combat setup: the active loadout's gear and choices, and what each other saved loadout holds. */
  combat: z.object({
    activeLoadout: gameId.nullable(),
    loadoutNames: z.record(gameId, safeName),
    current: combatSetupSchema,
    /** The stance last chosen for each weapon type; the active stance is the one for the equipped weapon. */
    weaponStances: z.record(gameId, gameId),
    loadouts: z.record(gameId, combatSetupSchema),
  }).nullish(),
  /** Each Slayer master's current task. */
  slayerTasks: z.record(gameId, z.object({
    enemy: gameId,
    total: z.number().int().positive().max(1_000_000),
    done: z.number().int().nonnegative().max(1_000_000),
  })).nullish(),
  /** Hunting journal: per-animal discovery and journal XP, and unique rare species and collectables found. */
  huntingJournal: z.object({
    animals: z.record(gameId, z.object({ discovered: z.boolean(), xp: z.number().finite().nonnegative() })),
    uniqueRareSpecies: z.number().int().nonnegative().nullable(),
    uniqueCollectables: z.number().int().nonnegative().nullable(),
  }).nullish(),
  unknownComponents: z.array(z.object({
    entity: z.string().min(1).max(256),
    component: z.string().min(1).max(256),
    sizeBytes: integerCount,
  })).max(100_000),
});

export const saveDirectoryPreferenceSchema = z.object({
  directory: z.string().min(1).max(32_768),
  fileName: z.string().max(256),
});

export const saveFileEntrySchema = z.object({
  name: z.string().min(1).max(256),
  sizeBytes: z.number().int().nonnegative().max(16 * 1024 * 1024),
});

export const loadedSaveSchema = z.object({
  fileName: z.string().min(1).max(256),
  save: decodedSaveSchema,
});

export const characterProfileSchema = z.object({
  id: z.uuid(),
  name: safeName,
  mode: safeName,
  importedAt: z.iso.datetime({ offset: true }),
  data: decodedSaveSchema,
});

export type DecodedSkill = z.infer<typeof decodedSkillSchema>;
export type DecodedSave = z.infer<typeof decodedSaveSchema>;
export type BankLayout = z.infer<typeof bankLayoutSchema>;
export type BankTab = z.infer<typeof bankTabSchema>;
export type BankSettings = z.infer<typeof bankSettingsSchema>;
export type SaveDirectoryPreference = z.infer<typeof saveDirectoryPreferenceSchema>;
export type SaveFileEntry = z.infer<typeof saveFileEntrySchema>;
export type LoadedSave = z.infer<typeof loadedSaveSchema>;
export type CharacterProfile = z.infer<typeof characterProfileSchema>;
