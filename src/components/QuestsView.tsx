import { BookMarked, Check, ChevronDown, Circle, CircleDot, Timer } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { CancelledError } from '../combat/protocol';
import { costKey, goalKey, type PartTime, type QuestTiming } from '../combat/quest-times';
import { itemIndex, rankedSources } from '../gamedata/item-sources';
import { listQuests, typeLabel, type QuestInfo, type QuestStatus, type QuestStep } from '../gamedata/quests';
import { ProgressContext } from '../gamedata/requirements';
import type { StoredGameData } from '../gamedata/store';
import type { DecodedSave } from '../schemas/save';
import { CheckLine, ProgressBar, RequirementList, SetupPanel, SourceList, timeText } from './progress-ui';
import { useCombatClient } from './use-combat-client';

interface QuestsViewProps {
  save: DecodedSave | null;
  gameData: StoredGameData | null;
  focusQuest?: string | null;
  onImportSave: () => void;
  onOpenSettings: () => void;
  onOpenItem: (id: string) => void;
}

const statusLabel: Record<QuestStatus, string> = {
  complete: 'Done', finished: 'Claim reward', active: 'In progress', available: 'Ready to start', locked: 'Locked', unknown: 'Unknown',
};

type Filter = 'todo' | 'all' | 'done';

function StepIcon({ status }: { status: QuestStep['status'] }) {
  if (status === 'done') return <Check size={13} aria-label="Done" />;
  if (status === 'active') return <CircleDot size={13} aria-label="Current step" />;
  return <Circle size={13} aria-label="Not reached" />;
}

/** How long a goal or hand-in has left, or why it has no time. */
function PartTimeLine({ part }: { part: PartTime | undefined }) {
  if (!part) return null;
  if (part.locked) return <small className="quest-part-time locked" title={part.how}>Not open yet: {part.how}</small>;
  if (part.hours === null) return <small className="quest-part-time untimed" title={part.how}>No time: {part.how}</small>;
  return <small className="quest-part-time" title={part.how}>
    {part.hours <= 0 ? 'Ready now' : <>About <strong>{timeText(part.hours)}</strong></>}: {part.how}
  </small>;
}

/** "about 25 min left", and how many parts have no time, for a quest heading or its body. */
function timeLeftText(timing: QuestTiming): string | null {
  const rest = timing.locked + timing.untimed;
  if (timing.timed === 0) return rest > 0 ? `${rest} part${rest === 1 ? '' : 's'} not timed` : null;
  return `about ${timeText(timing.hours)} left${rest > 0 ? `, ${rest} part${rest === 1 ? '' : 's'} not timed` : ''}`;
}

/** The same, spelled out for the quest's body. */
function timeLeftDetail(timing: QuestTiming): string {
  const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return [
    timing.timed > 0 ? `About ${timeText(timing.hours)} for the ${plural(timing.timed, 'part', 'parts')} that can be timed, with your loadouts, tools, bonuses and bank.` : null,
    timing.locked > 0 ? `${plural(timing.locked, 'part waits', 'parts wait')} on a recipe or source not open to you yet.` : null,
    timing.untimed > 0 ? `${plural(timing.untimed, 'part', 'parts')} can't be timed.` : null,
  ].filter(Boolean).join(' ');
}

function QuestStepView({ step, context, timing, onOpenItem }: { step: QuestStep; context: ProgressContext; timing?: QuestTiming; onOpenItem: (id: string) => void }) {
  const index = itemIndex(context.data);
  return <li className={`quest-step ${step.status}`}>
    <div className="quest-step-heading">
      <StepIcon status={step.status} />
      <strong>Step {step.number}</strong>
      <span>{step.status === 'done' && step.completedDescription ? step.completedDescription : step.description}</span>
    </div>
    {step.status !== 'done' && step.tasks.map((task) => <div key={task.id} className="quest-task">
      {task.goals.map((goal) => <div key={goal.id} className={`quest-goal ${goal.complete ? 'complete' : ''}`}>
        <span className="quest-goal-label">{goal.label}{!goal.complete && <PartTimeLine part={timing?.parts[goalKey(step.id, task.id, goal.id)]} />}</span>
        <ProgressBar value={goal.progress} max={goal.max} label={goal.label} />
        <span className="quest-goal-count">{Math.floor(goal.progress).toLocaleString()} / {goal.max.toLocaleString()}</span>
        {step.status === 'active' && !goal.complete && goal.target?.field === 'Item' && <details className="quest-how">
          <summary>Where to get {context.name('Item', goal.target.ref)}</summary>
          <SourceList sources={rankedSources(index, goal.target.ref, context)} onOpenItem={onOpenItem} />
        </details>}
      </div>)}
      {task.costs.map((cost) => <div key={cost.item} className={`quest-goal ${cost.banked >= cost.quantity ? 'complete' : ''}`}>
        <span className="quest-goal-label">Hand in {cost.name} ×{cost.quantity.toLocaleString()}<PartTimeLine part={timing?.parts[costKey(step.id, task.id, cost.item)]} /></span>
        <ProgressBar value={cost.banked} max={cost.quantity} label={`${cost.name} in bank`} />
        <span className="quest-goal-count">{cost.banked.toLocaleString()} banked</span>
        {step.status === 'active' && cost.banked < cost.quantity && <details className="quest-how">
          <summary>Where to get {cost.name}</summary>
          <SourceList sources={rankedSources(index, cost.item, context)} onOpenItem={onOpenItem} />
        </details>}
      </div>)}
      {task.conditions.length > 0 && <ul className="unlock-requirements">
        {task.conditions.map((condition, conditionIndex) => <li key={conditionIndex} className="unlock-check"><CheckLine check={condition} /></li>)}
      </ul>}
    </div>)}
  </li>;
}

