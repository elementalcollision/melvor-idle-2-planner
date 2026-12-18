import { Compass, Timer } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { quickestWins, unlockKey, type AdviceTimes, type Win } from '../combat/advice-times';
import { CancelledError } from '../combat/protocol';
import { costKey, goalKey } from '../combat/quest-times';
import { buildAdvice, type QuestFocus } from '../gamedata/advisor';
import { ProgressContext } from '../gamedata/requirements';
import type { StoredGameData } from '../gamedata/store';
import type { DecodedSave } from '../schemas/save';
import { CheckLine, formatChance, PartTimeLine, ProgressBar, RequirementList, SetupPanel, SourceList, timeLeftText, timeText } from './progress-ui';
import { useCombatClient } from './use-combat-client';

interface AdvisorViewProps {
  save: DecodedSave | null;
  gameData: StoredGameData | null;
  onImportSave: () => void;
  onOpenSettings: () => void;
  onOpenQuest: (id: string) => void;
  onOpenItem: (id: string) => void;
  onOpenGuild: (skill: string) => void;
}

function More({ total, shown, onMore }: { total: number; shown: number; onMore: () => void }) {
  if (total <= shown) return null;
  return <button type="button" className="inline-button adv-more-button" onClick={onMore}>Show more ({total - shown} left)</button>;
}

/** The task of the current step that holds a goal or a hand-in, for looking up its time. */
function taskOf(focus: QuestFocus, find: (task: QuestFocus['step']['tasks'][number]) => boolean): string | null {
  return focus.step.tasks.find(find)?.id ?? null;
}

const WIN_KIND: Record<Win['kind'], string> = { quest: 'Quest', guild: 'Guild rank', unlock: 'Unlocks' };

