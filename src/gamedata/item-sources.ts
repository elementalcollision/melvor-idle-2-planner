// Where every item comes from and what uses it, read from the game data.
//
// The game data has many shapes (recipe products, drop tables, chest tables,
// shop purchases, quest rewards…). Rather than one parser per type, this walks
// each object and classifies every item reference by the field it sits under:
// products, drops and rewards are sources; ingredients and costs are uses.

import type { GameDataPackage, GameObject } from './game-data.ts';
import { requirementSkill } from './progression.ts';
import { evaluateRequirements, shortId, type CheckStatus, type ProgressContext, type RequirementResult } from './requirements.ts';

export type SourceKind = 'gather' | 'make' | 'combat' | 'dungeon' | 'thieving' | 'chest' | 'shop' | 'quest' | 'upgrade' | 'other';

export interface ItemSource {
  kind: SourceKind;
  /** Object type and id of the action, enemy, chest, shop purchase… */
  type: string;
  id: string;
  name: string;
  skill: string | null;
  /** Amount per success, as text ("1", "10–100"). */
  quantity: string;
  /** Chance per action, kill or opening, when the data gives one. */
  chance: number | null;
  /** What the chance is out of, when it is a share of a drop table rather than a per-action chance. */
  chanceNote?: string;
  /** Short qualifier: "per hit", "rare table", "while surveying"… */
  detail?: string;
  /** Requirements of the action itself; an enemy's combat areas are checked separately. */
  requirements: unknown[];
}

export interface ItemUse {
  type: string;
  id: string;
  name: string;
  skill: string | null;
  quantity: number;
  role: 'ingredient' | 'cost' | 'quest' | 'upgrade' | 'other';
}

/** Skill implied by an object type. ArtisanRecipe and GrainMillRecipe are worked out from requirements. */
const TYPE_SKILLS: Record<string, string> = {
  WoodcuttingRecipe: 'Woodcutting',
  MiningRecipe: 'Mining',
  FishingRecipe: 'Fishing',
  FiremakingRecipe: 'Firemaking',
  FiremakingEvent: 'Firemaking',
  CookingRecipe: 'Cooking',
  FarmingRecipe: 'Farming',
  ThievingRecipe: 'Thieving',
  HerbloreRecipe: 'Herblore',
  HuntingAnimal: 'Hunting',
  HuntingAnimalSpecies: 'Hunting',
  RanchingAnimal: 'Ranching',
  AgilityCourse: 'Agility',
  AgilityCoursePath: 'Agility',
  AstrologyItemEvent: 'Astrology',
  Enemy: 'Combat',
  Dungeon: 'Combat',
};

const SOURCE_KINDS: Record<string, SourceKind> = {
  WoodcuttingRecipe: 'gather',
  MiningRecipe: 'gather',
  FishingRecipe: 'gather',
  FarmingRecipe: 'gather',
  HuntingAnimal: 'gather',
  HuntingAnimalSpecies: 'gather',
  RanchingAnimal: 'gather',
  AgilityCourse: 'gather',
  AgilityCoursePath: 'gather',
  ArtisanRecipe: 'make',
  CookingRecipe: 'make',
  HerbloreRecipe: 'make',
  FiremakingRecipe: 'make',
  GrainMillRecipe: 'make',
  Enemy: 'combat',
  Dungeon: 'dungeon',
  ThievingRecipe: 'thieving',
  Item: 'chest',
  ShopPurchase: 'shop',
  Quest: 'quest',
  ItemUpgrade: 'upgrade',
};

/** Field names whose items an object gives, and a qualifier for some of them. */
const SOURCE_FIELDS: Record<string, string | null> = {
  Product: null,
  Products: null,
  RandomProducts: null,
  RandomProductsPerHit: 'per hit',
  RandomProductsPerCut: 'per tree felled',
  SpecialProducts: 'special catch',
  SurveyingProducts: 'while surveying',
  ExtraProducts: 'from the rare species',
  RandomObstacleProducts: 'per obstacle',
  CompletionRewards: 'on completion',
  TimedCompletionRewards: 'timed completion',
  Rewards: null,
  Reward: null,
  Drops: null,
  Provides: null,
  CommonDropTable: 'common table',
  RareDropTable: 'rare table',
  CompletionDropTable: 'completion table',
  AlwaysDrops: 'always',
  DropTable: null,
  Collectables: 'collectable',
};

