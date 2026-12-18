// Finding the best loadout: which gear, stance, spell, prayers, potion, utilities and food make a fight go
// fastest (or give the most XP or gold), from what the player owns, could soon get, or could ever use.
//
// The search changes one choice at a time and keeps any change that helps (coordinate ascent), starting from the
// live loadout and from the strongest weapons of each combat style, until nothing helps any more. Each candidate
// is scored with the quick estimate (estimate.ts); the loadouts worth showing are then simulated.

import type { CombatData, EquipItem, FoodItem, ImbuementDef, PrayerDef, Requirements, SlotDef, SpellDef, ToolItem } from './data.ts';
import { estimate, goalValue, score, type Estimate, type Goal, type Preference } from './estimate.ts';
import { emptySetup, resolveStance, type FightContext, type Setup } from './fighter.ts';
import type { Encounter } from './simulate.ts';

export type DontUseKind = 'potion' | 'utility' | 'consumableUtility' | 'prayers' | 'imbuement' | 'astral';
export const COMBAT_STYLES = ['Melee', 'Ranged', 'Magic'] as const;
export type StyleChoice = 'any' | (typeof COMBAT_STYLES)[number];

export interface Pool {
  kind: 'owned' | 'farm' | 'bis';
  levels: Record<string, number>;
  /** Equipment slots open at these levels. */
  slots: SlotDef[];
  /** Usable gear by the slot type it fits. */
  equipment: Map<string, EquipItem[]>;
  potions: ToolItem[];
  utilities: ToolItem[];
  utilitySlots: number;
  foods: FoodItem[];
  prayers: PrayerDef[];
  prayerSlots: number;
  spells: SpellDef[];
  imbuements: ImbuementDef[];
  /** How many of an item can be equipped at once (rings in both ring slots need two). */
  quantity: (item: string) => number;
  ids: Set<string>;
}

export interface PoolInput {
  kind: Pool['kind'];
  data: CombatData;
  levels: Record<string, number>;
  /** How many the player has or could have; 0 leaves the item out. */
  available: (item: string) => number;
  /** Requirements other than levels (quests, kill counts…). */
  meetsOther: (id: string, requirements: Requirements) => boolean;
  dontUse: Set<string>;
  dontUseKinds: Set<DontUseKind>;
  /** Stacks that would run out within the hour (ammo, potions, food…), left out unless low stock is allowed. */
  lowStock: (item: string) => boolean;
}

export const levelsMet = (requirements: Requirements, levels: Record<string, number>) =>
  Object.entries(requirements.levels).every(([skill, level]) => (levels[skill] ?? 1) >= level);

/** Stats where a lower number is better. */
const LOWER_IS_BETTER = /Interval/;

/** Whether a carries nothing but stats, so a stronger plain item in the same slot can replace it. */
export function isPlain(item: EquipItem): boolean {
  return item.block.bonuses.length === 0 && item.block.effects.length === 0 && item.attacks.length === 0 && item.consumes.length === 0;
}

/** Whether a plain item is at least as good as another on every stat and fills no slot the other leaves free. */
export function dominates(better: EquipItem, worse: EquipItem): boolean {
  if (!isPlain(better) || better.occupies.some((slot) => !worse.occupies.includes(slot))) return false;
  if (better.ammoType !== worse.ammoType) return false;
  if (better.power < worse.power || better.protection < worse.protection) return false;
  for (const stat of new Set([...Object.keys(better.stats), ...Object.keys(worse.stats)])) {
    const a = better.stats[stat] ?? 0;
    const b = worse.stats[stat] ?? 0;
    if (LOWER_IS_BETTER.test(stat) ? a > b : a < b) return false;
  }
  return true;
}

/** Drops plain items that another item in the slot beats on every stat (weapons are all kept). */
function prune(items: EquipItem[], data: CombatData): EquipItem[] {
  return items.filter((item, index) => {
    if (item.weapon || !isPlain(item) || data.setsByItem.has(item.id)) return true;
    return !items.some((other, otherIndex) => otherIndex !== index && dominates(other, item)
      && (!dominates(item, other) || otherIndex < index));
  });
}

