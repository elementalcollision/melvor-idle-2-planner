// How long each of the Next steps would take you: the quests to finish, the guild ranks, what stands between you and
// the things nearly unlocked, and the new items within reach. Runs in the combat worker, so fights are timed with
// your own loadouts, and skills with your tools, bonuses and bank.

import { xpAtLevel, xpAtLevelTable } from '../data/xp-table.ts';
import { buildAdvice, type Advice } from '../gamedata/advisor.ts';
import { combatXpRate, type CombatRates } from '../gamedata/combat-tasks.ts';
import type { GameObject } from '../gamedata/game-data.ts';
import type { QuestInfo } from '../gamedata/quests.ts';
import { evaluateRequirements, shortId, type RequirementCheck } from '../gamedata/requirements.ts';
import { guildOutlook, levelRoute, type GuildOutlook } from '../gamedata/skill-plans.ts';
import type { CombatSession } from './engine.ts';
import { courseTime, fightTime, itemTime, questTimes, type PartTime, type QuestTiming } from './quest-times.ts';

export interface UnlockTiming {
  /** Hours to clear every blocker, or null when one of them cannot be timed or is not open to you. */
  hours: number | null;
  /** Some of the hours leave out getting materials beyond the bank. */
  materials: boolean;
  /** One per blocker, in the advisor's order. */
  blockers: PartTime[];
}

export interface AdviceTimes {
  /** Whether fights were timed with your loadouts: combat levels and combat guild tasks wait for that. */
  combat: boolean;
  /** Quests not yet done, by quest id. */
  quests: Record<string, QuestTiming>;
  /** One of each new item within reach, by item id. */
  items: Record<string, PartTime>;
  /** Things nearly unlocked, by `unlockKey`. */
  unlocks: Record<string, UnlockTiming>;
  /** Every guild's next rank, soonest first. */
  guilds: GuildOutlook[];
}

export const unlockKey = (entry: { type: string; id: string }) => `${entry.type}:${entry.id}`;

const whole = (value: number) => Math.round(value).toLocaleString('en-US');
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const entityOf = (data: Record<string, unknown>) => String((isRecord(data.Component) ? data.Component.Entity : '') ?? '');

/**
 * The XP to a skill level: by the level route for skills with recipes, by your best safe fight for combat skills.
 * Recipes with materials train from the bank first; when the bank runs short, the time counts the actions only and
 * is marked `materials`, since getting the rest takes longer.
 */
export function levelTime(session: CombatSession, rates: CombatRates | null, entity: string, level: number): PartTime {
  const skill = shortId(entity);
  const xp = session.context.save.skills.find((entry) => entry.name === skill)?.xp ?? 0;
  if (level > xpAtLevelTable.length) return { hours: null, how: `${skill} level ${level} is past the XP table`, locked: false };
  const remaining = Math.max(0, xpAtLevel(level) - xp);
  if (remaining <= 0) return { hours: 0, how: `${skill} is there already`, locked: false };
  if (session.recipesFor(entity).length > 0) {
    const named = (route: NonNullable<ReturnType<typeof levelRoute>>) => {
      const recipes = [...new Set(route.steps.map((step) => step.recipe.name))];
      return `${recipes[0]}${recipes.length > 1 ? `, then ${recipes.length - 1} more recipe${recipes.length === 2 ? '' : 's'}` : ''}`;
    };
    const banked = levelRoute(session.context, entity, level, session.allBonuses(), { fromBank: true });
    if (banked && banked.stuck === null && banked.steps.length > 0) {
      const own = banked.materials.length > 0 ? ' from your bank' : '';
      return { hours: banked.seconds / 3600, how: `${skill}: ${named(banked)}${own}, ${whole(remaining)} XP`, locked: false };
    }
    const route = levelRoute(session.context, entity, level, session.allBonuses());
    if (route && route.stuck === null && route.steps.length > 0) {
      return { hours: route.seconds / 3600, how: `${skill}: ${named(route)}, ${whole(remaining)} XP; more materials than your bank holds`, locked: false, materials: true };
    }
    if (route) return { hours: null, how: `${skill}: no recipe open to you at level ${route.stuck}`, locked: true };
    if (skill === 'Farming' || skill === 'Ranching') return { hours: null, how: `${skill} XP depends on how many plots or animals you run`, locked: false };
  }
  if (skill === 'Slayer') return { hours: null, how: 'Slayer XP comes only from kills on Slayer tasks', locked: false };
  if (!rates) return { hours: null, how: 'Timing fights with your loadouts…', locked: false };
  const fight = combatXpRate(rates, skill);
  if (!fight) return { hours: null, how: `None of your loadouts' safe fights train ${skill}`, locked: false };
  return { hours: remaining / fight.xpPerHour, how: `${skill}: ${fight.name}, ${whole(remaining)} XP`, locked: false };
}