/** Field names whose items an object consumes. */
const USE_FIELDS: Record<string, ItemUse['role']> = {
  Ingredients: 'ingredient',
  Costs: 'cost',
  EntryCost: 'cost',
  AutomationCosts: 'cost',
  RuneCosts: 'cost',
  Eats: 'ingredient',
  Treats: 'ingredient',
};

/** Fields never searched for items (requirements, bonuses and goals mention items they neither give nor use). */
const SKIP_FIELDS = new Set([
  'Requirements', 'DisplayRequirements', 'TraplessRequirements', 'UnlockRequirements', 'AccessRequirements',
  'VisualOnlyRequiredRequirements', 'VisualOnlyRecommendedRequirements', 'ConditionGoals', 'ConditionGoal', 'TriggerGoal',
  'Goal', 'Goals', 'Bonuses', 'LocalContext', 'BaitModifierTemplate', 'TraplessBonuses', 'Sprite', 'Stats',
]);

interface Entry {
  Item?: unknown;
  Quantity?: unknown;
  MinQuantity?: unknown;
  MaxQuantity?: unknown;
  Chance?: unknown;
  Weight?: unknown;
}

function nameOf(object: GameObject): string {
  const name = object.DisplayName;
  if (typeof name === 'string') return name;
  if (name && typeof name === 'object' && typeof (name as { Singular?: unknown }).Singular === 'string') return (name as { Singular: string }).Singular;
  return object.Id;
}

function quantityText(entry: Entry): string {
  if (typeof entry.Quantity === 'number') return entry.Quantity.toLocaleString();
  const min = typeof entry.MinQuantity === 'number' ? entry.MinQuantity : 1;
  const max = typeof entry.MaxQuantity === 'number' ? entry.MaxQuantity : min;
  return min === max ? min.toLocaleString() : `${min.toLocaleString()}–${max.toLocaleString()}`;
}

export class ItemIndex {
  private readonly sourceMap = new Map<string, ItemSource[]>();
  private readonly useMap = new Map<string, ItemUse[]>();
  readonly items: GameObject[];
  private readonly itemById: Map<string, GameObject>;
  /** Combat areas each enemy is fought in, for their unlock requirements. */
  readonly enemyAreas = new Map<string, GameObject[]>();

  constructor(data: GameDataPackage) {
    this.items = data.Objects.Item ?? [];
    this.itemById = new Map(this.items.map((item) => [item.Id, item]));
    for (const area of [...(data.Objects.CombatArea ?? []), ...(data.Objects.Dungeon ?? [])]) {
      for (const enemy of Array.isArray(area.Enemies) ? (area.Enemies as unknown[]) : []) {
        if (typeof enemy !== 'string') continue;
        const list = this.enemyAreas.get(shortId(enemy)) ?? [];
        list.push(area);
        this.enemyAreas.set(shortId(enemy), list);
      }
    }
    for (const [type, objects] of Object.entries(data.Objects)) {
      for (const object of objects) this.indexObject(type, object);
    }
  }

  item(id: string): GameObject | undefined {
    return this.itemById.get(shortId(id));
  }

  itemName(id: string): string {
    const item = this.item(id);
    return item ? nameOf(item) : shortId(id);
  }

  sources(id: string): ItemSource[] {
    return this.sourceMap.get(shortId(id)) ?? [];
  }

  uses(id: string): ItemUse[] {
    return this.useMap.get(shortId(id)) ?? [];
  }

  private skillOf(type: string, object: GameObject): string | null {
    return TYPE_SKILLS[type] ?? (['ArtisanRecipe', 'GrainMillRecipe'].includes(type) ? requirementSkill(object.Requirements) : null);
  }