export function buildPool(input: PoolInput): Pool {
  const { data, levels, available, meetsOther, dontUse, dontUseKinds, lowStock } = input;
  // Cheap checks first: working out whether an item could be farmed is the slow part.
  const usable = (id: string, requirements: Requirements) => !dontUse.has(id) && levelsMet(requirements, levels)
    && meetsOther(id, requirements) && available(id) > 0;
  const byType = new Map<string, EquipItem[]>();
  for (const item of data.equipment.values()) {
    if (!usable(item.id, item.requirements)) continue;
    if ((item.ammoType || item.consumes.length > 0) && lowStock(item.id)) continue;
    const list = byType.get(item.slot) ?? [];
    list.push(item);
    byType.set(item.slot, list);
  }
  const equipment = new Map([...byType].map(([type, items]) => [type, prune(items, data)]));
  const tools = [...data.tools.values()].filter((tool) => usable(tool.id, tool.requirements) && !(tool.consumes.length > 0 && lowStock(tool.id)));
  const potions = dontUseKinds.has('potion') ? [] : tools.filter((tool) => tool.slotType === 'CombatPotion');
  const utilities = dontUseKinds.has('utility') ? [] : tools.filter((tool) => tool.slotType === 'CombatUtility'
    && !(dontUseKinds.has('consumableUtility') && tool.consumes.length > 0));
  const foods = [...data.foods.values()].filter((food) => !dontUse.has(food.id) && available(food.id) > 0 && !lowStock(food.id))
    .sort((a, b) => b.healing - a.healing);
  const prayers = dontUseKinds.has('prayers') ? [] : [...data.prayers.values()]
    .filter((prayer) => prayer.slotType === 'CombatPrayer' && !dontUse.has(prayer.id) && levelsMet(prayer.requirements, levels) && meetsOther(prayer.id, prayer.requirements));
  const runesOk = (runes: { item: string }[]) => runes.every(({ item }) => available(item) > 0 && !lowStock(item));
  const spells = [...data.spells.values()].filter((spell) => !dontUse.has(spell.id) && !(dontUseKinds.has('astral') && spell.book === 'AstralSpells')
    && levelsMet(spell.requirements, levels) && meetsOther(spell.id, spell.requirements) && runesOk(spell.runes));
  const imbuements = dontUseKinds.has('imbuement') ? [] : [...data.imbuements.values()].filter((imbuement) => !dontUse.has(imbuement.id)
    && levelsMet(imbuement.requirements, levels) && meetsOther(imbuement.id, imbuement.requirements) && runesOk(imbuement.runes));
  const ids = new Set<string>([
    ...[...equipment.values()].flat().map((item) => item.id), ...potions.map((tool) => tool.id), ...utilities.map((tool) => tool.id),
    ...foods.map((food) => food.id), ...prayers.map((prayer) => prayer.id), ...spells.map((spell) => spell.id), ...imbuements.map((imbuement) => imbuement.id),
  ]);
  return {
    kind: input.kind,
    levels,
    slots: data.slots.filter((slot) => levelsMet(slot.requirements, levels)),
    equipment,
    potions,
    utilities,
    utilitySlots: data.toolSlots.filter((slot) => slot.fits === 'CombatUtility' && levelsMet(slot.requirements, levels)).length,
    foods,
    prayers,
    prayerSlots: data.prayerSlots.filter((slot) => slot.fits === 'CombatPrayer' && levelsMet(slot.requirements, levels)).length,
    spells,
    imbuements,
    quantity: available,
    ids,
  };
}

export interface Candidate {
  setup: Setup;
  estimate: Estimate;
  score: number;
  value: number;
  style: string;
}

export function setupKey(setup: Setup): string {
  return [
    Object.entries(setup.equipment).sort(([a], [b]) => a.localeCompare(b)).map(([slot, item]) => `${slot}=${item}`).join(','),
    setup.stance, setup.spell, setup.imbuement, [...setup.prayers].sort().join('+'), setup.potion, [...setup.utilities].sort().join('+'), setup.food,
  ].join('|');
}

export const cloneSetup = (setup: Setup): Setup => ({
  ...setup, equipment: { ...setup.equipment }, prayers: [...setup.prayers], utilities: [...setup.utilities],
});

