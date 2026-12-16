import { useEffect, useMemo, useState } from 'react';
import { buildAdvice } from '../gamedata/advisor';
import { analyzeJournal, huntingCatalog, type JournalFind } from '../gamedata/hunting';
import { ProgressContext } from '../gamedata/requirements';
import type { StoredGameData } from '../gamedata/store';
import type { Route } from '../navigation';
import type { DecodedSave } from '../schemas/save';
import { huntingJournalStore } from '../storage/hunting-journal';
import { ProgressBar } from './progress-ui';

interface DashboardOverviewProps {
  save: DecodedSave;
  gameData: StoredGameData;
  journalRevision: number;
  onNavigate: (route: Route) => void;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const findWords: Record<JournalFind['kind'], string> = { rare: 'Rare', collectable: 'Collectable', 'first-item': 'First' };

function PanelLink({ route, children, onNavigate }: { route: Route; children: string; onNavigate: (route: Route) => void }) {
  return <a className="today-panel-link" href={`#${route.view}${route.detail ? `/${route.detail}` : ''}`}
    onClick={(event) => { event.preventDefault(); onNavigate(route); }}>{children}</a>;
}

/** The top of the dashboard: the next thing to do in the game, and what is close behind it. */
export default function DashboardOverview({ save, gameData, journalRevision, onNavigate }: DashboardOverviewProps) {
  const context = useMemo(() => new ProgressContext(save, gameData.data), [save, gameData]);
  const advice = useMemo(() => buildAdvice(gameData.data, context), [gameData, context]);
  const [finds, setFinds] = useState<{ started: string; list: JournalFind[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    huntingJournalStore().load(save.uuid).then((journal) => {
      if (cancelled || !journal) return;
      const summary = analyzeJournal(journal.baseline, journal.deltas, huntingCatalog(gameData.data));
      setFinds({ started: summary.startedAt, list: summary.finds.filter((find) => find.kind !== 'first-item').slice(0, 3) });
    }).catch(() => { if (!cancelled) setFinds(null); });
    return () => { cancelled = true; };
  }, [save.uuid, gameData, journalRevision]);

  const focus = advice.focus[0];
  const goals = focus ? focus.goals.filter(({ goal }) => !goal.complete) : [];
  const costs = focus ? focus.costs.filter(({ short }) => short > 0) : [];
  const nextQuest = advice.nextQuests[0];

  return <>
    <section className="today-hero" aria-labelledby="today-hero-title">
      {focus ? <>
        <div className="today-hero-heading">
          <h2 id="today-hero-title">
            <a href={`#quests/${focus.quest.id}`} onClick={(event) => { event.preventDefault(); onNavigate({ view: 'quests', detail: focus.quest.id }); }}>{focus.quest.name}</a>
            <span>, step {focus.step.number} of {focus.quest.steps.length}</span>
          </h2>
          <p>{focus.step.description}</p>
        </div>
        <ul className="today-goals">
          {goals.map(({ goal, places }) => <li key={goal.id}>
            <span className="today-goal-label">{goal.label}</span>
            <ProgressBar value={goal.progress} max={goal.max} label={goal.label} />
            <span className="today-goal-count">{Math.floor(goal.progress).toLocaleString()} / {goal.max.toLocaleString()}</span>
            {places.length > 0 && <span className="today-goal-where">in {places.join(' or ')}</span>}
          </li>)}
          {costs.map(({ cost, short }) => <li key={cost.item}>
            <span className="today-goal-label">Hand in {cost.name} ×{cost.quantity.toLocaleString()}</span>
            <ProgressBar value={cost.banked} max={cost.quantity} label={`${cost.name} in bank`} />
            <span className="today-goal-count">{cost.banked.toLocaleString()} / {cost.quantity.toLocaleString()}</span>
            <span className="today-goal-where">{short.toLocaleString()} still to find</span>
          </li>)}
          {goals.length === 0 && costs.length === 0 && <li><span className="today-goal-label">Every goal in this step is done. Finish it in the game.</span></li>}
        </ul>
      </> : nextQuest ? <div className="today-hero-heading">
        <h2 id="today-hero-title">Start <a href={`#quests/${nextQuest.id}`} onClick={(event) => { event.preventDefault(); onNavigate({ view: 'quests', detail: nextQuest.id }); }}>{nextQuest.name}</a></h2>
        <p>No quest is in progress, and this one is ready.</p>
      </div> : <div className="today-hero-heading">
        <h2 id="today-hero-title">{save.quests ? 'No quest to work on right now' : 'Quest progress could not be read from this save'}</h2>
        <p>{save.quests ? 'The closest unlocks and guild ranks are below.' : 'Load a newer save from the game to see your quests.'}</p>
      </div>}
    </section>

    <div className="today-panels">
      <section className="today-panel" aria-labelledby="today-guilds">
        <h2 id="today-guilds">Closest guild ranks</h2>
        {advice.guilds.length === 0 ? <p className="today-empty">Mastery Guild progress could not be read from this save.</p> : <ul>
          {advice.guilds.slice(0, 3).map(({ guild, next, pointsToGo }) => <li key={guild.entity}>
            <a href={`#guild/${guild.skill}`} onClick={(event) => { event.preventDefault(); onNavigate({ view: 'guild', detail: guild.skill }); }}>
              <strong>{guild.skill}</strong> to {next.name}
            </a>
            <ProgressBar value={guild.earned} max={next.threshold} label={`${guild.skill} guild points`} />
            <small>{pointsToGo} point{pointsToGo === 1 ? '' : 's'} to go</small>
          </li>)}
        </ul>}
        <PanelLink route={{ view: 'guild', detail: null }} onNavigate={onNavigate}>All guilds</PanelLink>
      </section>

      <section className="today-panel" aria-labelledby="today-unlocks">
        <h2 id="today-unlocks">Nearly unlocked</h2>
        {advice.nearUnlocks.length === 0 ? <p className="today-empty">Nothing is one small step away right now.</p> : <ul>
          {advice.nearUnlocks.slice(0, 4).map(({ entry, blockers }) => <li key={`${entry.type}:${entry.id}`}>
            <strong>{entry.name}</strong>
            <small>{blockers[0]?.action}{blockers.length > 1 ? `, and ${blockers.length - 1} more` : ''}</small>
          </li>)}
        </ul>}
        <PanelLink route={{ view: 'advisor', detail: null }} onNavigate={onNavigate}>{`All ${advice.nearUnlocks.length} in Next steps`}</PanelLink>
      </section>

      <section className="today-panel" aria-labelledby="today-hunting">
        <h2 id="today-hunting">Hunting finds</h2>
        {!finds ? <p className="today-empty">The journal starts with the next save the planner loads.</p>
          : finds.list.length === 0 ? <p className="today-empty">Recording since {timeFormat.format(new Date(finds.started))}. No rare species or collectables yet.</p>
            : <ul>
              {finds.list.map((find, index) => <li key={`${find.at}:${find.ref}:${index}`}>
                <strong>{find.name}</strong>
                <small>{findWords[find.kind]}, from {find.animalName}{find.trapsSince !== null ? ` after ${find.trapsSince.toLocaleString()} traps` : ''}, {timeFormat.format(new Date(find.at))}</small>
              </li>)}
            </ul>}
        <PanelLink route={{ view: 'hunting', detail: null }} onNavigate={onNavigate}>Hunting journal</PanelLink>
      </section>
    </div>
  </>;
}