  private requirementsOf(_type: string, object: GameObject): unknown[] {
    return ownRequirements(object);
  }

  private addSource(itemRef: string, source: ItemSource) {
    const id = shortId(itemRef);
    const list = this.sourceMap.get(id) ?? [];
    if (!list.some((entry) => entry.type === source.type && entry.id === source.id && entry.detail === source.detail)) list.push(source);
    this.sourceMap.set(id, list);
  }

  private addUse(itemRef: string, use: ItemUse) {
    const id = shortId(itemRef);
    const list = this.useMap.get(id) ?? [];
    if (!list.some((entry) => entry.type === use.type && entry.id === use.id)) list.push(use);
    this.useMap.set(id, list);
  }

  private indexObject(type: string, object: GameObject) {
    const skill = this.skillOf(type, object);
    // An upgrade has no name of its own: what it uses goes into the item it makes.
    const name = type === 'ItemUpgrade' && typeof object.UpgradedItem === 'string' ? this.itemName(object.UpgradedItem) : nameOf(object);
    const base = { type, id: object.Id, name, skill };
    const kind: SourceKind = SOURCE_KINDS[type] ?? 'other';

    if (type === 'ItemUpgrade' && typeof object.UpgradedItem === 'string') {
      const quantity = typeof object.QuantityPerUpgrade === 'number' ? object.QuantityPerUpgrade : 1;
      // An upgrade has no name of its own (its id is the upgraded item's); name it by what it upgrades.
      const roots = (Array.isArray(object.RootItems) ? object.RootItems : []).filter((root): root is string => typeof root === 'string');
      const from = roots.length > 0 ? roots.map((root) => this.itemName(root)).join(' or ') : name;
      this.addSource(object.UpgradedItem, { ...base, name: from, kind: 'upgrade', quantity: String(quantity), chance: 1, requirements: this.requirementsOf(type, object) });
    }

    const visit = (value: unknown, field: string | null, mode: 'source' | 'use' | null, detail: string | null, tableChance: number) => {
      if (Array.isArray(value)) {
        const entries = value.filter((entry): entry is Entry => Boolean(entry) && typeof entry === 'object');
        const totalWeight = entries.reduce((sum, entry) => sum + (typeof entry.Weight === 'number' ? entry.Weight : 0), 0);
        for (const entry of entries) visitEntry(entry, field, mode, detail, tableChance, totalWeight);
        return;
      }
      if (value && typeof value === 'object') visitEntry(value as Entry, field, mode, detail, tableChance, 0);
    };

    const visitEntry = (entry: Entry, field: string | null, mode: 'source' | 'use' | null, detail: string | null, tableChance: number, totalWeight: number) => {
      if (mode && typeof entry.Item === 'string' && entry.Item.includes(':')) {
        if (mode === 'source') {
          let chance: number | null = null;
          let chanceNote: string | undefined;
          if (typeof entry.Chance === 'number') chance = entry.Chance * tableChance;
          else if (typeof entry.Weight === 'number' && totalWeight > 0) {
            chance = (entry.Weight / totalWeight) * tableChance;
            if (detail === 'common table' || detail === 'rare table') chanceNote = `of ${detail === 'rare table' ? 'rare' : 'common'} drops`;
          } else chance = tableChance;
          this.addSource(entry.Item, {
            ...base, kind, quantity: quantityText(entry), chance, chanceNote, detail: detail ?? undefined, requirements: this.requirementsOf(type, object),
          });
        } else {
          const quantity = typeof entry.Quantity === 'number' ? entry.Quantity : 1;
          const role: ItemUse['role'] = type === 'Quest' ? 'quest' : type === 'ItemUpgrade' ? 'upgrade' : USE_FIELDS[field ?? ''] ?? 'other';
          this.addUse(entry.Item, { ...base, quantity, role });
        }
      }
      // A table with its own chance ("ItemTables": [{ Chance, Table: [...] }]).
      const ownChance = typeof (entry as { Chance?: unknown }).Chance === 'number' && Array.isArray((entry as { Table?: unknown }).Table)
        ? (entry as { Chance: number }).Chance : 1;
      for (const [key, child] of Object.entries(entry)) {
        if (SKIP_FIELDS.has(key) || child === null || typeof child !== 'object') continue;
        if (key in SOURCE_FIELDS) visit(child, key, 'source', SOURCE_FIELDS[key] ?? detail, tableChance);
        else if (key in USE_FIELDS) visit(child, key, 'use', null, 1);
        else if (key === 'Table') visit(child, field, mode, detail, tableChance * ownChance);
        else visit(child, mode ? field : key, mode, detail, tableChance);
      }
    };

    if (type === 'Item') {
      // Only chest contents matter here; other capabilities are bonuses.
      const openable = (object.Capabilities as Record<string, unknown> | undefined)?.['MelvorBase:Openable'];
      if (openable) visit(openable, null, null, null, 1);
      return;
    }
    visitEntry(object as Entry, null, null, null, 1, 0);
  }
}