export function styleOf(data: CombatData, setup: Setup): string {
  return resolveStance(data, setup).stance.style;
}

export function weaponStyle(data: CombatData, weapon: EquipItem | undefined): string {
  const stances = data.weaponTypes.get(weapon?.weapon?.type ?? 'Melee') ?? [];
  return data.stances.get(stances[0] ?? '')?.style ?? 'Melee';
}

/** Every item, prayer and spell a setup uses. */
export function setupItems(setup: Setup): string[] {
  return [...Object.values(setup.equipment), setup.potion, ...setup.utilities, setup.food, ...setup.prayers, setup.spell, setup.imbuement]
    .filter((id): id is string => Boolean(id));
}

const better = (a: Candidate, b: Candidate) => a.score > b.score + Math.abs(b.score) * 1e-9 + 1e-12;

/** A named change to try: one coordinate of the search and the setups it leads to. */
interface Coordinate {
  id: string;
  label: string;
  options: (setup: Setup) => { setup: Setup; choice: string | null }[];
}

export class Searcher {
  private readonly cache = new Map<string, Candidate>();
  evaluations = 0;
  readonly context: FightContext;

  constructor(
    context: FightContext,
    readonly encounter: Encounter,
    readonly goal: Goal,
    readonly prefer: Preference,
    readonly pool: Pool,
    readonly mustUse: string[],
    private readonly deadline: number,
  ) {
    this.context = { ...context, levels: pool.levels };
  }

  get data() { return this.context.data; }
  get outOfTime() { return performance.now() > this.deadline; }

  evaluate(setup: Setup): Candidate {
    const key = setupKey(setup);
    let found = this.cache.get(key);
    if (!found) {
      const result = estimate(this.context, setup, this.encounter);
      this.evaluations++;
      found = { setup, estimate: result, score: score(result, this.goal, this.prefer), value: goalValue(result, this.goal), style: styleOf(this.data, setup) };
      this.cache.set(key, found);
    }
    return found;
  }

  /** Every loadout tried so far, best first. */
  tried(): Candidate[] {
    return [...this.cache.values()].sort((a, b) => b.score - a.score);
  }

  private allowed(setup: Setup): boolean {
    if (this.mustUse.length === 0) return true;
    const items = new Set(setupItems(setup));
    return this.mustUse.every((item) => items.has(item));
  }

  /** Keeps only what the pool allows, so a seed such as the live loadout can start a search of this pool. */
  sanitize(setup: Setup): Setup {
    const next = cloneSetup(setup);
    for (const [slot, item] of Object.entries(next.equipment)) {
      if (!this.pool.ids.has(item) && !this.mustUse.includes(item)) delete next.equipment[slot];
    }
    if (next.potion && !this.pool.ids.has(next.potion)) next.potion = null;
    next.utilities = next.utilities.filter((tool) => this.pool.ids.has(tool)).slice(0, this.pool.utilitySlots);
    next.prayers = next.prayers.filter((prayer) => this.pool.ids.has(prayer)).slice(0, this.pool.prayerSlots);
    if (next.spell && !this.pool.ids.has(next.spell)) next.spell = null;
    if (next.imbuement && !this.pool.ids.has(next.imbuement)) next.imbuement = null;
    if (!next.food || !this.pool.ids.has(next.food)) next.food = this.pool.foods[0]?.id ?? null;
    return this.fixUp(next);
  }

