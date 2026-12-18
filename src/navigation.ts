// The planner's views, grouped the way a player uses them, and the address of
// each one. Addresses are hashes such as `#quests/MQ14` or `#items/RuneSword`,
// so links, bookmarks and the browser's Back button work.

import {
  Activity, Award, BookMarked, BookOpen, Boxes, ChartNoAxesCombined, Cog, Compass, Database, Feather, KeyRound,
  ListChecks, PackageSearch, Swords, UserRound, Vault, Wrench,
} from 'lucide-react';

export const navigationGroups = [
  { label: 'Today', items: [
    { label: 'Dashboard', icon: Activity, view: 'dashboard' },
    { label: 'Next steps', icon: Compass, view: 'advisor' },
  ] },
  { label: 'Progress', items: [
    { label: 'Quests', icon: BookMarked, view: 'quests' },
    { label: 'Mastery Guild', icon: Award, view: 'guild' },
    { label: 'Unlocks', icon: KeyRound, view: 'unlocks' },
    { label: 'Hunting journal', icon: Feather, view: 'hunting' },
  ] },
  { label: 'Plan', items: [
    { label: 'Combat simulator', icon: Swords, view: 'combat' },
    { label: 'Skill setup', icon: Wrench, view: 'skills' },
    { label: 'Skill calculator', icon: ChartNoAxesCombined, view: 'calculator' },
    { label: 'Action comparison', icon: ListChecks, view: 'comparison' },
    { label: 'Resource planner', icon: Boxes, view: 'resources' },
    { label: 'Bank', icon: Vault, view: 'bank' },
    { label: 'Progression plans', icon: BookOpen, view: 'progression' },
  ] },
  { label: 'Look up', items: [
    { label: 'Item sources', icon: PackageSearch, view: 'items' },
    { label: 'Game database', icon: Database, view: 'database' },
  ] },
  { label: 'You', items: [
    { label: 'Character profiles', icon: UserRound, view: 'profiles' },
    { label: 'Settings', icon: Cog, view: 'settings' },
  ] },
] as const;

export type NavigationItem = (typeof navigationGroups)[number]['items'][number];
export const navigation: readonly NavigationItem[] = navigationGroups.flatMap((group): readonly NavigationItem[] => group.items);
export type PlannerView = NavigationItem['view'];

/** A view and, for views that show one thing at a time, which thing: a quest, an item, a skill. */
export interface Route {
  view: PlannerView;
  detail: string | null;
}

export function isPlannerView(value: string): value is PlannerView {
  return navigation.some((item) => item.view === value);
}

export function parseRoute(hash: string): Route | null {
  const [view = '', ...rest] = hash.replace(/^#\/?/, '').split('/');
  if (!isPlannerView(view)) return null;
  const detail = rest.join('/');
  try {
    return { view, detail: detail ? decodeURIComponent(detail) : null };
  } catch {
    return { view, detail: null };
  }
}

export function routeHash({ view, detail }: Route): string {
  return detail ? `#${view}/${encodeURIComponent(detail)}` : `#${view}`;
}

export function viewLabel(view: PlannerView): string {
  return navigation.find((item) => item.view === view)?.label ?? view;
}
