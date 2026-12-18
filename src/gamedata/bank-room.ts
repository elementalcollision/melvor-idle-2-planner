// A plan for making room in the bank, cheapest first: placeholders that keep a slot for nothing,
// then selling gear you have outgrown and items nothing uses, then the bank upgrades that GP buys.
//
// How the game frees slots (from its code): a stack sold or used up to nothing is deleted only if it
// isn't flagged as a placeholder; a flagged one stays as an empty placeholder. With automatic
// placeholders on, every stack the bank gains is flagged. Selling selected items skips locked stacks.

import type { BankEntry, BankReport, BankUpgrade } from './bank';

export type RoomStepKind = 'placeholders' | 'outgrown' | 'noUse' | 'upgrades';

export interface RoomItem {
  item: string;
  name: string;
  quantity: number;
  /** GP for the whole stack. */
  gp: number;
}

export interface RoomStep {
  kind: RoomStepKind;
  /** Slots this step frees or adds. */
  slots: number;
  /** GP it raises; negative when it spends. */
  gp: number;
  /** Free slots once this and every step before it are done; null when the bank's size is unknown. */
  freeAfter: number | null;
  /** The items it sells or whose placeholders it removes, most valuable first. */
  items: RoomItem[];
  /** For selling: how many of the stacks are flagged as placeholders, so selling them alone frees nothing. */
  flagged: number;
  /** For selling: how many are locked, which the game's "sell selected" skips. */
  locked: number;
  /** For upgrades: the ones bought, cheapest per slot first. */
  upgrades: BankUpgrade[];
}

export interface RoomPlan {
  /** Free slots now; null when the bank's size is unknown. */
  free: number | null;
  gp: number;
  steps: RoomStep[];
  /** Slots from every step together. */
  slots: number;
  /** Upgrades open to you that the GP left after selling doesn't cover, cheapest first. */
  shortOf: { upgrade: BankUpgrade; gpShort: number }[];
}

const stackGp = (entry: BankEntry) => entry.value * entry.quantity;

function sellStep(kind: 'outgrown' | 'noUse', entries: BankEntry[]): Omit<RoomStep, 'freeAfter'> {
  const items = entries.map((entry) => ({ item: entry.item, name: entry.name, quantity: entry.quantity, gp: stackGp(entry) }))
    .sort((a, b) => b.gp - a.gp || a.name.localeCompare(b.name));
  return {
    kind,
    slots: entries.length,
    gp: items.reduce((sum, item) => sum + item.gp, 0),
    items,
    flagged: entries.filter((entry) => entry.placeholder).length,
    locked: entries.filter((entry) => entry.locked).length,
    upgrades: [],
  };
}

/** Upgrades you could buy with a budget: open, not alpha-only, paid in GP and items you have; cheapest per slot first. */
function buyable(upgrades: BankUpgrade[], budget: number) {
  const bought: BankUpgrade[] = [];
  const shortOf: RoomPlan['shortOf'] = [];
  let left = budget;
  const candidates = upgrades.filter((upgrade) => upgrade.status === 'open' && !upgrade.alphaOnly && !upgrade.otherCurrency)
    .sort((a, b) => a.costPerSlot - b.costPerSlot || a.gp - b.gp);
  for (const upgrade of candidates) {
    if (!upgrade.items.every((cost) => cost.banked >= cost.quantity)) continue;
    if (upgrade.gp <= left) {
      bought.push(upgrade);
      left -= upgrade.gp;
    } else shortOf.push({ upgrade, gpShort: upgrade.gp - left });
  }
  return { bought, shortOf, spent: budget - left };
}

export function roomPlan(report: BankReport): RoomPlan {
  const { space } = report;
  const steps: Omit<RoomStep, 'freeAfter'>[] = [];

  // Empty placeholders of items nothing uses, collectables and outgrown gear.
  const pointless = report.empty.filter((entry) => entry.verdict === 'no use' || entry.verdict === 'outgrown');
  if (pointless.length > 0) {
    steps.push({
      kind: 'placeholders', slots: pointless.length, gp: 0, flagged: 0, locked: 0, upgrades: [],
      items: pointless.map((entry) => ({ item: entry.item, name: entry.name, quantity: 0, gp: 0 })).sort((a, b) => a.name.localeCompare(b.name)),
    });
  }
  const outgrown = report.entries.filter((entry) => entry.role === 'outgrown');
  if (outgrown.length > 0) steps.push(sellStep('outgrown', outgrown));
  const noUse = report.entries.filter((entry) => entry.role === 'sell');
  if (noUse.length > 0) steps.push(sellStep('noUse', noUse));

  const raised = steps.reduce((sum, step) => sum + step.gp, 0);
  const { bought, shortOf, spent } = buyable(space.upgrades, space.gp + raised);
  if (bought.length > 0) {
    steps.push({
      kind: 'upgrades', slots: bought.reduce((sum, upgrade) => sum + upgrade.slots, 0), gp: -spent, items: [], flagged: 0, locked: 0, upgrades: bought,
    });
  }

  let free = space.free;
  const done = steps.map((step) => {
    free = free === null ? null : free + step.slots;
    return { ...step, freeAfter: free };
  });
  return { free: space.free, gp: space.gp, steps: done, slots: done.reduce((sum, step) => sum + step.slots, 0), shortOf };
}