  /** Makes a setup consistent after its weapon changes: the slots a two-hander fills, ammo, a spell, a stance. */
  private fixUp(setup: Setup): Setup {
    const data = this.data;
    const weapon = setup.equipment.Weapon ? data.equipment.get(setup.equipment.Weapon) : undefined;
    for (const slot of weapon?.occupies ?? []) delete setup.equipment[slot];
    const required = ammoNeeded(weapon);
    const ammo = setup.equipment.Ammo ? data.equipment.get(setup.equipment.Ammo) : undefined;
    if (required && ammo?.ammoType !== required) {
      const options = (this.pool.equipment.get('Ammo') ?? []).filter((item) => item.ammoType === required);
      const strongest = options.sort((a, b) => totalStats(b) - totalStats(a))[0];
      if (strongest) setup.equipment.Ammo = strongest.id;
      else delete setup.equipment.Ammo;
    } else if (!required && ammo?.ammoType) {
      // Arrows and bolts only count with a weapon that fires them.
      delete setup.equipment.Ammo;
    }
    const style = data.styles.get(weaponStyle(data, weapon));
    if (style?.usesSpells) {
      if (!setup.spell || !this.pool.ids.has(setup.spell)) {
        setup.spell = [...this.pool.spells].sort((a, b) => (b.stats.SpellMaxHit ?? 0) - (a.stats.SpellMaxHit ?? 0))[0]?.id ?? null;
      }
    } else {
      setup.spell = null;
      setup.imbuement = null;
    }
    const { stance } = resolveStance(data, setup);
    setup.stance = stance.id;
    return setup;
  }

  /** A weapon in place, in each of its stances. */
  private withWeapon(setup: Setup, weapon: EquipItem | null): Setup[] {
    const next = cloneSetup(setup);
    if (weapon) next.equipment.Weapon = weapon.id;
    else delete next.equipment.Weapon;
    this.fixUp(next);
    const stances = this.data.weaponTypes.get(weapon?.weapon?.type ?? 'Melee') ?? [next.stance ?? 'Stab'];
    return stances.map((stance) => ({ ...cloneSetup(next), stance }));
  }

  weapons(style: string): EquipItem[] {
    return (this.pool.equipment.get('Weapon') ?? []).filter((weapon) => weaponStyle(this.data, weapon) === style);
  }

  /** What occupies each slot because a bigger item in another slot takes it. */
  private blocked(setup: Setup): Set<string> {
    const slots = new Set<string>();
    for (const [slot, item] of Object.entries(setup.equipment)) {
      for (const other of this.data.equipment.get(item)?.occupies ?? []) if (other !== slot) slots.add(other);
    }
    return slots;
  }

  coordinates(style: string, weaponShortlist: EquipItem[]): Coordinate[] {
    const data = this.data;
    const pool = this.pool;
    const list: Coordinate[] = [];
    list.push({
      id: 'Weapon', label: 'Weapon',
      options: (setup) => weaponShortlist.flatMap((weapon) => this.withWeapon(setup, weapon).map((next) => ({ setup: next, choice: weapon.id }))),
    });
    list.push({
      id: 'stance', label: 'Stance',
      options: (setup) => {
        const { options } = resolveStance(data, setup);
        return options.map((stance) => ({ setup: { ...cloneSetup(setup), stance }, choice: stance }));
      },
    });
    for (const slot of pool.slots) {
      if (slot.id === 'Weapon') continue;
      list.push({
        id: slot.id, label: slotLabel(slot.id),
        options: (setup) => {
          if (this.blocked(setup).has(slot.id)) return [];
          const weapon = setup.equipment.Weapon ? data.equipment.get(setup.equipment.Weapon) : undefined;
          const required = slot.id === 'Ammo' ? ammoNeeded(weapon) : null;
          const items = (pool.equipment.get(slot.fits) ?? []).filter((item) => slot.id !== 'Ammo' || (required ? item.ammoType === required : !item.ammoType));
          const options: { setup: Setup; choice: string | null }[] = [];
          if (!required) {
            const without = cloneSetup(setup);
            delete without.equipment[slot.id];
            options.push({ setup: without, choice: null });
          }
          for (const item of items) {
            const copies = Object.entries(setup.equipment).filter(([other, id]) => other !== slot.id && id === item.id).length;
            if (copies + 1 > pool.quantity(item.id)) continue;
            const next = cloneSetup(setup);
            next.equipment[slot.id] = item.id;
            for (const other of item.occupies) if (other !== slot.id) delete next.equipment[other];
            options.push({ setup: next, choice: item.id });
          }
          return options;
        },
      });
    }
    if (data.styles.get(style)?.usesSpells) {
      list.push({
        id: 'spell', label: 'Spell',
        options: (setup) => pool.spells.map((spell) => ({ setup: { ...cloneSetup(setup), spell: spell.id }, choice: spell.id })),
      });
      list.push({
        id: 'imbuement', label: 'Imbuement',
        options: (setup) => [null, ...pool.imbuements.map((imbuement) => imbuement.id)].map((imbuement) => ({ setup: { ...cloneSetup(setup), imbuement }, choice: imbuement })),
      });
    }
    for (let index = 0; index < pool.prayerSlots; index++) {
      list.push({
        id: `prayer${index + 1}`, label: pool.prayerSlots > 1 ? `Prayer ${index + 1}` : 'Prayer',
        options: (setup) => {
          const others = setup.prayers.filter((_, position) => position !== index);
          return [null, ...pool.prayers.map((prayer) => prayer.id).filter((id) => !others.includes(id))].map((prayer) => ({
            setup: { ...cloneSetup(setup), prayers: prayer ? [...others.slice(0, index), prayer, ...others.slice(index)] : others },
            choice: prayer,
          }));
        },
      });
    }
    list.push({
      id: 'potion', label: 'Potion',
      options: (setup) => [null, ...pool.potions.map((tool) => tool.id)].map((potion) => ({ setup: { ...cloneSetup(setup), potion }, choice: potion })),
    });
    for (let index = 0; index < pool.utilitySlots; index++) {
      list.push({
        id: `utility${index + 1}`, label: pool.utilitySlots > 1 ? `Utility ${index + 1}` : 'Utility',
        options: (setup) => {
          const others = setup.utilities.filter((_, position) => position !== index);
          return [null, ...pool.utilities.map((tool) => tool.id).filter((id) => !others.includes(id))].map((tool) => ({
            setup: { ...cloneSetup(setup), utilities: tool ? [...others.slice(0, index), tool, ...others.slice(index)] : others },
            choice: tool,
          }));
        },
      });
    }
    list.push({
      id: 'food', label: 'Food',
      options: (setup) => (pool.foods.length ? pool.foods.map((food) => food.id) : [null]).map((food) => ({ setup: { ...cloneSetup(setup), food }, choice: food })),
    });
    return list;
  }

