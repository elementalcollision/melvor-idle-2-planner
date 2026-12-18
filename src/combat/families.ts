// Families of gear that progress with a level: every bow from the Normal Bow at Ranged 1 to the Griffin Bow, every
// platebody, every wand. Weapons are grouped by their weapon type from the game data; other gear by its slot and the
// kind of item its name ends with ("Platebody", "Cowl", "Ring"), so upgraded variants such as "(u)" join their base.

import type { CombatData, EquipItem } from './data.ts';

export interface FamilyMember {
  item: string;
  name: string;
  /** Where it sits on the family's ladder: the level it needs in the family's skill, or its biggest other need. */
  level: number;
  skill: string;
  /** Every level it needs to wear. */
  needs: { skill: string; level: number }[];
  /** "(u)", "(c)", "II"… when the name carries a variant mark. */
  variant: string | null;
}

export interface ItemFamily {
  key: string;
  /** Plural, for headings: "Bows", "2H crossbows", "Platebodies". */
  label: string;
  /** The slot type it fits. */
  slot: string;
  /** The skill most of its members need. */
  skill: string;
  members: FamilyMember[];
}

export interface FamilyTier {
  level: number;
  members: FamilyMember[];
}

export interface FamilyLadder {
  family: ItemFamily;
  /** Your level in the family's skill. */
  current: number;
  /** The first level above yours that the family has gear for; null when you are past all of it. */
  next: number | null;
  tiers: FamilyTier[];
}

/** Families need at least this many members to be worth a ladder. */
const MIN_MEMBERS = 3;

const WEAPON_LABELS: Record<string, string> = {
  Crossbow2H: '2H crossbows',
  Sword2H: '2H swords',
  ThrowHammer: '2H throw hammers',
  TwinBlades: 'Twin blades',
  Staff: 'Staves',
  Morningstar: 'Morning stars',
};

/** "Mithril Helmet (u)" → ["Mithril Helmet", "(u)"]; "Crown of Rhaelyx II" → [.., "II"]. */
function splitVariant(name: string): [string, string | null] {
  const paren = name.match(/^(.*\S)\s*(\([^)]*\))$/);
  if (paren) return [paren[1], paren[2]];
  const roman = name.match(/^(.*\S)\s+((?:I|II|III|IV|V|VI|VII|VIII|IX|X))$/);
  if (roman) return [roman[1], roman[2]];
  return [name, null];
}

/** The kind of item a name ends with, singular, for grouping: "Boots" → "boot", "Arrows"/"Arrow" → "arrow". */
function nounKey(base: string): string {
  const noun = (base.split(/\s+/).at(-1) ?? base).toLowerCase();
  return noun.endsWith('s') && !noun.endsWith('ss') ? noun.slice(0, -1) : noun;
}

function plural(noun: string): string {
  if (/s$/i.test(noun)) return noun;
  if (/[^aeiou]y$/i.test(noun)) return `${noun.slice(0, -1)}ies`;
  return `${noun}s`;
}

const familyCache = new WeakMap<CombatData, ItemFamily[]>();

/** Every family of gear in the game data, biggest first. */
export function itemFamilies(data: CombatData): ItemFamily[] {
  const cached = familyCache.get(data);
  if (cached) return cached;
  const groups = new Map<string, { slot: string; weapon: string | null; items: EquipItem[] }>();
  for (const equip of data.equipment.values()) {
    const [base] = splitVariant(equip.name);
    const key = equip.weapon ? `Weapon:${equip.weapon.type}` : `${equip.slot}:${nounKey(base)}`;
    const group = groups.get(key) ?? { slot: equip.slot, weapon: equip.weapon?.type ?? null, items: [] };
    group.items.push(equip);
    groups.set(key, group);
  }
  const families: ItemFamily[] = [];
  for (const [key, group] of groups) {
    if (group.items.length < MIN_MEMBERS) continue;
    // The family's skill: the one its members need most often.
    const counts = new Map<string, number>();
    for (const item of group.items) for (const skill of Object.keys(item.requirements.levels)) counts.set(skill, (counts.get(skill) ?? 0) + 1);
    const skill = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!skill) continue;
    const members = group.items.map((item): FamilyMember => {
      const needs = Object.entries(item.requirements.levels).map(([need, level]) => ({ skill: need, level }))
        .sort((a, b) => b.level - a.level);
      const own = needs.find((need) => need.skill === skill);
      const place = own ?? needs[0] ?? { skill, level: 1 };
      return { item: item.id, name: item.name, level: place.level, skill: place.skill, needs, variant: splitVariant(item.name)[1] };
    }).sort((a, b) => a.level - b.level || Number(a.variant !== null) - Number(b.variant !== null) || a.name.localeCompare(b.name));
    const label = group.weapon
      ? WEAPON_LABELS[group.weapon] ?? plural(group.weapon.replace(/([a-z])([A-Z])/g, '$1 $2'))
      : (() => {
        // The most common way its members spell the noun, e.g. "Arrows" over "Arrow".
        const spellings = new Map<string, number>();
        for (const item of group.items) {
          const noun = splitVariant(item.name)[0].split(/\s+/).at(-1) ?? item.name;
          spellings.set(noun, (spellings.get(noun) ?? 0) + 1);
        }
        return plural([...spellings.entries()].sort((a, b) => b[1] - a[1])[0][0]);
      })();
    families.push({ key, label: label.charAt(0).toUpperCase() + label.slice(1), slot: group.slot, skill, members });
  }
  families.sort((a, b) => b.members.length - a.members.length || a.label.localeCompare(b.label));
  familyCache.set(data, families);
  return families;
}

/** The family an item belongs to. */
export function familyOf(families: ItemFamily[], item: string): ItemFamily | undefined {
  return families.find((family) => family.members.some((member) => member.item === item));
}

/** Families whose name matches every word of a search, e.g. "bow" → Bows (not Crossbows), "2h cross" → 2H crossbows. */
export function findFamilies(families: ItemFamily[], query: string): ItemFamily[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return families.filter((family) => {
    const label = family.label.toLowerCase().split(/\s+/);
    return words.every((word) => label.some((part) => part.startsWith(word)));
  });
}

/** A family laid out by level against yours. */
export function familyLadder(family: ItemFamily, levels: Record<string, number>): FamilyLadder {
  const current = levels[family.skill] ?? 1;
  const tiers: FamilyTier[] = [];
  for (const member of family.members) {
    const tier = tiers.at(-1);
    if (tier && tier.level === member.level) tier.members.push(member);
    else tiers.push({ level: member.level, members: [member] });
  }
  // The next step in the family's own skill; gear placed by another skill (Slayer for dragonhide) does not count.
  const next = family.members.find((member) => member.skill === family.skill && member.level > current)?.level ?? null;
  return { family, current, next, tiers };
}