function QuestCard({ quest, context, timing, open, onToggle, onOpenItem }: {
  quest: QuestInfo; context: ProgressContext; timing?: QuestTiming; open: boolean; onToggle: () => void; onOpenItem: (id: string) => void;
}) {
  const doneSteps = quest.steps.filter((step) => step.status === 'done').length;
  const gold = quest.rewards.currencies.reduce((sum, reward) => sum + reward.quantity, 0);
  const left = timing ? timeLeftText(timing) : null;
  return <li className={`quest-card ${quest.status}`} id={`quest-${quest.id}`}>
    <button type="button" className="quest-card-heading" aria-expanded={open} onClick={onToggle}>
      <span className={`quest-status ${quest.status}`}>{statusLabel[quest.status]}</span>
      <strong>{quest.name}</strong>
      <span className="quest-meta">
        {quest.status === 'active' ? `step ${doneSteps + 1} of ${quest.steps.length}` : `${quest.steps.length} steps`}
        {gold > 0 && ` · ${gold.toLocaleString()} GP`}
        {quest.rewards.items.length > 0 && ` · +${quest.rewards.items.length} item${quest.rewards.items.length === 1 ? '' : 's'}`}
        {left && ` · ${left}`}
      </span>
      <ChevronDown size={15} className="quest-chevron" aria-hidden="true" />
    </button>
    {open && <div className="quest-body">
      {quest.description && <p className="quest-description">{quest.description}</p>}
      {(quest.status === 'available' || quest.status === 'locked' || quest.status === 'unknown') && quest.requirements.groups.length > 0 && <div className="quest-section">
        <h3 className="quest-section-title">To start</h3>
        <RequirementList groups={quest.requirements.groups} />
      </div>}
      {quest.status !== 'complete' && quest.recommended.groups.length > 0 && <div className="quest-section">
        <h3 className="quest-section-title">Recommended</h3>
        <RequirementList groups={quest.recommended.groups} />
      </div>}
      <div className="quest-section">
        <h3 className="quest-section-title">Steps</h3>
        {timing && left && <p className="quest-time-left"><Timer size={13} aria-hidden="true" />
          <span>{timeLeftDetail(timing)}</span>
        </p>}
        <ol className="quest-steps">
          {quest.steps.map((step) => <QuestStepView key={step.id} step={step} context={context} timing={timing} onOpenItem={onOpenItem} />)}
        </ol>
      </div>
      <div className="quest-section">
        <h3 className="quest-section-title">Rewards</h3>
        <ul className="quest-rewards">
          {quest.rewards.currencies.map((reward) => <li key={reward.id}>{reward.quantity.toLocaleString()} {reward.name}</li>)}
          {quest.rewards.items.map((reward) => <li key={reward.id}>
            <button type="button" className="inline-button" onClick={() => onOpenItem(reward.id)}>{reward.name}</button> ×{reward.quantity.toLocaleString()}
          </li>)}
          {quest.rewards.custom.map((line) => <li key={line}>{line}</li>)}
        </ul>
      </div>
      {quest.unlocks.length > 0 && <div className="quest-section">
        <h3 className="quest-section-title">Unlocks</h3>
        <ul className="quest-unlocks">
          {quest.unlocks.map((unlock) => <li key={`${unlock.type}:${unlock.id}:${unlock.when}`}>
            <span className="quest-unlock-type">{typeLabel(unlock.type)}</span> {unlock.name}
            {unlock.when === 'during' && <small> — only during step {unlock.step}</small>}
          </li>)}
        </ul>
      </div>}
    </div>}
  </li>;
}