  /** Changes one choice at a time, keeping whatever helps, until nothing does. */
  optimize(start: Setup, style: string, shortlist: EquipItem[]): Candidate {
    let current = this.evaluate(start);
    const coordinates = this.coordinates(style, shortlist);
    for (let pass = 0; pass < 5 && !this.outOfTime; pass++) {
      let improved = false;
      for (const coordinate of coordinates) {
        for (const { setup } of coordinate.options(current.setup)) {
          if (!this.allowed(setup)) continue;
          const result = this.evaluate(setup);
          if (better(result, current)) { current = result; improved = true; }
        }
        if (this.outOfTime) break;
      }
      if (!improved) break;
    }
    return current;
  }

  /** The best loadout for one combat style, from the seeds and the strongest weapons. */
  searchStyle(style: string, seeds: Setup[]): Candidate | null {
    const base = seeds[0] ? this.sanitize(seeds[0]) : this.sanitize({ ...emptySetup(), food: this.pool.foods[0]?.id ?? null });
    const ranked = this.weapons(style)
      .map((weapon) => ({ weapon, best: this.withWeapon(base, weapon).map((setup) => this.evaluate(setup)).sort((a, b) => b.score - a.score)[0] }))
      .filter((entry): entry is { weapon: EquipItem; best: Candidate } => entry.best !== undefined)
      .sort((a, b) => b.best.score - a.best.score);
    const shortlist = ranked.slice(0, 12).map((entry) => entry.weapon);
    const starts = [
      ...seeds.map((seed) => this.sanitize(seed)).filter((seed) => styleOf(this.data, seed) === style),
      ...ranked.slice(0, 2).map((entry) => entry.best.setup),
    ];
    if (starts.length === 0 && style === 'Melee') starts.push(base);
    let best: Candidate | null = null;
    for (const start of starts) {
      if (!this.allowed(start) && this.mustUse.length > 0) continue;
      const result = this.optimize(start, style, shortlist);
      if (!best || better(result, best)) best = result;
      if (this.outOfTime) break;
    }
    return best;
  }