function ownRequirements(object: GameObject): unknown[] {
  return [object.Requirements, object.UnlockRequirements, object.AccessRequirements]
    .flatMap((list) => (Array.isArray(list) ? list : []));
}

const STATUS_ORDER: Record<CheckStatus, number> = { met: 0, unknown: 1, unmet: 2 };

/**
 * Whether an action, enemy, course… can be done now. An enemy can be fought in any of the areas it appears in
 * (quest areas are often separate), so the most accessible area counts.
 */
export function objectAccess(type: string, object: GameObject, index: ItemIndex, context: ProgressContext): RequirementResult {
  const own = evaluateRequirements(ownRequirements(object), context);
  if (type !== 'Enemy') return own;
  const areas = index.enemyAreas.get(object.Id) ?? [];
  if (areas.length === 0) return own;
  const best = areas
    .map((area) => evaluateRequirements([area.UnlockRequirements, area.Requirements].flatMap((list) => (Array.isArray(list) ? list : [])), context))
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status])[0];
  const status = [own.status, best.status].sort((a, b) => STATUS_ORDER[b] - STATUS_ORDER[a])[0];
  return { groups: [...own.groups, ...best.groups], status };
}

const indexes = new WeakMap<GameDataPackage, ItemIndex>();

export function itemIndex(data: GameDataPackage): ItemIndex {
  let index = indexes.get(data);
  if (!index) {
    index = new ItemIndex(data);
    indexes.set(data, index);
  }
  return index;
}

export interface RankedSource extends ItemSource {
  access: RequirementResult;
}

/** Tells one source of an item from another: the same action can give an item more than one way ("per hit", "rare table"). */
export const sourceKey = (source: Pick<ItemSource, 'type' | 'id' | 'detail'>) => `${source.type}:${source.id}:${source.detail ?? ''}`;

const KIND_ORDER: SourceKind[] = ['gather', 'make', 'shop', 'thieving', 'combat', 'chest', 'dungeon', 'upgrade', 'quest', 'other'];

/** An item's sources with their requirements checked: usable ones first, then by how direct the source is. */
export function rankedSources(index: ItemIndex, item: string, context: ProgressContext): RankedSource[] {
  return index.sources(item)
    .map((source) => {
      const object = source.type === 'Enemy' ? context.object('Enemy', source.id) : undefined;
      return { ...source, access: object ? objectAccess('Enemy', object, index, context) : evaluateRequirements(source.requirements, context) };
    })
    .sort((a, b) => STATUS_ORDER[a.access.status] - STATUS_ORDER[b.access.status]
      || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
      || (b.chance ?? 0) - (a.chance ?? 0));
}

/** How many of an item the character has ever found, if the save says. */
export function timesFound(context: ProgressContext, item: string): number | undefined {
  return context.statistic('MelvorBase:BankItemFound', `MelvorBase:${shortId(item)}`);
}