/** Buying a shop purchase: now when you can afford it, else the time to get its missing materials. */
function purchaseTime(session: CombatSession, ref: string): PartTime {
  const { context } = session;
  const purchase: GameObject | undefined = context.object('ShopPurchase', ref);
  if (!purchase) return { hours: null, how: 'This purchase is not in the game data', locked: false };
  if (evaluateRequirements(purchase.Requirements, context).status !== 'met') return { hours: null, how: 'The shop does not offer it to you yet', locked: true };
  const costs = isRecord(purchase.Costs) ? purchase.Costs : {};
  const currencies = (Array.isArray(costs.Currencies) ? costs.Currencies : []) as { Currency?: string; Quantity?: number }[];
  if (currencies.some((cost) => shortId(cost.Currency ?? '') !== 'GoldPieces')) return { hours: null, how: 'It costs a currency that is not timed', locked: false };
  const price = currencies.reduce((sum, cost) => sum + (cost.Quantity ?? 0), 0);
  const gold = Number(context.save.wallet.GoldPieces ?? context.save.wallet['MelvorBase:GoldPieces'] ?? context.save.gp ?? 0);
  if (gold < price) return { hours: null, how: `It needs ${whole(price - gold)} more GP`, locked: false };
  let hours = 0;
  let materials = false;
  const missing: string[] = [];
  for (const cost of (Array.isArray(costs.Items) ? costs.Items : []) as { Item?: string; Quantity?: number }[]) {
    const item = shortId(cost.Item ?? '');
    const short = (cost.Quantity ?? 1) - context.banked(item);
    if (!item || short <= 0) continue;
    const time = itemTime(session, item, short);
    if (time.hours === null || time.locked) return { hours: null, how: `${context.name('Item', item)}: ${time.how}`, locked: time.locked };
    hours += time.hours;
    materials ||= !!time.materials;
    missing.push(context.name('Item', item));
  }
  return { hours, how: missing.length ? `Get ${missing.join(' and ')}, then buy it for ${whole(price)} GP` : `Buy it now for ${whole(price)} GP`, locked: false, materials };
}

/** Finishing a quest: the sum of its timed parts, when every part is timed and open to you. */
function questTime(quest: QuestInfo | undefined, timing: QuestTiming | undefined): PartTime {
  if (!quest) return { hours: null, how: 'This quest is not in the game data', locked: false };
  if (quest.status === 'locked') return { hours: null, how: `“${quest.name}” is not open to you yet`, locked: true };
  if (!timing) return { hours: null, how: `“${quest.name}” could not be timed`, locked: false };
  const rest = timing.locked + timing.untimed;
  if (rest > 0) return { hours: null, how: `${rest} part${rest === 1 ? '' : 's'} of “${quest.name}” can't be timed`, locked: timing.untimed === 0 };
  return { hours: timing.hours, how: `Finish “${quest.name}”`, locked: false };
}

const ITEM_STATISTICS = /Found|Gained|Bought/;

/** What it takes to clear one blocker of something nearly unlocked. */
function blockerTime(session: CombatSession, rates: CombatRates | null, check: RequirementCheck, advice: Advice,
  quests: Record<string, QuestTiming>, guilds: GuildOutlook[]): PartTime {
  const data = check.data ?? {};
  const untimed: PartTime = { hours: null, how: 'This kind of requirement is not timed yet', locked: false };
  switch (check.type) {
    case 'Level':
      return levelTime(session, rates, entityOf(data), Number(data.Level ?? 0));
    case 'ShopPurchase':
      return purchaseTime(session, String(data.ShopPurchase ?? ''));
    case 'QuestComplete': {
      const ref = String(data.Quest ?? '');
      const quest = advice.quests.find((entry) => entry.ref === ref || entry.id === shortId(ref));
      return questTime(quest, quest ? quests[quest.id] : undefined);
    }
    case 'MasteryGuildRank': {
      const entity = entityOf(data);
      const guild = session.context.guild(entity);
      const next = guild?.ranks[guild.rankIndex + 1];
      const outlook = guilds.find((entry) => entry.entity === entity);
      if (!guild || !next || next.id !== shortId(String(data.Rank ?? ''))) return { hours: null, how: 'That rank is more than one rank away', locked: false };
      if (!outlook || outlook.hours === null || !outlook.covers) return { hours: null, how: `Not enough of the ${shortId(entity)} guild's tasks can be timed`, locked: false };
      return { hours: outlook.hours, how: `${shortId(entity)} guild: its ${outlook.tasks} quickest task${outlook.tasks === 1 ? '' : 's'}`, locked: false };
    }
  }
  if (check.have === undefined || check.need === undefined) return untimed;
  const count = Math.max(0, check.need - check.have);
  switch (check.type) {
    case 'ItemStatistic':
      return ITEM_STATISTICS.test(String(data.Statistic ?? '')) ? itemTime(session, shortId(String(data.Item ?? '')), count) : untimed;
    case 'EnemyStatistic':
      return fightTime(session, 'enemy', String(data.Enemy ?? ''), count);
    case 'DungeonStatistic':
      return fightTime(session, 'dungeon', String(data.Dungeon ?? ''), count);
    case 'AgilityCourseStatistic':
      return courseTime(session, String(data.Course ?? ''), count);
    default:
      return untimed;
  }
}