  /** Searches each style asked for; returns the best overall and the best of each style. */
  run(styles: readonly string[], seeds: Setup[]): { best: Candidate | null; perStyle: Record<string, Candidate> } {
    const perStyle: Record<string, Candidate> = {};
    for (const style of styles) {
      const result = this.searchStyle(style, seeds);
      if (result) perStyle[style] = result;
    }
    const best = Object.values(perStyle).sort((a, b) => b.score - a.score)[0] ?? null;
    return { best, perStyle };
  }

  /** Other strong loadouts tried along the way, one per weapon. */
  alternatives(exclude: Setup | null, count = 5): Candidate[] {
    const seen = new Set<string>([exclude?.equipment.Weapon ?? '\u0000']);
    const result: Candidate[] = [];
    for (const candidate of this.tried()) {
      if (!candidate.estimate.safe || candidate.estimate.problems.length > 0) continue;
      const weapon = candidate.setup.equipment.Weapon ?? 'none';
      if (seen.has(weapon)) continue;
      seen.add(weapon);
      result.push(candidate);
      if (result.length >= count) break;
    }
    return result;
  }

  /** For each slot, the best few alternatives to what a setup has there. */
  choicesPerSlot(setup: Setup, perSlot = 5): { id: string; label: string; current: string | null; options: { choice: string | null; value: number; safe: boolean }[] }[] {
    const style = styleOf(this.data, setup);
    const base = this.evaluate(setup);
    const shortlist = this.weapons(style).slice(0, 40);
    return this.coordinates(style, shortlist).map((coordinate) => {
      const current = currentChoice(coordinate.id, setup);
      const options = new Map<string, { choice: string | null; value: number; safe: boolean }>();
      for (const { setup: next, choice } of coordinate.options(setup)) {
        const result = this.evaluate(next);
        const key = choice ?? '';
        const existing = options.get(key);
        if (!existing || result.value > existing.value) options.set(key, { choice, value: result.value, safe: result.estimate.safe && result.estimate.problems.length === 0 });
      }
      options.set(current ?? '', { choice: current, value: base.value, safe: base.estimate.safe });
      return {
        id: coordinate.id,
        label: coordinate.label,
        current,
        options: [...options.values()].sort((a, b) => Number(b.safe) - Number(a.safe) || b.value - a.value).slice(0, perSlot + 1),
      };
    }).filter((entry) => entry.options.length > 1);
  }

  /** The setup with one choice changed, as "Other choices per slot" offers it ("Try a swap"). */
  apply(setup: Setup, id: string, choice: string | null): Setup | null {
    const style = styleOf(this.data, setup);
    const coordinate = this.coordinates(style, this.weapons(style).slice(0, 40)).find((entry) => entry.id === id);
    // A weapon comes once per stance: take the one "Other choices" showed, the best.
    let best: { setup: Setup; value: number } | null = null;
    for (const entry of coordinate?.options(setup) ?? []) {
      if (entry.choice !== choice) continue;
      const value = this.evaluate(entry.setup).value;
      if (!best || value > best.value) best = { setup: entry.setup, value };
    }
    return best ? cloneSetup(best.setup) : null;
  }

  /** What each piece of a setup adds: the goal rate with and without it. */
  pieceByPiece(setup: Setup): { id: string; label: string; choice: string; without: number; value: number; needed: boolean }[] {
    const base = this.evaluate(setup);
    const pieces: { id: string; label: string; choice: string; next: Setup }[] = [];
    for (const [slot, item] of Object.entries(setup.equipment)) {
      const next = cloneSetup(setup);
      delete next.equipment[slot];
      pieces.push({ id: slot, label: slotLabel(slot), choice: item, next: slot === 'Weapon' ? this.fixUp(next) : next });
    }
    if (setup.potion) pieces.push({ id: 'potion', label: 'Potion', choice: setup.potion, next: { ...cloneSetup(setup), potion: null } });
    setup.utilities.forEach((tool, index) => pieces.push({ id: `utility${index + 1}`, label: 'Utility', choice: tool, next: { ...cloneSetup(setup), utilities: setup.utilities.filter((_, i) => i !== index) } }));
    setup.prayers.forEach((prayer, index) => pieces.push({ id: `prayer${index + 1}`, label: 'Prayer', choice: prayer, next: { ...cloneSetup(setup), prayers: setup.prayers.filter((_, i) => i !== index) } }));
    if (setup.imbuement) pieces.push({ id: 'imbuement', label: 'Imbuement', choice: setup.imbuement, next: { ...cloneSetup(setup), imbuement: null } });
    if (setup.food) pieces.push({ id: 'food', label: 'Food', choice: setup.food, next: { ...cloneSetup(setup), food: null } });
    return pieces.map(({ id, label, choice, next }) => {
      const result = this.evaluate(next);
      const needed = result.estimate.problems.length > 0 || (!result.estimate.safe && base.estimate.safe);
      return { id, label, choice, without: needed ? 0 : result.value, value: base.value, needed };
    }).sort((a, b) => Number(b.needed) - Number(a.needed) || (b.value - b.without) - (a.value - a.without));
  }