function AdvisorView({ save, gameData, onImportSave, onOpenSettings, onOpenQuest, onOpenItem, onOpenGuild }: AdvisorViewProps) {
  const context = useMemo(() => (save && gameData ? new ProgressContext(save, gameData.data) : null), [save, gameData]);
  const advice = useMemo(() => (context && gameData ? buildAdvice(gameData.data, context) : null), [context, gameData]);
  const [limits, setLimits] = useState({ unlocks: 10, guilds: 6, shop: 6, items: 12 });
  const more = (key: keyof typeof limits) => setLimits((current) => ({ ...current, [key]: current[key] + 20 }));

  // Every step is timed in the combat worker: first without fights, which is quick, then with your loadouts.
  const client = useCombatClient();
  const dataId = gameData?.id ?? null;
  const [timed, setTimed] = useState<{ save: DecodedSave; times: AdviceTimes | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!dataId || !save) return;
    let live = true;
    const ask = (combat: boolean) => client.request('adviceTimes', dataId, save, { combat })
      .then((times) => { if (live) setTimed({ save, times, error: null }); });
    ask(false).then(() => (live ? ask(true) : undefined)).catch((reason: unknown) => {
      if (!live || reason instanceof CancelledError) return;
      const error = reason instanceof Error ? reason.message : String(reason);
      setTimed((current) => ({ save, times: current?.save === save ? current.times : null, error }));
    });
    return () => { live = false; };
  }, [client, dataId, save]);
  const times = timed?.save === save ? timed.times : null;
  const timeError = timed?.save === save ? timed.error : null;
  const timing = !!save && !!dataId && !timeError && (!times || !times.combat);
  const wins = useMemo(() => (advice && times ? quickestWins(advice, times) : []), [advice, times]);
  // Soonest first where there is a time; the rest keep the advisor's own order after them.
  const unlocks = useMemo(() => {
    if (!advice) return [];
    const hours = (key: string) => times?.unlocks[key]?.hours ?? Infinity;
    return advice.nearUnlocks.map((near, order) => ({ near, order, key: unlockKey(near.entry) }))
      .sort((a, b) => hours(a.key) - hours(b.key) || a.order - b.order);
  }, [advice, times]);
  const guilds = useMemo(() => {
    if (!advice) return [];
    const outlook = new Map((times?.guilds ?? []).map((entry, order) => [entry.entity, { entry, order }]));
    return advice.guilds.map((guild, order) => ({ guild, order, outlook: outlook.get(guild.guild.entity) ?? null }))
      .sort((a, b) => (a.outlook?.order ?? Infinity) - (b.outlook?.order ?? Infinity) || a.order - b.order);
  }, [advice, times]);
  const newItems = useMemo(() => {
    if (!advice) return [];
    const hours = (id: string) => {
      const part = times?.items[id];
      return part && part.hours !== null && !part.locked ? part.hours : Infinity;
    };
    return advice.newItems.map((item, order) => ({ item, order })).sort((a, b) => hours(a.item.id) - hours(b.item.id) || a.order - b.order);
  }, [advice, times]);
  const openWin = (win: Win) => {
    if (win.kind === 'quest') onOpenQuest(win.target);
    else if (win.kind === 'guild') onOpenGuild(win.target);
  };

  return <div className="content-wrap advisor-view">
    <section className="page-heading">
      <div className="heading-icon"><Compass size={21} /></div>
      <div>
        <p className="eyebrow">FROM YOUR SAVE AND THE GAME’S OWN RULES</p>
        <h1>Next steps</h1>
        <p className="heading-subtitle">What to work on, what is close to unlocking, how long each takes you, and how to get what you are missing.</p>
      </div>
    </section>
    <SetupPanel needsGameData={!gameData} needsSave={!save} onOpenSettings={onOpenSettings} onImportSave={onImportSave}>
      {advice && context && <div className="advisor-grid">
        <section className="settings-section adv-card adv-wide" aria-labelledby="adv-wins">
          <div className="settings-section-heading"><h2 id="adv-wins">Quickest wins</h2></div>
          <p className="adv-note">What you could get done soonest, with your loadouts, tools, bonuses and bank.
            {timing && (times ? ' Timing fights with your loadouts…' : ' Timing your next steps…')}
            {timeError && ` Some steps could not be timed: ${timeError}`}</p>
          {times && wins.length === 0 && <p className="unlock-empty">Nothing on this page can be fully timed yet.</p>}
          {wins.length > 0 && <ol className="adv-wins">
            {wins.map((win) => <li key={`${win.kind}:${win.target}`}>
              <span className="adv-win-time"><Timer size={13} aria-hidden="true" />{win.hours <= 0 ? 'now' : timeText(win.hours)}</span>
              <span className="adv-win-body">
                <span className="adv-win-kind">{WIN_KIND[win.kind]}</span>
                {win.kind === 'unlock' ? <strong>{win.title}</strong>
                  : <button type="button" className="inline-button" onClick={() => openWin(win)}><strong>{win.title}</strong></button>}
                <small className="adv-win-how">{win.how}</small>
                {win.gives.length > 0 && <small className="adv-win-gives">
                  {win.kind === 'unlock' ? 'Unlocks ' : 'Gives '}{win.gives.slice(0, 5).join(', ')}{win.gives.length > 5 ? ` and ${win.gives.length - 5} more` : ''}
                </small>}
              </span>
            </li>)}
          </ol>}
        </section>

        <section className="settings-section adv-card adv-wide" aria-labelledby="adv-quest">
          <div className="settings-section-heading"><h2 id="adv-quest">Your current quest</h2></div>
          {advice.focus.length === 0 && <p className="unlock-empty">
            {advice.nextQuests.length ? 'No quest in progress. You can start one below.' : save?.quests ? 'No quest in progress, and none is ready to start.' : 'Quest progress could not be read from this save.'}
          </p>}
          {advice.focus.map((focus) => {
            const questTiming = times?.quests[focus.quest.id];
            const left = questTiming ? timeLeftText(questTiming) : null;
            return <div key={focus.quest.id} className="adv-focus">
            <div className="adv-focus-heading">
              <button type="button" className="inline-button" onClick={() => onOpenQuest(focus.quest.id)}><strong>{focus.quest.name}</strong></button>
              <span>Step {focus.step.number} of {focus.quest.steps.length}: {focus.step.description}</span>
            </div>
            {left && <p className="quest-time-left"><Timer size={13} aria-hidden="true" /><span>For the whole quest: {left}.</span></p>}
            <ul className="adv-goals">
              {focus.goals.map(({ goal, access, sources, places }) => <li key={goal.id}>
                <div className="adv-goal-line">
                  <span>{goal.label}<PartTimeLine part={questTiming?.parts[goalKey(focus.step.id, taskOf(focus, (task) => task.goals.includes(goal)) ?? '', goal.id)]} /></span>
                  <ProgressBar value={goal.progress} max={goal.max} label={goal.label} />
                  <span className="quest-goal-count">{Math.floor(goal.progress).toLocaleString()} / {goal.max.toLocaleString()}</span>
                </div>
                {places.length > 0 && <p className="adv-note">Fight in {places.join(' or ')}</p>}
                {access && access.status !== 'met' && <RequirementList groups={access.groups} hideMet />}
                {sources.length > 0 && <SourceList sources={sources} limit={3} onOpenItem={onOpenItem} />}
              </li>)}
              {focus.costs.filter((cost) => cost.short > 0).map(({ cost, short, sources }) => <li key={cost.item}>
                <div className="adv-goal-line">
                  <span>Hand in {cost.name} ×{cost.quantity.toLocaleString()} <small>({short.toLocaleString()} short)</small>
                    <PartTimeLine part={questTiming?.parts[costKey(focus.step.id, taskOf(focus, (task) => task.costs.includes(cost)) ?? '', cost.item)]} /></span>
                  <ProgressBar value={cost.banked} max={cost.quantity} />
                  <span className="quest-goal-count">{cost.banked.toLocaleString()} / {cost.quantity.toLocaleString()}</span>
                </div>
                <SourceList sources={sources} limit={3} onOpenItem={onOpenItem} />
              </li>)}
              {focus.conditions.filter((check) => check.status !== 'met').map((check, index) => <li key={`c${index}`}><CheckLine check={check} /></li>)}
            </ul>
          </div>;
          })}
          {advice.nextQuests.length > 0 && <div className="adv-next-quests">
            <h3 className="adv-subheading">Ready to start</h3>
            <ul className="adv-inline-list">
              {advice.nextQuests.map((quest) => <li key={quest.id}>
                <button type="button" className="inline-button" onClick={() => onOpenQuest(quest.id)}>{quest.name}</button>
                {times?.quests[quest.id] && timeLeftText(times.quests[quest.id]) && <small> · {timeLeftText(times.quests[quest.id])}</small>}
                {quest.recommended.status !== 'met' && quest.recommended.groups.length > 0 && <small> — recommended: {quest.recommended.groups.filter((group) => group.status !== 'met').map((group) => group.options[0].label).join(', ')}</small>}
              </li>)}
            </ul>
          </div>}
        </section>

        <section className="settings-section adv-card" aria-labelledby="adv-unlocks">
          <div className="settings-section-heading"><h2 id="adv-unlocks">Nearly unlocked</h2></div>
          {advice.nearUnlocks.length === 0 && <p className="unlock-empty">Nothing is one small step away right now.</p>}
          <ul className="adv-list">
            {unlocks.slice(0, limits.unlocks).map(({ near: { entry, blockers }, key }) => <li key={key}>
              <div className="adv-row-heading"><strong>{entry.name}</strong><span className="level-chip">{entry.skill}</span></div>
              <ul className="adv-blockers">
                {blockers.map((blocker, index) => <li key={index} className={blocker.check.status}>{blocker.action}
                  {blocker.check.type === 'QuestComplete' && <> — <button type="button" className="inline-button"
                    onClick={() => onOpenQuest(String(blocker.check.data?.Quest ?? '').replace(/^.*:/, ''))}>{blocker.check.label}</button></>}
                  <PartTimeLine part={times?.unlocks[key]?.blockers[index]} />
                </li>)}
              </ul>
            </li>)}
          </ul>
          <More total={advice.nearUnlocks.length} shown={limits.unlocks} onMore={() => more('unlocks')} />
        </section>

        <section className="settings-section adv-card" aria-labelledby="adv-guilds">
          <div className="settings-section-heading"><h2 id="adv-guilds">Next guild ranks</h2></div>
          {advice.guilds.length === 0 && <p className="unlock-empty">Mastery Guild progress could not be read from this save.</p>}
          <ul className="adv-list">
            {guilds.slice(0, limits.guilds).map(({ guild: { guild, next, pointsToGo, nearest, bonuses, unlocks }, outlook }) => <li key={guild.entity}>
              <div className="adv-row-heading">
                <button type="button" className="inline-button" onClick={() => onOpenGuild(guild.entity)}><strong>{guild.skill}</strong></button>
                <span>{next.name}: {pointsToGo} point{pointsToGo === 1 ? '' : 's'} to go</span>
              </div>
              <ProgressBar value={guild.earned} max={next.threshold} label={`${guild.skill} guild points`} />
              {outlook && <PartTimeLine part={outlook.entry.hours === null
                ? { hours: null, how: 'None of its open tasks can be timed yet', locked: false }
                : outlook.entry.covers
                  ? { hours: outlook.entry.hours, how: `its ${outlook.entry.tasks} quickest task${outlook.entry.tasks === 1 ? '' : 's'}${outlook.entry.note ? `, ${outlook.entry.note}` : ''}`, locked: false }
                  : { hours: null, how: `its timed tasks fall short of ${pointsToGo} points`, locked: false }} />}
              {bonuses.length > 0 && <p className="adv-note">Gives {bonuses.join('; ')}</p>}
              {unlocks.length > 0 && <p className="adv-note">Unlocks {unlocks.slice(0, 6).map((unlock) => unlock.name).join(', ')}{unlocks.length > 6 ? ` and ${unlocks.length - 6} more` : ''}</p>}
              {nearest.length > 0 && <ul className="adv-blockers">
                {nearest.slice(0, 3).map((task) => <li key={task.id}>{task.label} <small>
                  ({(task.progress ?? task.check?.have ?? 0).toLocaleString()} / {(task.max ?? task.check?.need ?? 0).toLocaleString()}, {task.points} pt{task.points === 1 ? '' : 's'})</small></li>)}
              </ul>}
            </li>)}
          </ul>
          <More total={advice.guilds.length} shown={limits.guilds} onMore={() => more('guilds')} />
        </section>

        <section className="settings-section adv-card" aria-labelledby="adv-shop">
          <div className="settings-section-heading"><h2 id="adv-shop">Upgrades you can buy</h2></div>
          {advice.shop.length === 0 && <p className="unlock-empty">No upgrade is available to buy right now.</p>}
          <ul className="adv-list">
            {advice.shop.slice(0, limits.shop).map((purchase) => <li key={purchase.id} className={purchase.affordable ? '' : 'adv-dim'}>
              <div className="adv-row-heading">
                <strong>{purchase.name}{purchase.copies > 1 && <small> ×{purchase.copies} available</small>}</strong>
                <span>{[purchase.gp > 0 ? `${purchase.gp.toLocaleString()} GP` : '', purchase.affordable ? '' : 'not enough yet'].filter(Boolean).join(' · ')}</span>
              </div>
              {purchase.bonuses.length > 0 && <p className="adv-note">{purchase.bonuses.join('; ')}</p>}
              {purchase.unlocks > 0 && <p className="adv-note">Needed for {purchase.unlocks} other thing{purchase.unlocks === 1 ? '' : 's'}</p>}
              {purchase.itemCosts.length > 0 && <p className="adv-note">Costs {purchase.itemCosts.map((cost) => `${cost.name} ×${cost.quantity.toLocaleString()} (have ${cost.banked.toLocaleString()})`).join(', ')}</p>}
            </li>)}
          </ul>
          <More total={advice.shop.length} shown={limits.shop} onMore={() => more('shop')} />
        </section>

        <section className="settings-section adv-card" aria-labelledby="adv-items">
          <div className="settings-section-heading"><h2 id="adv-items">New items within reach</h2></div>
          {advice.itemsNeverFound === null ? <p className="unlock-empty">This save has no item statistics, so items never found cannot be told apart.</p>
            : <p className="adv-note">{advice.itemsNeverFound.toLocaleString()} items never found; {advice.newItems.length.toLocaleString()} of them you can get now.</p>}
          <ul className="adv-list adv-compact">
            {newItems.slice(0, limits.items).map(({ item: { id, name, source } }) => {
              const part = times?.items[id];
              return <li key={id}>
                <button type="button" className="inline-button" onClick={() => onOpenItem(id)}><strong>{name}</strong></button>
                {part && part.hours !== null && !part.locked && <span className="adv-item-time">{part.hours <= 0 ? 'now' : timeText(part.hours)}</span>}
                <small> — {source.name}{source.skill && source.skill !== 'Combat' ? ` (${source.skill})` : ''}{source.chance !== null && source.chance < 1 ? `, ${formatChance(source.chance)}${source.chanceNote ? ` ${source.chanceNote}` : ''}` : ''}</small>
              </li>;
            })}
          </ul>
          <More total={advice.newItems.length} shown={limits.items} onMore={() => more('items')} />
        </section>

        {advice.quests.some((quest) => quest.status === 'locked') && <section className="settings-section adv-card" aria-labelledby="adv-locked">
          <div className="settings-section-heading"><h2 id="adv-locked">Quests still locked</h2></div>
          <ul className="adv-list adv-compact">
            {advice.quests.filter((quest) => quest.status === 'locked').slice(0, 5).map((quest) => <li key={quest.id}>
              <button type="button" className="inline-button" onClick={() => onOpenQuest(quest.id)}><strong>{quest.name}</strong></button>
              <RequirementList groups={quest.requirements.groups} hideMet />
            </li>)}
          </ul>
        </section>}
      </div>}
      {advice && advice.quests.length > 0 && <p className="adv-footnote">
        Checked against your save: quests and quest steps, levels, shop purchases, Mastery Guild ranks, lifetime statistics, pets and equipment.
      </p>}
    </SetupPanel>
  </div>;
}

export default AdvisorView;