/** Times for the Next steps page. Without `rates`, combat levels and combat guild tasks are left untimed. */
export function adviceTimes(session: CombatSession, rates: CombatRates | null): AdviceTimes {
  const advice = buildAdvice(session.gameData, session.context);
  const quests = questTimes(session);
  const guilds = guildOutlook(session.context, session.allBonuses(), rates);
  const unlocks: Record<string, UnlockTiming> = {};
  for (const near of advice.nearUnlocks) {
    const blockers = near.blockers.map((blocker) => blockerTime(session, rates, blocker.check, advice, quests, guilds));
    const hours = blockers.every((part) => part.hours !== null && !part.locked) ? blockers.reduce((sum, part) => sum + part.hours!, 0) : null;
    unlocks[unlockKey(near.entry)] = { hours, materials: blockers.some((part) => part.materials), blockers };
  }
  const items: Record<string, PartTime> = {};
  for (const item of advice.newItems) items[item.id] = itemTime(session, item.id, 1);
  return { combat: rates !== null, quests, items, unlocks, guilds };
}

// ---- The quickest wins --------------------------------------------------------------------------------------------

export interface Win {
  kind: 'quest' | 'guild' | 'unlock';
  /** The quest id or guild entity it opens, for unlocks the first thing unlocked. */
  target: string;
  /** What to do, such as "Finish Cold Plunge" or "Train Cooking 1 level". */
  title: string;
  hours: number;
  /** How the time was worked out. */
  how: string;
  /** What it gives: rewards, guild rank bonuses or the things it unlocks. */
  gives: string[];
}

function questRewards(quest: QuestInfo): string[] {
  return [
    ...quest.rewards.currencies.map((reward) => `${whole(reward.quantity)} ${reward.name}`),
    ...quest.rewards.items.map((reward) => `${reward.name}${reward.quantity > 1 ? ` ×${whole(reward.quantity)}` : ''}`),
    ...(quest.unlocks.length ? [`unlocks ${quest.unlocks.length} thing${quest.unlocks.length === 1 ? '' : 's'}`] : []),
  ];
}

/** At most this many wins of each kind, so a run of quick unlocks does not hide the quests and guild ranks. */
const WINS_PER_KIND: Record<Win['kind'], number> = { quest: 2, guild: 2, unlock: 3 };

/**
 * The things you could get done soonest, across quests you can work on now, guild ranks and things nearly unlocked.
 * Unlocks behind the same steps (one Cooking level, say) are one win that gives all of them. Unlocks whose time leaves
 * out materials the bank lacks are not wins: the real time is longer than it says.
 */
export function quickestWins(advice: Advice, times: AdviceTimes, limit = 6): Win[] {
  const wins: Win[] = [];
  for (const quest of advice.quests) {
    if (quest.status !== 'active' && quest.status !== 'available') continue;
    const time = questTime(quest, times.quests[quest.id]);
    if (time.hours === null || time.locked || (times.quests[quest.id]?.timed ?? 0) === 0) continue;
    wins.push({ kind: 'quest', target: quest.id, title: `${quest.status === 'active' ? 'Finish' : 'Do'} “${quest.name}”`, hours: time.hours,
      how: `${times.quests[quest.id].timed} part${times.quests[quest.id].timed === 1 ? '' : 's'} left`, gives: questRewards(quest) });
  }
  for (const guild of times.guilds) {
    if (!guild.next || guild.hours === null || !guild.covers) continue;
    wins.push({ kind: 'guild', target: guild.entity, title: `Reach ${guild.next} in the ${guild.skill} guild`, hours: guild.hours,
      how: `${guild.pointsNeeded} point${guild.pointsNeeded === 1 ? '' : 's'} from its ${guild.tasks} quickest task${guild.tasks === 1 ? '' : 's'}`,
      gives: guild.rewards });
  }
  const grouped = new Map<string, Win>();
  for (const near of advice.nearUnlocks) {
    const timing = times.unlocks[unlockKey(near.entry)];
    if (!timing || timing.hours === null || timing.materials) continue;
    const title = near.blockers.map((blocker) => blocker.action).join(', then ');
    const win = grouped.get(title);
    if (win) win.gives.push(near.entry.name);
    else grouped.set(title, { kind: 'unlock', target: unlockKey(near.entry), title, hours: timing.hours,
      how: timing.blockers.map((part) => part.how).join('; '), gives: [near.entry.name] });
  }
  wins.push(...grouped.values());
  const taken: Record<Win['kind'], number> = { quest: 0, guild: 0, unlock: 0 };
  return wins.sort((a, b) => a.hours - b.hours || a.title.localeCompare(b.title))
    .filter((win) => taken[win.kind]++ < WINS_PER_KIND[win.kind])
    .slice(0, limit);
}