  /** The best single change that puts an item into a setup (any slot it fits, for a weapon any stance). */
  bestWith(setup: Setup, itemId: string): Candidate | null {
    const data = this.data;
    const options: Setup[] = [];
    const equip = data.equipment.get(itemId);
    if (equip) {
      if (equip.slot === 'Weapon') options.push(...this.withWeapon(setup, equip));
      else {
        for (const slot of this.pool.slots.filter((entry) => entry.fits === equip.slot)) {
          if (this.blocked(setup).has(slot.id)) continue;
          const next = cloneSetup(setup);
          next.equipment[slot.id] = equip.id;
          for (const other of equip.occupies) if (other !== slot.id) delete next.equipment[other];
          options.push(next);
        }
      }
    }
    const tool = data.tools.get(itemId);
    if (tool?.slotType === 'CombatPotion') options.push({ ...cloneSetup(setup), potion: tool.id });
    if (tool?.slotType === 'CombatUtility') {
      for (let index = 0; index < Math.max(1, this.pool.utilitySlots); index++) {
        const utilities = [...setup.utilities];
        utilities[Math.min(index, utilities.length)] = tool.id;
        options.push({ ...cloneSetup(setup), utilities: utilities.slice(0, Math.max(1, this.pool.utilitySlots)) });
      }
    }
    if (data.foods.has(itemId)) options.push({ ...cloneSetup(setup), food: itemId });
    let best: Candidate | null = null;
    for (const option of options) {
      if (!this.allowed(option)) continue;
      const result = this.evaluate(option);
      if (!best || better(result, best)) best = result;
    }
    return best;
  }
}

/** The ammo type a weapon fires from the ammo slot; null for melee, magic and weapons that are their own ammo. */
export function ammoNeeded(weapon: EquipItem | undefined): string | null {
  const required = weapon?.weapon?.requiredAmmo ?? null;
  return required && weapon?.ammoType !== required ? required : null;
}

export function totalStats(item: EquipItem): number {
  return Object.entries(item.stats).reduce((sum, [stat, value]) => sum + (LOWER_IS_BETTER.test(stat) ? -value : value), 0) + item.power;
}

function currentChoice(coordinate: string, setup: Setup): string | null {
  if (coordinate === 'stance') return setup.stance;
  if (coordinate === 'spell') return setup.spell;
  if (coordinate === 'imbuement') return setup.imbuement;
  if (coordinate === 'potion') return setup.potion;
  if (coordinate === 'food') return setup.food;
  const prayer = /^prayer(\d+)$/.exec(coordinate);
  if (prayer) return setup.prayers[Number(prayer[1]) - 1] ?? null;
  const utility = /^utility(\d+)$/.exec(coordinate);
  if (utility) return setup.utilities[Number(utility[1]) - 1] ?? null;
  return setup.equipment[coordinate] ?? null;
}

export function slotLabel(slot: string): string {
  if (slot === 'RingSlot1') return 'Ring';
  if (slot === 'RingSlot2') return 'Second ring';
  if (slot === 'Offhand') return 'Off-hand';
  return slot.replace(/([a-z])([A-Z0-9])/g, '$1 $2');
}