function QuestsView({ save, gameData, focusQuest, onImportSave, onOpenSettings, onOpenItem }: QuestsViewProps) {
  const context = useMemo(() => (save && gameData ? new ProgressContext(save, gameData.data) : null), [save, gameData]);
  const quests = useMemo(() => (context && gameData ? listQuests(gameData.data, context) : []), [context, gameData]);
  const [filter, setFilter] = useState<Filter>('todo');
  const [open, setOpen] = useState<Set<string>>(new Set());

  // Goals and hand-ins are timed in the combat worker, so kills use your own loadouts.
  const client = useCombatClient();
  const dataId = gameData?.id ?? null;
  const [times, setTimes] = useState<{ save: DecodedSave; timings: Record<string, QuestTiming> | null } | null>(null);
  useEffect(() => {
    if (!dataId || !save) return;
    let live = true;
    client.request('questTimes', dataId, save, {})
      .then((timings) => { if (live) setTimes({ save, timings }); })
      .catch((reason: unknown) => { if (live && !(reason instanceof CancelledError)) setTimes({ save, timings: null }); });
    return () => { live = false; };
  }, [client, dataId, save]);
  const timings = times?.save === save ? times.timings : null;
  // The quest you could finish soonest: one you can do now, with every part timed and open to you.
  const quickest = useMemo(() => quests
    .filter((quest) => quest.status === 'active' || quest.status === 'available')
    .map((quest) => ({ quest, timing: timings?.[quest.id] }))
    .filter((entry): entry is { quest: QuestInfo; timing: QuestTiming } => !!entry.timing && entry.timing.timed > 0 && entry.timing.locked + entry.timing.untimed === 0)
    .sort((a, b) => a.timing.hours - b.timing.hours)[0] ?? null, [quests, timings]);
  const openQuest = (id: string) => {
    setOpen((current) => new Set([...current, id]));
    requestAnimationFrame(() => document.getElementById(`quest-${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };

  // Open the quest in progress (or the one asked for) by default.
  useEffect(() => {
    const initial = quests.filter((quest) => quest.status === 'active' || quest.id === focusQuest).map((quest) => quest.id);
    setOpen((current) => (current.size ? new Set([...current, ...(focusQuest ? [focusQuest] : [])]) : new Set(initial)));
    if (focusQuest) {
      if (quests.find((quest) => quest.id === focusQuest)?.status === 'complete') setFilter('all');
      requestAnimationFrame(() => document.getElementById(`quest-${focusQuest}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    }
  }, [quests, focusQuest]);

  const shown = quests.filter((quest) => filter === 'all' || (filter === 'done' ? quest.status === 'complete' : quest.status !== 'complete'));
  const categories = [...new Map(shown.map((quest) => [quest.category, quest.categoryName])).entries()];
  const counts = {
    done: quests.filter((quest) => quest.status === 'complete').length,
    active: quests.filter((quest) => quest.status === 'active').length,
    available: quests.filter((quest) => quest.status === 'available').length,
  };
  const questsUnread = save && !save.quests;

  return <div className="content-wrap quests-view">
    <section className="page-heading">
      <div className="heading-icon"><BookMarked size={21} /></div>
      <div>
        <p className="eyebrow">TRACKED FROM YOUR SAVE</p>
        <h1>Quests</h1>
        <p className="heading-subtitle">Every step, goal and hand-in, with what each quest needs, gives and unlocks.</p>
      </div>
    </section>
    <SetupPanel needsGameData={!gameData} needsSave={!save} onOpenSettings={onOpenSettings} onImportSave={onImportSave}>
      {questsUnread && <p className="unlock-warning">Quest progress could not be read from this save, so quests show as not started.</p>}
      <div className="unlock-summary">
        <span><strong>{counts.done} / {quests.length}</strong>complete</span>
        <span className={counts.active ? 'attention' : ''}><strong>{counts.active}</strong>in progress</span>
        <span><strong>{counts.available}</strong>ready to start</span>
        <span><strong>{quests.length - counts.done - counts.active - counts.available}</strong>locked</span>
      </div>
      {quickest && <p className="quest-quickest"><Timer size={14} aria-hidden="true" />
        <span>Quickest to finish: <button type="button" className="inline-button" onClick={() => openQuest(quickest.quest.id)}>{quickest.quest.name}</button>,
          about <strong>{timeText(quickest.timing.hours)}</strong> with your loadouts, tools and bank.</span>
      </p>}
      <div className="target-mode adv-filter" role="group" aria-label="Show quests">
        {(['todo', 'all', 'done'] as Filter[]).map((value) => <button key={value} type="button" className={filter === value ? 'selected' : ''}
          aria-pressed={filter === value} onClick={() => setFilter(value)}>{value === 'todo' ? 'To do' : value === 'all' ? 'All' : 'Done'}</button>)}
      </div>
      {categories.length === 0 && <p className="unlock-empty">Nothing here.</p>}
      {context && categories.map(([category, name]) => <section key={category} className="quest-category" aria-label={name}>
        <h2 className="quest-category-title">{name}</h2>
        <ul className="quest-list">
          {shown.filter((quest) => quest.category === category).map((quest) => <QuestCard key={quest.id} quest={quest} context={context}
            timing={timings?.[quest.id]} open={open.has(quest.id)} onOpenItem={onOpenItem}
            onToggle={() => setOpen((current) => {
              const next = new Set(current);
              if (next.has(quest.id)) next.delete(quest.id); else next.add(quest.id);
              return next;
            })} />)}
        </ul>
      </section>)}
    </SetupPanel>
  </div>;
}

export default QuestsView;
