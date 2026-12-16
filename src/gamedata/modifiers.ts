// Turns the game's bonus records into the text the game itself shows, using
// its own description templates ("{Value:+0.##%;-#.##%} {LocalContext.Component.Entity.DisplayName} interval").

import type { GameDataPackage } from './game-data.ts';
import { shortId, type ProgressContext } from './requirements.ts';

interface StatRef {
  StatsType?: string;
  Name?: string;
}

interface Bonus {
  Stat?: StatRef | string;
  StatGroup?: string;
  Value?: number;
  LocalContext?: Record<string, unknown> | null;
  FromContext?: Record<string, unknown> | null;
}

interface ComponentDescription {
  Key?: { Stat?: StatRef; LocalContextObjectCombination?: string[]; FromContextType?: string };
  TemplateString?: string;
}

interface GlobalDescription {
  StatGroup?: string;
  TemplateString?: string;
}

function formatNumber(value: number, decimals = 2): string {
  return Number(value.toFixed(decimals)).toLocaleString();
}

/** Applies one .NET-style format such as `+0.##%;-#.##%`, `+0;-#`, `intervaltime:` or `cond:<0?|>=0?+`. */
function formatValue(value: number, format: string | undefined): string {
  if (!format) return formatNumber(value);
  if (format.startsWith('cond:')) {
    for (const branch of format.slice(5).split('|')) {
      const match = branch.match(/^(<=|>=|<|>|==)(-?[\d.]+)\?(.*)$/);
      if (!match) continue;
      const [, op, limit, output] = match;
      const n = Number(limit);
      const ok = op === '<' ? value < n : op === '<=' ? value <= n : op === '>' ? value > n : op === '>=' ? value >= n : value === n;
      if (ok) return output;
    }
    return '';
  }
  if (format.startsWith('intervaltime')) return `${formatNumber(value / 1000)}s`;
  const [positive, negative] = format.split(';');
  const pattern = value < 0 && negative ? negative : positive;
  const percent = pattern.includes('%');
  const shown = Math.abs(percent ? value * 100 : value);
  const decimals = (pattern.split('.')[1] ?? '').replace(/[^#0]/g, '').length;
  const sign = value < 0 ? (negative ? '-' : '-') : pattern.startsWith('+') ? '+' : '';
  return `${sign}${formatNumber(shown, decimals)}${percent ? '%' : ''}`;
}

function pathValue(root: Record<string, unknown> | null | undefined, path: string[]): unknown {
  let value: unknown = root;
  for (const key of path) {
    if (!value || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function fillTemplate(template: string, bonus: Bonus, context: ProgressContext): string {
  const value = typeof bonus.Value === 'number' ? bonus.Value : 0;
  return template
    .replace(/\{Value(?::([^}]*))?\}/g, (_, format: string | undefined) => formatValue(value, format))
    .replace(/\{(LocalContext|FromContext)\.([\w.]+?)\.DisplayName\}/g, (_, root: string, path: string) => {
      const ref = pathValue(root === 'LocalContext' ? bonus.LocalContext : bonus.FromContext, path.split('.'));
      return typeof ref === 'string' ? context.anyName(ref) : '';
    })
    .replace(/\{[^}]*\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function words(name: string): string {
  return name.replace(/([a-z])([A-Z])/g, '$1 $2');
}

const descriptionIndexes = new WeakMap<GameDataPackage, Map<string, ComponentDescription[]>>();

function componentDescriptions(data: GameDataPackage): Map<string, ComponentDescription[]> {
  let index = descriptionIndexes.get(data);
  if (!index) {
    index = new Map();
    for (const description of (data.ComponentModifierDescriptions ?? []) as ComponentDescription[]) {
      const stat = description.Key?.Stat;
      if (!stat?.StatsType || !stat.Name) continue;
      const key = `${stat.StatsType}/${stat.Name}`;
      index.set(key, [...(index.get(key) ?? []), description]);
    }
    descriptionIndexes.set(data, index);
  }
  return index;
}

/** One bonus as text, using the game's template when it has one. */
export function describeBonus(bonus: Bonus, context: ProgressContext, scope: 'component' | 'global' = 'component'): string {
  const value = typeof bonus.Value === 'number' ? bonus.Value : 0;
  if (scope === 'global') {
    const group = shortId(typeof bonus.Stat === 'string' ? bonus.Stat : bonus.StatGroup ?? '');
    const description = ((context.data.GlobalModifierDescriptions ?? []) as GlobalDescription[]).find((entry) => entry.StatGroup === group);
    if (description?.TemplateString) return fillTemplate(description.TemplateString, bonus, context);
    return `${words(group)} ${formatValue(value, '+0.##;-0.##')}`;
  }
  const stat = typeof bonus.Stat === 'object' ? bonus.Stat : undefined;
  const candidates = stat?.StatsType && stat.Name ? componentDescriptions(context.data).get(`${stat.StatsType}/${stat.Name}`) ?? [] : [];
  // Prefer the template whose context objects are all present on this bonus, and the most specific one.
  const fits = (description: ComponentDescription) => {
    const fromType = description.Key?.FromContextType;
    if (fromType && !bonus.FromContext) return false;
    if (!fromType && bonus.FromContext) return false;
    return (description.Key?.LocalContextObjectCombination ?? []).every((key) => bonus.LocalContext?.[key]);
  };
  const best = candidates.filter(fits)
    .sort((a, b) => (b.Key?.LocalContextObjectCombination?.length ?? 0) - (a.Key?.LocalContextObjectCombination?.length ?? 0))[0];
  if (best?.TemplateString) return fillTemplate(best.TemplateString, bonus, context);
  const name = stat?.Name ?? 'Bonus';
  const percent = /^Percent|Chance$/.test(name);
  return `${words(name.replace(/^(Percent|Flat)/, ''))} ${formatValue(value, percent ? '+0.##%;-0.##%' : '+0.##;-0.##')}`;
}

/** Every bonus in a rewards or provides block (`{ Global: [], Component: [] }`). */
export function describeBonuses(bonuses: unknown, context: ProgressContext): string[] {
  if (!bonuses || typeof bonuses !== 'object') return [];
  const { Global, Component } = bonuses as { Global?: Bonus[]; Component?: Bonus[] };
  return [
    ...(Array.isArray(Global) ? Global.map((bonus) => describeBonus(bonus, context, 'global')) : []),
    ...(Array.isArray(Component) ? Component.map((bonus) => describeBonus(bonus, context)) : []),
  ].filter(Boolean);
}
