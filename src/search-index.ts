// What the top-bar search can find: the planner's pages, skills, Mastery
// Guilds, quests and every item in the imported game data. Loaded on first use.

import { skillCatalog } from './data/skills';
import { hasSkillCalculator } from './data/skill-calculators';
import type { GameDataPackage } from './gamedata/game-data';
import { itemIndex } from './gamedata/item-sources';
import { guildEntities } from './gamedata/mastery-guild';
import { releasedQuests } from './gamedata/quests';
import { shortId } from './gamedata/requirements';
import { navigation, type Route } from './navigation';

export type SearchKind = 'Page' | 'Skill' | 'Guild' | 'Quest' | 'Item';

export interface SearchEntry {
  key: string;
  kind: SearchKind;
  label: string;
  /** A few words on what opening it shows. */
  hint: string;
  route: Route;
  /** Lower-case text the query is matched against. */
  text: string;
}

function displayName(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof (value as { Singular?: unknown }).Singular === 'string') return (value as { Singular: string }).Singular;
  return fallback;
}

function entry(kind: SearchKind, key: string, label: string, hint: string, route: Route, extra = ''): SearchEntry {
  return { key: `${kind}:${key}`, kind, label, hint, route, text: `${label} ${extra}`.toLowerCase() };
}

export function buildSearchIndex(data: GameDataPackage | null): SearchEntry[] {
  const entries: SearchEntry[] = navigation.map((page) => entry('Page', page.view, page.label, 'Page', { view: page.view, detail: null }));
  for (const skill of skillCatalog) {
    if (hasSkillCalculator(skill)) entries.push(entry('Skill', skill, skill, 'Skill calculator', { view: 'calculator', detail: skill }));
  }
  if (!data) return entries;

  for (const entity of guildEntities(data)) {
    const skill = shortId(entity);
    entries.push(entry('Guild', skill, `${skill} guild`, 'Mastery Guild ranks and tasks', { view: 'guild', detail: skill }, 'mastery'));
  }
  for (const quest of releasedQuests(data)) {
    entries.push(entry('Quest', quest.Id, displayName(quest.DisplayName, quest.Id), 'Quest steps and rewards', { view: 'quests', detail: quest.Id }));
  }
  const index = itemIndex(data);
  for (const item of index.items) {
    entries.push(entry('Item', item.Id, index.itemName(item.Id), 'Where to get it and what uses it', { view: 'items', detail: item.Id }, item.Id));
  }
  return entries;
}

const KIND_ORDER: SearchKind[] = ['Page', 'Skill', 'Quest', 'Guild', 'Item'];

/**
 * Entries whose text holds every word of the query. Names that start with the query come first, then
 * names where a word starts with it, then shorter names; pages and skills before quests, guilds and items.
 */
export function searchEntries(entries: readonly SearchEntry[], query: string, limit = 12): SearchEntry[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const phrase = words.join(' ');
  const scored: { entry: SearchEntry; score: number }[] = [];
  for (const candidate of entries) {
    if (!words.every((word) => candidate.text.includes(word))) continue;
    const label = candidate.label.toLowerCase();
    const score = (label === phrase ? 0 : label.startsWith(phrase) ? 1 : label.split(/[\s'’-]+/).some((part) => part.startsWith(words[0])) ? 2 : 3) * 1000
      + KIND_ORDER.indexOf(candidate.kind) * 100 + Math.min(label.length, 99);
    scored.push({ entry: candidate, score });
  }
  return scored.sort((a, b) => a.score - b.score || a.entry.label.localeCompare(b.entry.label)).slice(0, limit).map(({ entry: found }) => found);
}
